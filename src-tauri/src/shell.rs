//! The chat bubble beside the thing it's about. Squint's window becomes a
//! small chat with no title bar, and its GNOME Shell extension moves it next
//! to the picked thing, keeps it on top, and pins the thing with an outline
//! and thought dots. The pin has handles: resizing it snaps the new box.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use futures_util::StreamExt;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::OnceCell;
use zbus::{Connection, MatchRule, MessageStream, Structure, Variant};

use crate::capture::{self, PickedText};
use crate::elements::{self, Follow, Rect, SHELL_IFACE, SHELL_NAME, SHELL_PATH};
use crate::windows;

const CALL_TIMEOUT: Duration = Duration::from_secs(3);

static BUS: OnceCell<Connection> = OnceCell::const_new();

/// How often a pinned thing is checked for changes.
const FOLLOW_EVERY: Duration = Duration::from_millis(700);

/// What the bubble is about and how big it is, to place it again.
#[derive(Default)]
pub struct BubbleState {
    thing: Mutex<Option<Rect>>,
    /// The picked thing itself, when it was clicked rather than dragged over.
    follow: Mutex<Option<Follow>>,
    /// What the tag said about it: the app and the thing.
    about: Mutex<Option<(String, String)>>,
    /// Where its snap was saved, to keep live frames beside it.
    folder: Mutex<Option<PathBuf>>,
    /// Width, height and tallest height of the bubble window.
    size: Mutex<Option<(f64, f64, f64)>>,
    /// Counts picks, so following an older one stops.
    picks: AtomicU64,
}

impl BubbleState {
    /// The bubble is now about `thing`, on screen.
    pub fn set_thing(&self, thing: Rect, follow: Option<Follow>, about: Option<(String, String)>, folder: PathBuf) -> u64 {
        if let Ok(mut t) = self.thing.lock() {
            *t = Some(thing);
        }
        if let Ok(mut f) = self.follow.lock() {
            *f = follow;
        }
        if let Ok(mut a) = self.about.lock() {
            *a = about;
        }
        if let Ok(mut f) = self.folder.lock() {
            *f = Some(folder);
        }
        self.picks.fetch_add(1, Ordering::SeqCst) + 1
    }
}

/// The picked thing, to watch it live: where it is, how to follow it, what
/// the tag said, and where its snap is.
pub(crate) struct Picked {
    pub thing: Rect,
    pub follow: Option<Follow>,
    pub about: Option<(String, String)>,
    pub folder: PathBuf,
}

impl BubbleState {
    pub(crate) fn picked(&self) -> Option<Picked> {
        Some(Picked {
            thing: self.thing.lock().ok().and_then(|t| *t)?,
            follow: self.follow.lock().ok().and_then(|f| f.clone()),
            about: self.about.lock().ok().and_then(|a| a.clone()),
            folder: self.folder.lock().ok().and_then(|f| f.clone())?,
        })
    }
}

/// Takes the pin away when the picked thing moves, changes size, scrolls
/// away or goes, while the bubble about it is open. (The extension already
/// lets go when the thing's window moves.)
pub async fn follow(app: AppHandle, pick: u64, thing: Follow) {
    let Some(first) = thing.rect().await else { return };
    loop {
        tokio::time::sleep(FOLLOW_EVERY).await;
        let state = app.state::<BubbleState>();
        if state.picks.load(Ordering::SeqCst) != pick || !windows::showing_bubble(&app) {
            return;
        }
        match thing.rect().await {
            Some(now) if moved_little(now, first) => {}
            _ => {
                clear_pin().await;
                return;
            }
        }
    }
}

/// True when `a` and `b` differ by a pixel or two, as rounding does.
fn moved_little(a: Rect, b: Rect) -> bool {
    (a.x - b.x).abs() <= 2 && (a.y - b.y).abs() <= 2 && (a.w - b.w).abs() <= 2 && (a.h - b.h).abs() <= 2
}

/// What a resized pick is called in its tag and its text's note.
const AREA: &str = "Area";

