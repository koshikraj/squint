mod agent;
mod capture;
mod chats;
#[cfg(target_os = "linux")]
mod mcp;
#[cfg(target_os = "linux")]
mod live;
#[cfg(target_os = "linux")]
pub mod screencast;
mod shell_env;
mod shortcut;
mod tray;
mod windows;

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, RunEvent};

use crate::{agent::Agents, capture::CaptureState};

#[cfg(target_os = "linux")]
pub use mcp::serve_look;

/// Takes a screenshot and opens the overlay on it. The overlay window shows
/// itself once the screenshot has loaded (see `windows::show_overlay`).
pub fn start_capture(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<CaptureState>();
        {
            let Ok(mut busy) = state.busy.lock() else { return };
            if *busy {
                return;
            }
            *busy = true;
        }

        // A new capture replaces any live view, and the overlay must be gone
        // before the screenshot is taken.
        live::stop(&app);
        if windows::overlay_visible(&app) {
            windows::hide_overlay_window(&app);
            tokio::time::sleep(Duration::from_millis(180)).await;
        }

        match capture::take(&app).await {
            Ok(c) => {
                if let Ok(mut current) = state.current.lock() {
                    *current = Some(c.clone());
                }
                state.expect_reveal(&c.id);
                let id = c.id.clone();
                let _ = app.emit_to(windows::OVERLAY, "capture:ready", c);
                // Fallback in case the overlay page never reports that it loaded.
                // It stands down once the overlay was shown or dismissed, or a
                // newer capture took over.
                let late = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    if late.state::<CaptureState>().take_reveal(&id) {
                        eprintln!("squint: the overlay didn't report its screenshot loading; showing it anyway");
                        windows::show_overlay_window(&late);
                    }
                });
            }
            Err(message) => {
                eprintln!("squint: capture failed: {message}");
                // Settings is where the person can fix it (usually by allowing capture).
                let _ = app.emit_to(windows::SETTINGS, "capture:error", message);
                windows::show_settings(&app);
            }
        }

        if let Ok(mut busy) = state.busy.lock() {
            *busy = false;
        }
    });
}

/// The chat's snap button: captures the screen again so another part of it
/// can be added to the open chat.
#[tauri::command]
fn take_snap(app: AppHandle) {
    start_capture(&app);
}

/// `--capture` captures; a plain launch or a second launch opens settings.
fn handle_args(app: &AppHandle, args: &[String], second_launch: bool) {
    if args.iter().any(|a| a == "--capture") {
        start_capture(app);
    } else if second_launch || !args.iter().any(|a| a == "--background") {
        windows::show_settings(app);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    shell_env::import_login_shell_path();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            handle_args(app, &argv, true);
        }))
        .plugin(tauri_plugin_store::Builder::default().build())
        // Opens links from agents' answers in the default browser.
        .plugin(tauri_plugin_opener::init())
        .manage(CaptureState::default())
        .manage(Agents::default())
        .manage(live::LiveState::default())
        .setup(|app| {
            tray::create(app.handle())?;
            shortcut::refresh(app.handle());
            #[cfg(target_os = "linux")]
            if let Some(registry) = capture::gst_registry(app.handle()) {
                screencast::warm_up(registry);
            }
            let args: Vec<String> = std::env::args().collect();
            handle_args(app.handle(), &args, false);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep windows alive in the background; the tray quits the app.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                if window.label() == windows::OVERLAY {
                    windows::overlay_dismissed(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            windows::hide_overlay,
            windows::show_overlay,
            windows::overlay_as_window,
            windows::open_settings,
            take_snap,
            capture::current_capture,
            capture::crop_capture,
            capture::capture_permission,
            capture::request_capture_permission,
            live::live_start,
            live::live_look,
            live::live_stop,
            mcp::look_server,
            agent::agent_spawn,
            agent::agent_write,
            agent::agent_kill,
            agent::command_exists,
            agent::options_workdir,
            chats::chat_create,
            chats::chat_save,
            chats::chat_load,
            chats::chats_list,
            chats::chat_keep_snap,
            shortcut::shortcut_status,
            shortcut::install_shortcut,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Squint");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Agents>().kill_all();
        }
    });
}
