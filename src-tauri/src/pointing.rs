//! Pointing on the live screen. Squint's GNOME Shell extension draws the
//! outline and holds the mouse; Squint looks up what is under the pointer and
//! tells the extension what to outline. A click snaps the outlined thing, a
//! drag snaps an area, and the snap opens in the chat while the apps keep
//! running.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use futures_util::{FutureExt, StreamExt};
use tauri::{AppHandle, Emitter, Manager};
use zbus::{Connection, Message, MessageStream, OwnedVariant, Structure, Variant};

use crate::capture::{self, Picked, PickedText};
use crate::shell::BubbleState;
use crate::elements::{Hit, LOOKUP_TIMEOUT, Rect, SHELL_IFACE, SHELL_NAME, SHELL_PATH, Session};
use crate::windows;

/// The extension version that can point.
const POINTING_VERSION: u32 = 2;
const HINT: &str = "Click a thing or drag over an area  ·  Scroll to widen  ·  Esc to stop";
/// Slightly longer than the extension's own limit, which stops pointing first.
const LIMIT: Duration = Duration::from_secs(125);
const CALL_TIMEOUT: Duration = Duration::from_secs(3);

/// The pointing that is running, so a new one replaces it.
#[derive(Default)]
pub struct PointingState(Mutex<Option<tokio::task::AbortHandle>>);

/// A thing under the pointer and how far out from it the person has widened.
#[derive(Clone, Debug, PartialEq)]
struct Target {
    hit: Hit,
    level: usize,
}

impl Target {
    fn rect(&self) -> Rect {
        self.hit.levels[self.level].rect
    }
}

/// The target for a new hit: the thing itself, unless the person widened and
/// that level is still there, so widening holds while the pointer moves
/// inside what was widened to.
fn next_target(prev: Option<&Target>, hit: Option<Hit>) -> Option<Target> {
    let hit = hit.filter(|h| !h.levels.is_empty())?;
    let kept = prev.filter(|p| p.level > 0).map(Target::rect);
    let level = kept
        .and_then(|r| hit.levels.iter().position(|l| l.rect == r))
        .unwrap_or(0);
    Some(Target { hit, level })
}

/// Moves a target out (positive steps) or in, within its levels.
fn widen(t: &Target, steps: i32) -> Target {
    let top = t.hit.levels.len() as i64 - 1;
    let level = (t.level as i64 + steps as i64).clamp(0, top) as usize;
    Target { level, ..t.clone() }
}

/// What the tag says: the app, the thing, and a soft note.
fn tag(t: &Target) -> (String, String, String) {
    let level = &t.hit.levels[t.level];
    if t.hit.bare {
        return (t.hit.app.clone(), "Whole window".into(), "drag to pick part of it".into());
    }
    let name = if level.label.is_empty() { level.role.clone() } else { level.label.clone() };
    (t.hit.app.clone(), name, String::new())
}

async fn call<B, R>(conn: &Connection, method: &str, body: &B) -> Result<R, String>
where
    B: serde::Serialize + zbus::DynamicType,
    R: serde::de::DeserializeOwned + zbus::Type,
{
    let reply = tokio::time::timeout(
        CALL_TIMEOUT,
        conn.call_method(Some(SHELL_NAME), SHELL_PATH, Some(SHELL_IFACE), method, body),
    )
    .await
    .map_err(|_| format!("Squint's GNOME Shell extension didn't answer {method}"))?
    .map_err(|e| e.to_string())?;
    reply.body().deserialize::<R>().map_err(|e| e.to_string())
}

async fn extension_version(conn: &Connection) -> Result<u32, String> {
    let reply = conn
        .call_method(
            Some(SHELL_NAME),
            SHELL_PATH,
            Some("org.freedesktop.DBus.Properties"),
            "Get",
            &(SHELL_IFACE, "Version"),
        )
        .await
        .map_err(|e| e.to_string())?;
    let value: OwnedVariant = reply.body().deserialize().map_err(|e| e.to_string())?;
    u32::try_from(value).map_err(|e| e.to_string())
}