/// The connection Squint talks to the extension on. The extension sends the
/// bubble's signals to this connection only.
async fn bus() -> Result<&'static Connection, String> {
    BUS.get_or_try_init(|| async { Connection::session().await })
        .await
        .map_err(|e| e.to_string())
}

async fn ask<B, R>(method: &str, body: &B) -> Result<R, String>
where
    B: serde::Serialize + zbus::DynamicType,
    R: serde::de::DeserializeOwned + zbus::Type,
{
    let bus = bus().await?;
    let reply = tokio::time::timeout(
        CALL_TIMEOUT,
        bus.call_method(Some(SHELL_NAME), SHELL_PATH, Some(SHELL_IFACE), method, body),
    )
    .await
    .map_err(|_| format!("Squint's GNOME Shell extension didn't answer {method}"))?
    .map_err(|e| e.to_string())?;
    reply.body().deserialize::<R>().map_err(|e| e.to_string())
}

async fn call<B>(method: &str, body: &B) -> Result<(), String>
where
    B: serde::Serialize + zbus::DynamicType,
{
    ask::<B, ()>(method, body).await
}

/// A PNG of `rect` of the screen, as it is now.
pub(crate) async fn capture_area(rect: Rect) -> Result<Vec<u8>, String> {
    ask("CaptureArea", &(rect.x, rect.y, rect.w, rect.h)).await
}

/// Shows that Squint is watching `rect` live.
pub(crate) async fn show_watching(rect: Rect) -> Result<(), String> {
    let options: HashMap<&str, Variant> =
        HashMap::from([("rect", Variant::from(Structure::from((rect.x, rect.y, rect.w, rect.h))))]);
    call("ShowWatching", &options).await
}

pub(crate) async fn hide_watching() {
    let _ = call("HideWatching", &()).await;
}

/// Asks the extension to put the bubble beside its thing. Once the person
/// has moved or resized the bubble, it stays where they put it, unless this
/// is a `fresh` placement for a new pick.
async fn place(app: &AppHandle, focus: bool, fresh: bool) -> Result<(), String> {
    let state = app.state::<BubbleState>();
    let thing = state.thing.lock().ok().and_then(|t| *t).ok_or("Nothing is picked")?;
    let (width, height, max) = state.size.lock().ok().and_then(|s| *s).ok_or("The bubble has no size yet")?;
    let options: HashMap<&str, Variant> = HashMap::from([
        ("rect", Variant::from(Structure::from((thing.x, thing.y, thing.w, thing.h)))),
        ("size", Variant::from(Structure::from((width.round() as i32, height.round() as i32)))),
        ("max", Variant::from(max.round() as i32)),
        ("focus", Variant::from(focus)),
        ("fresh", Variant::from(fresh)),
    ]);
    call("PlaceBubble", &options).await
}

/// Takes the pin away and lets the window go back to normal stacking.
pub async fn release() {
    let _ = call("ReleaseBubble", &()).await;
}

/// Takes the pin away; the bubble stays.
pub async fn clear_pin() {
    let _ = call("ClearPin", &()).await;
}

/// Shows the chat as a bubble beside the picked thing. An error (no picked
/// thing, or an extension too old to place windows) means the page should
/// open the chat in the app instead.
#[tauri::command]
pub async fn show_bubble(
    app: AppHandle,
    state: State<'_, BubbleState>,
    width: f64,
    height: f64,
    max_height: f64,
) -> Result<(), String> {
    if let Ok(mut size) = state.size.lock() {
        *size = Some((width, height, max_height));
    }
    // The extension places the window as it appears, so it doesn't jump.
    place(&app, true, true).await?;
    windows::show_bubble_window(&app, width, height);
    Ok(())
}

/// The bubble's contents changed size: the window follows, still beside its thing.
#[tauri::command]
pub async fn resize_bubble(
    app: AppHandle,
    state: State<'_, BubbleState>,
    width: f64,
    height: f64,
    max_height: f64,
) -> Result<(), String> {
    if let Ok(mut size) = state.size.lock() {
        *size = Some((width, height, max_height));
    }
    if !windows::showing_bubble(&app) {
        return Ok(());
    }
    windows::resize_bubble_window(&app, width, height);
    place(&app, false, false).await
}

