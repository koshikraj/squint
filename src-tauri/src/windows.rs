use std::{fs, path::PathBuf, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalSize, WebviewWindow, Window};

use crate::capture::CaptureState;

/// Squint's one window. It is either the capture, a fullscreen layer with the
/// frozen screen and the floating chat; the bubble, a small chat with no
/// title bar that GNOME Shell keeps beside the thing it's about; or the app,
/// a normal window with the sidebar, chats and settings. All are the same
/// page, so a chat can move between them without restarting its agent.
pub const MAIN: &str = "main";

const MIN_APP: Size = Size { width: 560.0, height: 480.0 };
const DEFAULT_APP: Size = Size { width: 1040.0, height: 680.0 };

#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum Mode {
    #[default]
    Hidden,
    Capture,
    Bubble,
    App,
}

/// The app window's size in logical pixels.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct Size {
    width: f64,
    height: f64,
}

/// A screen of the app to open, e.g. `settings`. None leaves the choice to the page.
#[derive(Clone, Serialize)]
pub struct OpenRequest {
    screen: Option<String>,
}

#[derive(Default)]
pub struct WindowState {
    mode: Mutex<Mode>,
    /// The app window's size as you last left it.
    size: Mutex<Option<Size>>,
    /// Where the app should open, until the page picks it up.
    open: Mutex<Option<OpenRequest>>,
    /// The app window was maximized when it last turned into the bubble or
    /// the capture, so it comes back maximized.
    maximized: Mutex<bool>,
    file: Option<PathBuf>,
}

impl WindowState {
    /// Reads the app window's saved size.
    pub fn load(app: &AppHandle) -> Self {
        let file = app.path().app_config_dir().ok().map(|d| d.join("window.json"));
        let size = file
            .as_ref()
            .and_then(|f| fs::read_to_string(f).ok())
            .and_then(|s| serde_json::from_str::<Size>(&s).ok())
            .filter(|s| s.width >= MIN_APP.width && s.height >= MIN_APP.height);
        Self {
            size: Mutex::new(size),
            file,
            ..Self::default()
        }
    }

    fn mode(&self) -> Mode {
        self.mode.lock().map(|m| *m).unwrap_or_default()
    }

    /// Sets the mode and returns the one it replaces.
    fn set_mode(&self, mode: Mode) -> Mode {
        self.mode
            .lock()
            .map(|mut m| std::mem::replace(&mut *m, mode))
            .unwrap_or_default()
    }

    fn size(&self) -> Size {
        self.size.lock().ok().and_then(|s| *s).unwrap_or(DEFAULT_APP)
    }

    /// Writes the app window's size to disk, so it opens at that size next time.
    pub fn save(&self) {
        let (Some(file), Some(size)) = (&self.file, self.size.lock().ok().and_then(|s| *s)) else {
            return;
        };
        if let Some(dir) = file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string(&size) {
            let _ = fs::write(file, json);
        }
    }
}

pub(crate) fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