/// Starts pointing on the live screen. An error means the extension can't
/// point (it's off, too old, or the shell is busy), and the caller falls
/// back to the frozen capture.
pub async fn start(app: &AppHandle) -> Result<(), String> {
    let conn = Connection::session().await.map_err(|e| e.to_string())?;
    let version = extension_version(&conn).await?;
    if version < POINTING_VERSION {
        return Err(format!(
            "Squint's GNOME Shell extension is version {version}; pointing needs {POINTING_VERSION}. Update it in Settings › Pointing, then log out and back in."
        ));
    }
    // Signals only count from the extension itself.
    let owner: String = conn
        .call_method(
            Some("org.freedesktop.DBus"),
            "/org/freedesktop/DBus",
            Some("org.freedesktop.DBus"),
            "GetNameOwner",
            &SHELL_NAME,
        )
        .await
        .map_err(|e| e.to_string())?
        .body()
        .deserialize()
        .map_err(|e| e.to_string())?;
    let session = Session::live().await?;
    // Listen before starting, so the first move isn't missed.
    let stream = MessageStream::from(&conn);
    let options: HashMap<&str, Variant> = HashMap::from([("hint", Variant::from(HINT))]);
    call::<_, ()>(&conn, "StartPointing", &options).await?;

    // Squint's window gets out of the way, and comes back if nothing is picked.
    let was = if windows::showing_bubble(app) {
        Was::Bubble
    } else if windows::window_visible(app) {
        Was::App
    } else {
        Was::Hidden
    };
    if was != Was::Hidden {
        windows::hide(app);
    }
    let state = app.state::<PointingState>();
    let task = tauri::async_runtime::spawn(run(app.clone(), conn, stream, owner, session, was));
    if let Ok(mut running) = state.0.lock()
        && let Some(old) = running.replace(task.inner().abort_handle())
    {
        old.abort();
    }
    Ok(())
}

/// How Squint's window was before pointing, to bring it back if nothing is picked.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Was {
    Hidden,
    App,
    Bubble,
}

/// What a signal from the extension says.
enum Event {
    Moved(i32, i32),
    Scrolled(i32),
    Clicked,
    Dragged(Rect),
    Stopped,
}

fn event(msg: &Message, owner: &str) -> Option<Event> {
    let header = msg.header();
    if header.message_type() != zbus::message::Type::Signal
        || header.sender().map(|s| s.as_str()) != Some(owner)
        || header.interface().map(|i| i.as_str()) != Some(SHELL_IFACE)
    {
        return None;
    }
    let body = msg.body();
    match header.member()?.as_str() {
        "PointerMoved" => body.deserialize::<(i32, i32)>().ok().map(|(x, y)| Event::Moved(x, y)),
        "Scrolled" => body.deserialize::<i32>().ok().map(Event::Scrolled),
        "Clicked" => Some(Event::Clicked),
        "Dragged" => body
            .deserialize::<(i32, i32, i32, i32)>()
            .ok()
            .map(|(x, y, w, h)| Event::Dragged(Rect { x, y, w, h })),
        "Stopped" => Some(Event::Stopped),
        _ => None,
    }
}

async fn run(
    app: AppHandle,
    conn: Connection,
    mut stream: MessageStream,
    owner: String,
    mut session: Session,
    was: Was,
) {
    let mut target: Option<Target> = None;
    let mut waiting: Option<Event> = None;
    let deadline = tokio::time::sleep(LIMIT);
    tokio::pin!(deadline);
    loop {
        let next = match waiting.take() {
            Some(e) => e,
            None => {
                let msg = tokio::select! {
                    m = stream.next() => m,
                    _ = &mut deadline => None,
                };
                let Some(Ok(msg)) = msg else { break };
                let Some(e) = event(&msg, &owner) else { continue };
                e
            }
        };
        match next {
            Event::Moved(mut x, mut y) => {
                // Only the latest point matters; moves that queued up while
                // looking are skipped.
                while let Some(Some(Ok(msg))) = stream.next().now_or_never() {
                    match event(&msg, &owner) {
                        Some(Event::Moved(nx, ny)) => (x, y) = (nx, ny),
                        Some(other) => {
                            waiting = Some(other);
                            break;
                        }
                        None => {}
                    }
                }
                let hit = tokio::time::timeout(LOOKUP_TIMEOUT, session.lookup(x, y)).await.ok().flatten();
                target = next_target(target.as_ref(), hit);
                show(&conn, target.as_ref()).await;
            }
            Event::Scrolled(steps) => {
                if let Some(t) = &target {
                    target = Some(widen(t, steps));
                    show(&conn, target.as_ref()).await;
                }
            }
            // A click where nothing was found does nothing; pointing goes on.
            Event::Clicked => {
                if let Some(t) = target.clone() {
                    pick(&app, &conn, &session, t.rect(), Some(&t)).await;
                    return;
                }
            }
            Event::Dragged(rect) => {
                pick(&app, &conn, &session, rect, None).await;
                return;
            }
            Event::Stopped => break,
        }
    }
    // Esc, a timeout, or the extension went away.
    let _ = call::<_, ()>(&conn, "StopPointing", &()).await;
    stopped(&app, was, None).await;
}

/// Tells the extension what to outline, or to clear the outline.
async fn show(conn: &Connection, target: Option<&Target>) {
    let mut map: HashMap<&str, Variant> = HashMap::new();
    if let Some(t) = target {
        let r = t.rect();
        let (app, name, soft) = tag(t);
        map.insert("rect", Variant::from(Structure::from((r.x, r.y, r.w, r.h))));
        map.insert("app", Variant::from(app));
        map.insert("name", Variant::from(name));
        map.insert("soft", Variant::from(soft));
    }
    if let Err(e) = call::<_, ()>(conn, "ShowTarget", &map).await {
        eprintln!("squint: couldn't outline: {e}");
    }
}

