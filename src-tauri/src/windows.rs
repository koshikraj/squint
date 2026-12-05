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

/// Shows the overlay as a borderless, fullscreen layer over everything.
pub fn show_overlay_window(app: &AppHandle) {
    if let Some(w) = window(app, OVERLAY) {
        let _ = w.set_decorations(false);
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

/// Turns the overlay into an ordinary, movable chat window, so the screen
/// underneath can be used while the agent watches the selected region. GNOME
/// decides where it goes.
#[tauri::command]
pub fn overlay_as_window(app: AppHandle) {
    if let Some(w) = window(&app, OVERLAY) {
        let _ = w.set_fullscreen(false);
        let _ = w.set_always_on_top(false);
        let _ = w.set_decorations(true);
        let _ = w.set_resizable(true);
        let _ = w.set_skip_taskbar(false);
        let _ = w.set_min_size(Some(LogicalSize::new(360.0, 420.0)));
        let _ = w.set_size(LogicalSize::new(440.0, 680.0));
        let _ = w.set_title("Squint");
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