/// Shows the capture as a fullscreen layer over everything.
///
/// The window stays decorated: GTK hides the title bar and resize edges while
/// a window is fullscreen and brings them back for the app. (Created without
/// decorations, it never gets a usable title bar on Wayland, and Tauri's
/// frameless resize handler would take clicks at the screen edges.)
pub fn show_capture_window(app: &AppHandle) {
    let state = app.state::<WindowState>();
    let was = state.set_mode(Mode::Capture);
    left(was, &state);
    if let Some(w) = window(app) {
        keep_maximized(was, &w, &state);
        let _ = w.set_decorations(true);
        // GNOME won't fullscreen a fixed-size window that isn't already
        // screen-sized, so the window must stay resizable. Undo the app's
        // minimum size too.
        let _ = w.set_resizable(true);
        let _ = w.set_min_size(None::<LogicalSize<f64>>);
        let _ = w.set_skip_taskbar(true);
        let _ = w.set_always_on_top(true);
        let _ = w.set_fullscreen(true);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Shows the app: an ordinary window you can move and resize, at the size you
/// last gave it. GNOME decides where it goes.
pub fn show_app_window(app: &AppHandle) {
    let Some(w) = window(app) else { return };
    let state = app.state::<WindowState>();
    let was = state.set_mode(Mode::App);
    if was == Mode::App && w.is_visible().unwrap_or(false) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return;
    }
    left(was, &state);
    // A window leaving fullscreen keeps its fullscreen spot: the top-left
    // corner, partly under GNOME's top bar. Hidden and shown again, it is
    // placed like a new window instead.
    let _ = w.hide();
    let _ = w.set_fullscreen(false);
    let _ = w.set_decorations(true);
    let _ = w.set_always_on_top(false);
    let _ = w.set_skip_taskbar(false);
    let _ = w.set_min_size(Some(LogicalSize::new(MIN_APP.width, MIN_APP.height)));
    let size = state.size();
    let _ = w.set_size(LogicalSize::new(size.width, size.height));
    let _ = w.set_title("Squint");
    let _ = w.show();
    if state.maximized.lock().map(|m| *m).unwrap_or(false) {
        let _ = w.maximize();
    }
    let _ = w.set_focus();
}

/// Leaving the app, remembers whether it was maximized, so it comes back so.
fn keep_maximized(was: Mode, w: &WebviewWindow, state: &WindowState) {
    if was == Mode::App
        && let Ok(mut m) = state.maximized.lock()
    {
        *m = w.is_maximized().unwrap_or(false);
    }
}

pub fn hide(app: &AppHandle) {
    let state = app.state::<WindowState>();
    left(state.set_mode(Mode::Hidden), &state);
    if let Some(w) = window(app) {
        let _ = w.hide();
    }
}

/// Leaving the app keeps its size; leaving the bubble takes its pin away.
fn left(mode: Mode, state: &WindowState) {
    match mode {
        Mode::App => state.save(),
        #[cfg(target_os = "linux")]
        Mode::Bubble => {
            tauri::async_runtime::spawn(crate::shell::release());
        }
        _ => {}
    }
}

/// Shows the chat as a small bubble with no title bar, `width` by `height`.
/// GNOME Shell's extension places it beside the thing it's about.
pub fn show_bubble_window(app: &AppHandle, width: f64, height: f64) {
    let state = app.state::<WindowState>();
    let was = state.set_mode(Mode::Bubble);
    if was != Mode::Bubble {
        left(was, &state);
    }
    let Some(w) = window(app) else { return };
    keep_maximized(was, &w, &state);
    // Shown again, the window would be new to GNOME, so one already showing
    // only changes size.
    if was == Mode::Bubble && w.is_visible().unwrap_or(false) {
        let _ = w.set_min_size(None::<LogicalSize<f64>>);
        let _ = w.set_size(LogicalSize::new(width, height));
        let _ = w.set_focus();
        return;
    }
    let _ = w.hide();
    // A maximized window ignores its size and can't be moved beside the thing.
    let _ = w.unmaximize();
    let _ = w.set_fullscreen(false);
    let _ = w.set_always_on_top(false);
    let _ = w.set_decorations(false);
    let _ = w.set_min_size(None::<LogicalSize<f64>>);
    let _ = w.set_skip_taskbar(true);
    let _ = w.set_size(LogicalSize::new(width, height));
    let _ = w.set_title("Squint chat");
    let _ = w.show();
    let _ = w.set_focus();
}

/// The bubble grew or shrank with what's in it. Its grip's smallest size no
/// longer holds while the window follows what's in it.
pub fn resize_bubble_window(app: &AppHandle, width: f64, height: f64) {
    if let Some(w) = window(app) {
        let _ = w.set_min_size(None::<LogicalSize<f64>>);
        let _ = w.set_size(LogicalSize::new(width, height));
    }
}

/// True while the window is the chat bubble.
pub fn showing_bubble(app: &AppHandle) -> bool {
    app.state::<WindowState>().mode() == Mode::Bubble && window_visible(app)
}

pub fn window_visible(app: &AppHandle) -> bool {
    window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// True while the window shows a capture.
pub fn showing_capture(app: &AppHandle) -> bool {
    app.state::<WindowState>().mode() == Mode::Capture && window_visible(app)
}

/// Opens the app on `screen`, or where the page sees fit. The page asks for
/// the request with `take_open_request`, as it may not have loaded yet.
pub fn open_app(app: &AppHandle, screen: Option<&str>) {
    if let Ok(mut open) = app.state::<WindowState>().open.lock() {
        *open = Some(OpenRequest {
            screen: screen.map(str::to_string),
        });
    }
    let _ = app.emit_to(MAIN, "app:open", ());
    show_app_window(app);
}

/// Keeps the app window's size as you resize it.
pub fn resized(window: &Window, size: PhysicalSize<u32>) {
    let state = window.state::<WindowState>();
    if state.mode() != Mode::App
        || window.is_fullscreen().unwrap_or(true)
        || window.is_maximized().unwrap_or(true)
        || window.is_minimized().unwrap_or(true)
    {
        return;
    }
    let Ok(scale) = window.scale_factor() else { return };
    let logical = size.to_logical::<f64>(scale);
    if logical.width < MIN_APP.width || logical.height < MIN_APP.height {
        return;
    }
    if let Ok(mut s) = state.size.lock() {
        *s = Some(Size {
            width: logical.width,
            height: logical.height,
        });
    }
}

/// The window was closed from its title bar: end live view and tell the
/// page, which closes the open chat.
pub fn window_closed(app: &AppHandle) {
    hide(app);
    #[cfg(target_os = "linux")]
    crate::live::stop(app);
    app.state::<CaptureState>().settle_reveal();
    let _ = app.emit_to(MAIN, "window:closed", ());
}

/// Called by the page once the new screenshot has loaded, so the old one
/// never flashes on screen.
#[tauri::command]
pub fn show_overlay(app: AppHandle) {
    app.state::<CaptureState>().settle_reveal();
    show_capture_window(&app);
}

#[tauri::command]
pub fn show_app(app: AppHandle) {
    app.state::<CaptureState>().settle_reveal();
    show_app_window(&app);
}

#[tauri::command]
pub fn hide_window(app: AppHandle) {
    app.state::<CaptureState>().settle_reveal();
    hide(&app);
}

#[tauri::command]
pub fn take_open_request(state: tauri::State<'_, WindowState>) -> Option<OpenRequest> {
    state.open.lock().ok()?.take()
}