/// The person resized the bubble with its grip: the window already has the
/// size, so it's only kept for placing the bubble again.
#[tauri::command]
pub fn bubble_sized(state: State<'_, BubbleState>, width: f64, height: f64) {
    if let Ok(mut size) = state.size.lock() {
        *size = Some((width, height, height));
    }
}

/// Lets GNOME move the bubble with the pointer, or resize it from its grip's
/// `corner` ("se" or "sw") no smaller than `min_width` by `min_height`.
#[tauri::command]
pub fn bubble_drag(
    app: AppHandle,
    corner: Option<String>,
    min_width: Option<f64>,
    min_height: Option<f64>,
) -> Result<(), String> {
    use gtk::gdk::WindowEdge;
    let w = windows::window(&app).ok_or("Squint's window is gone")?;
    let edge = match corner.as_deref() {
        None => None,
        Some("sw") => Some(WindowEdge::SouthWest),
        Some(_) => Some(WindowEdge::SouthEast),
    };
    if let (Some(width), Some(height)) = (min_width, min_height) {
        let _ = w.set_min_size(Some(tauri::LogicalSize::new(width, height)));
    }
    w.with_webview(move |webview| {
        use gtk::prelude::*;
        let view: gtk::Widget = webview.inner().upcast();
        let Some(window) = view.toplevel().and_then(|t| t.downcast::<gtk::Window>().ok()) else { return };
        let Some(pointer) = WidgetExt::display(&view).default_seat().and_then(|s| s.pointer()) else { return };
        let (_, x, y) = pointer.position();
        match edge {
            Some(edge) => window.begin_resize_drag(edge, 1, x, y, 0),
            None => window.begin_move_drag(1, x, y, 0),
        }
        release_button(&view, &pointer);
    })
    .map_err(|e| e.to_string())
}

/// GNOME keeps the release of the button that started a drag, so the page
/// would think it's still held and ignore the next click. This tells it the
/// button is up.
fn release_button(view: &gtk::Widget, pointer: &gtk::gdk::Device) {
    use gtk::glib::translate::{ToGlibPtr, ToGlibPtrMut};
    use gtk::prelude::*;
    let Some(gdk_window) = view.window() else { return };
    let mut event = gtk::gdk::Event::new(gtk::gdk::EventType::ButtonRelease);
    event.set_device(Some(pointer));
    // SAFETY: a button-release event is a GdkEventButton. Its window takes a
    // reference of its own, which freeing the event gives back.
    unsafe {
        let raw: *mut gtk::gdk::ffi::GdkEvent = event.to_glib_none_mut().0;
        let button = &mut (*raw).button;
        button.window = gdk_window.to_glib_full();
        button.send_event = 1;
        button.button = 1;
        button.state = gtk::gdk::ffi::GDK_BUTTON1_MASK;
        gtk::ffi::gtk_main_do_event(raw);
    }
}

/// Who owns the extension's name now, so its signals can be told from others.
async fn extension_owner(bus: &Connection) -> Option<String> {
    let reply = bus
        .call_method(
            Some("org.freedesktop.DBus"),
            "/org/freedesktop/DBus",
            Some("org.freedesktop.DBus"),
            "GetNameOwner",
            &SHELL_NAME,
        )
        .await
        .ok()?;
    reply.body().deserialize::<String>().ok()
}

