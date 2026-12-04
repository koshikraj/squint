use tauri::{AppHandle, Manager, WebviewWindow};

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

pub fn show_overlay_window(app: &AppHandle) {
    if let Some(w) = window(app, OVERLAY) {
        let _ = w.set_fullscreen(true);
        let _ = w.show();
        let _ = w.set_focus();
    }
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
