use tauri::{AppHandle, Emitter, LogicalSize, Manager, WebviewWindow};

use crate::capture::CaptureState;

pub const OVERLAY: &str = "overlay";
pub const SETTINGS: &str = "settings";

fn window(app: &AppHandle, label: &str) -> Option<WebviewWindow> {
    app.get_webview_window(label)
}

pub fn show_settings(app: &AppHandle) {
    if let Some(w) = window(app, SETTINGS) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Shows the overlay as a fullscreen layer over everything.
///
/// The overlay stays decorated: GTK hides the title bar and resize edges while
/// a window is fullscreen and brings them back for the chat window. (Created
/// without decorations, it never gets a usable title bar on Wayland, and
/// Tauri's frameless resize handler would take clicks at the screen edges.)
pub fn show_overlay_window(app: &AppHandle) {
    if let Some(w) = window(app, OVERLAY) {
        // GNOME won't fullscreen a fixed-size window that isn't already
        // screen-sized, so the overlay must stay resizable (it shows as a plain
        // 800×600 window otherwise). Undo the chat window's minimum size too.
        let _ = w.set_resizable(true);
        let _ = w.set_min_size(None::<tauri::LogicalSize<f64>>);
        let _ = w.set_skip_taskbar(true);
        let _ = w.set_always_on_top(true);
        let _ = w.set_fullscreen(true);
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Turns the overlay into an ordinary chat window you can move and resize, so
/// the screen underneath can be used while the agent watches the selected
/// region. GNOME decides where it goes.
#[tauri::command]
pub fn overlay_as_window(app: AppHandle) {
    if let Some(w) = window(&app, OVERLAY) {
        // No size is set here: a window leaving fullscreen goes back to the
        // size it had before, which is the overlay's 440×680 from the config
        // the first time and after that the size you last gave the chat.
        let _ = w.set_min_size(Some(LogicalSize::new(360.0, 420.0)));
        // A window leaving fullscreen keeps its fullscreen spot: the top-left
        // corner, partly under GNOME's top bar. Hidden and shown again, it is
        // placed like a new window instead.
        let _ = w.hide();
        let _ = w.set_fullscreen(false);
        let _ = w.set_always_on_top(false);
        let _ = w.set_skip_taskbar(false);
        let _ = w.set_title("Squint");
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The overlay or chat window was closed from its title bar: end live view
/// and tell the page to drop the chat.
pub fn overlay_dismissed(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    crate::live::stop(app);
    app.state::<CaptureState>().settle_reveal();
    let _ = app.emit_to(OVERLAY, "overlay:dismissed", ());
}

pub fn hide_overlay_window(app: &AppHandle) {
    if let Some(w) = window(app, OVERLAY) {
        let _ = w.hide();
    }
}

pub fn overlay_visible(app: &AppHandle) -> bool {
    window(app, OVERLAY)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// Called by the overlay page once the new screenshot has loaded, so the old
/// one never flashes on screen.
#[tauri::command]
pub fn show_overlay(app: AppHandle) {
    app.state::<CaptureState>().settle_reveal();
    show_overlay_window(&app);
}

#[tauri::command]
pub fn hide_overlay(app: AppHandle) {
    app.state::<CaptureState>().settle_reveal();
    hide_overlay_window(&app);
}

#[tauri::command]
pub fn open_settings(app: AppHandle) {
    show_settings(&app);
}