/// Hears, for as long as Squint runs, when the person resizes the pin or the
/// watched box with its handles, and which side of its thing the bubble is on.
pub async fn listen(app: AppHandle) {
    let Ok(bus) = bus().await else { return };
    let rule = MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface(SHELL_IFACE)
        .path(SHELL_PATH)
        .build();
    let stream = match rule {
        Ok(rule) => MessageStream::for_match_rule(rule, bus, None).await,
        Err(e) => Err(e),
    };
    let mut stream = match stream {
        Ok(s) => s,
        Err(e) => {
            eprintln!("squint: can't hear the pin being resized: {e}");
            return;
        }
    };
    while let Some(msg) = stream.next().await {
        let Ok(msg) = msg else { continue };
        let member = msg.header().member().map(|m| m.to_string());
        if !matches!(member.as_deref(), Some("Reshaped" | "Placed")) {
            continue;
        }
        // Only the extension itself can say so.
        let sender = msg.header().sender().map(|s| s.to_string());
        if sender.is_none() || sender != extension_owner(bus).await {
            continue;
        }
        if member.as_deref() == Some("Placed") {
            if let Ok(side) = msg.body().deserialize::<String>() {
                let _ = app.emit_to(windows::MAIN, "bubble:side", side);
            }
        } else if let Ok((x, y, w, h)) = msg.body().deserialize::<(i32, i32, i32, i32)>() {
            reshaped(&app, Rect { x, y, w, h }).await;
        }
    }
}

/// The person resized what was picked, which makes it an area that stays
/// where they put it. While it's watched, live view takes the new box;
/// otherwise the box becomes a new snap, with the text inside it. Either way
/// the bubble moves beside it.
async fn reshaped(app: &AppHandle, area: Rect) {
    let state = app.state::<BubbleState>();
    let Some(old) = state.picked() else { return };
    let app_name = old.about.map(|a| a.0).unwrap_or_default();
    if crate::live::reshape_watched(app, area) {
        state.set_thing(area, None, Some((app_name, AREA.into())), old.folder);
    } else if windows::showing_bubble(app) {
        match snap_area(app, area, app_name).await {
            Ok(picked) => {
                let _ = app.emit_to(windows::MAIN, "pointing:reshaped", picked);
            }
            Err(e) => eprintln!("squint: couldn't snap the resized area: {e}"),
        }
    } else {
        return;
    }
    if let Err(e) = place(app, false, false).await {
        eprintln!("squint: couldn't move the bubble beside the resized area: {e}");
    }
}

/// Snaps `area` as a new pick, with the text inside it.
async fn snap_area(app: &AppHandle, area: Rect, app_name: String) -> Result<capture::Picked, String> {
    // The extension hides the pin while it takes the picture.
    let png = capture_area(area).await?;
    let mut picked = capture::keep_picked(app, &png)?;
    let folder = Path::new(&picked.path).parent().map(Path::to_path_buf).unwrap_or_default();
    let found = elements::text_in_area(area).await;
    let name = found
        .as_ref()
        .map(|(a, _)| a.clone())
        .filter(|a| !a.is_empty())
        .unwrap_or(app_name);
    if let Some((_, text)) = found
        && !text.trim().is_empty()
    {
        picked.element = Some(PickedText { app: name.clone(), label: lines_label(&text), text });
    }
    app.state::<BubbleState>().set_thing(area, None, Some((name, AREA.into())), folder);
    Ok(picked)
}

/// "1 line", "9 lines": what the text chip of a resized pick says.
fn lines_label(text: &str) -> String {
    match text.lines().count() {
        1 => "1 line".into(),
        n => format!("{n} lines"),
    }
}

/// Brings the bubble back as it was, after pointing ended without a pick.
pub async fn show_again(app: &AppHandle) -> bool {
    let size = app.state::<BubbleState>().size.lock().ok().and_then(|s| *s);
    let Some((width, height, _)) = size else { return false };
    if place(app, true, false).await.is_err() {
        return false;
    }
    windows::show_bubble_window(app, width, height);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resized_picks_count_their_lines() {
        assert_eq!(lines_label("Received: 81"), "1 line");
        assert_eq!(lines_label("one\ntwo\n\nfour"), "4 lines");
    }

    #[test]
    fn rounding_is_not_a_change() {
        let a = Rect { x: 10, y: 10, w: 100, h: 40 };
        assert!(moved_little(a, Rect { x: 11, y: 9, ..a }));
        assert!(!moved_little(a, Rect { y: 30, ..a }));
        assert!(!moved_little(a, Rect { w: 60, ..a }));
    }
}
