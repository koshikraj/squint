//! The chat bubble beside the thing it's about. Squint's window becomes a
//! small chat with no title bar, and its GNOME Shell extension moves it next
//! to the picked thing, keeps it on top, and pins the thing with an outline
//! and thought dots.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager, State};
use tokio::sync::OnceCell;
use zbus::{Connection, Structure, Variant};

use crate::elements::{Follow, Rect, SHELL_IFACE, SHELL_NAME, SHELL_PATH};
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

async fn ask<B, R>(method: &str, body: &B) -> Result<R, String>
where
    B: serde::Serialize + zbus::DynamicType,
    R: serde::de::DeserializeOwned + zbus::Type,
{
    let bus = BUS
        .get_or_try_init(|| async { Connection::session().await })
        .await
        .map_err(|e| e.to_string())?;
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

/// Asks the extension to put the bubble beside its thing.
async fn place(app: &AppHandle, focus: bool) -> Result<(), String> {
    let state = app.state::<BubbleState>();
    let thing = state.thing.lock().ok().and_then(|t| *t).ok_or("Nothing is picked")?;
    let (width, height, max) = state.size.lock().ok().and_then(|s| *s).ok_or("The bubble has no size yet")?;
    let options: HashMap<&str, Variant> = HashMap::from([
        ("rect", Variant::from(Structure::from((thing.x, thing.y, thing.w, thing.h)))),
        ("size", Variant::from(Structure::from((width.round() as i32, height.round() as i32)))),
        ("max", Variant::from(max.round() as i32)),
        ("focus", Variant::from(focus)),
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
    place(&app, true).await?;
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
    place(&app, false).await
}

/// Brings the bubble back as it was, after pointing ended without a pick.
pub async fn show_again(app: &AppHandle) -> bool {
    let size = app.state::<BubbleState>().size.lock().ok().and_then(|s| *s);
    let Some((width, height, _)) = size else { return false };
    if place(app, true).await.is_err() {
        return false;
    }
    windows::show_bubble_window(app, width, height);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding_is_not_a_change() {
        let a = Rect { x: 10, y: 10, w: 100, h: 40 };
        assert!(moved_little(a, Rect { x: 11, y: 9, ..a }));
        assert!(!moved_little(a, Rect { y: 30, ..a }));
        assert!(!moved_little(a, Rect { w: 60, ..a }));
    }
}