/// Snaps `rect` of the screen, with the thing's text when it was clicked, and
/// hands it to the page.
async fn pick(app: &AppHandle, conn: &Connection, session: &Session, rect: Rect, target: Option<&Target>) {
    let picked = async {
        // The extension stops pointing first, so its outline isn't in the picture.
        let png: Vec<u8> = call(conn, "CaptureArea", &(rect.x, rect.y, rect.w, rect.h)).await?;
        let mut picked = capture::keep_picked(app, &png)?;
        // The chat bubble goes beside what was picked, and its pin lets go
        // when the thing changes.
        let follow = target.and_then(|t| session.follow(t.hit.id, t.level));
        let about = target.map(|t| {
            let (app_name, name, _) = tag(t);
            (app_name, name)
        });
        let folder = std::path::Path::new(&picked.path).parent().map(|p| p.to_path_buf()).unwrap_or_default();
        let pick = app.state::<BubbleState>().set_thing(rect, follow.clone(), about, folder);
        if let Some(thing) = follow {
            tauri::async_runtime::spawn(crate::shell::follow(app.clone(), pick, thing));
        }
        if let Some(t) = target
            && let Some(text) = session.text_of(t.hit.id, t.level).await
            && !text.trim().is_empty()
        {
            let (app_name, name, _) = tag(t);
            picked.element = Some(PickedText { app: app_name, label: name, text });
        }
        Ok::<Picked, String>(picked)
    }
    .await;
    match picked {
        Ok(p) => {
            let _ = app.emit_to(windows::MAIN, "pointing:picked", p);
        }
        Err(e) => {
            eprintln!("squint: couldn't snap the picked area: {e}");
            let _ = call::<_, ()>(conn, "StopPointing", &()).await;
            stopped(app, Was::App, Some(e)).await;
        }
    }
}

/// Pointing ended without a snap: Squint's window comes back as it was.
async fn stopped(app: &AppHandle, was: Was, error: Option<String>) {
    match was {
        Was::Bubble if crate::shell::show_again(app).await => {}
        Was::Bubble | Was::App => windows::show_app_window(app),
        Was::Hidden => {}
    }
    let _ = app.emit_to(windows::MAIN, "pointing:stopped", error);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::elements::Level;

    fn level(x: i32, y: i32, w: i32, h: i32) -> Level {
        Level { rect: Rect { x, y, w, h }, role: "panel".into(), label: String::new() }
    }

    fn hit(levels: Vec<Level>) -> Hit {
        Hit { id: 1, app: "Code".into(), levels, bare: false }
    }

    #[test]
    fn starts_on_the_thing_itself() {
        let t = next_target(None, Some(hit(vec![level(0, 0, 10, 10), level(0, 0, 50, 50)])));
        assert_eq!(t.map(|t| t.level), Some(0));
    }

    #[test]
    fn widening_holds_inside_what_was_widened_to() {
        let before = Target { hit: hit(vec![level(0, 0, 10, 10), level(0, 0, 50, 50)]), level: 1 };
        let after = next_target(Some(&before), Some(hit(vec![level(20, 20, 10, 10), level(0, 0, 50, 50)])));
        assert_eq!(after.map(|t| t.level), Some(1));
    }

    #[test]
    fn a_smaller_thing_inside_wins_without_widening() {
        let before = Target { hit: hit(vec![level(0, 0, 50, 50)]), level: 0 };
        let after = next_target(Some(&before), Some(hit(vec![level(20, 20, 10, 10), level(0, 0, 50, 50)])));
        assert_eq!(after.map(|t| t.level), Some(0));
    }

    #[test]
    fn widening_stops_at_both_ends() {
        let t = Target { hit: hit(vec![level(0, 0, 10, 10), level(0, 0, 50, 50)]), level: 0 };
        assert_eq!(widen(&t, -1).level, 0);
        assert_eq!(widen(&t, 1).level, 1);
        assert_eq!(widen(&t, 5).level, 1);
    }

    #[test]
    fn bare_windows_say_so() {
        let t = Target { hit: Hit { bare: true, ..hit(vec![level(0, 0, 800, 600)]) }, level: 0 };
        assert_eq!(tag(&t).1, "Whole window");
        assert!(!tag(&t).2.is_empty());
    }

    #[test]
    fn tags_name_the_thing_or_its_kind() {
        let mut l = level(0, 0, 10, 10);
        let t = Target { hit: hit(vec![l.clone()]), level: 0 };
        assert_eq!(tag(&t).1, "panel");
        l.label = "Save".into();
        let t = Target { hit: hit(vec![l]), level: 0 };
        assert_eq!(tag(&t), ("Code".into(), "Save".into(), String::new()));
    }
}
