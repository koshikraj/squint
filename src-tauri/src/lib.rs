mod agent;
mod capture;
mod chats;
#[cfg(target_os = "linux")]
pub mod elements;
#[cfg(target_os = "linux")]
mod pointing;
#[cfg(target_os = "linux")]
mod shell;
#[cfg(target_os = "linux")]
mod mcp;
#[cfg(target_os = "linux")]
mod live;
#[cfg(target_os = "linux")]
pub mod screencast;
#[cfg(target_os = "linux")]
mod setup;
mod shell_env;
mod shortcut;
mod tray;
mod windows;

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, RunEvent};

use crate::{agent::Agents, capture::CaptureState, windows::WindowState};

#[cfg(target_os = "linux")]
pub use mcp::serve_look;

/// Takes a screenshot and shows the capture on it. The window shows itself
/// once the screenshot has loaded (see `windows::show_overlay`).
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

        // A new capture replaces any live view.
        live::stop(&app);

        // With Squint's GNOME Shell extension, the person points at things on
        // the live screen. Without it, the screen freezes as before.
        match pointing::start(&app).await {
            Ok(()) => {
                if let Ok(mut busy) = state.busy.lock() {
                    *busy = false;
                }
                return;
            }
            Err(e) => eprintln!("squint: pointing on the live screen is off, freezing the screen instead: {e}"),
        }

        // Squint's window must be gone before the screenshot is taken.
        if windows::window_visible(&app) {
            windows::hide(&app);
            tokio::time::sleep(Duration::from_millis(180)).await;
        }

        match capture::take(&app).await {
            Ok(c) => {
                if let Ok(mut current) = state.current.lock() {
                    *current = Some(c.clone());
                }
                state.expect_reveal(&c.id);
                let id = c.id.clone();
                let _ = app.emit_to(windows::MAIN, "capture:ready", c);
                // Fallback in case the page never reports that the screenshot
                // loaded. It stands down once the capture was shown or closed,
                // or a newer capture took over.
                let late = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    if late.state::<CaptureState>().take_reveal(&id) {
                        eprintln!("squint: the page didn't report its screenshot loading; showing it anyway");
                        windows::show_capture_window(&late);
                    }
                });
            }
            Err(message) => {
                eprintln!("squint: capture failed: {message}");
                // Settings is where the person can fix it (usually by allowing capture).
                let _ = app.emit_to(windows::MAIN, "capture:error", message);
                windows::open_app(&app, Some("settings"));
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

/// `--capture` captures; a plain launch or a second launch opens the app.
fn handle_args(app: &AppHandle, args: &[String], second_launch: bool) {
    if args.iter().any(|a| a == "--capture") {
        start_capture(app);
    } else if second_launch || !args.iter().any(|a| a == "--background") {
        windows::open_app(app, None);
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
        .manage(elements::ElementsState::default())
        .manage(pointing::PointingState::default())
        .manage(shell::BubbleState::default())
        .setup(|app| {
            app.manage(WindowState::load(app.handle()));
            tray::create(app.handle())?;
            shortcut::refresh(app.handle());
            #[cfg(target_os = "linux")]
            if let Some(registry) = capture::gst_registry(app.handle()) {
                screencast::warm_up(registry);
            }
            // A Squint update may carry a newer extension than the one installed.
            #[cfg(target_os = "linux")]
            setup::update_installed(app.handle());
            // The pin and the watched box can be resized at any time.
            #[cfg(target_os = "linux")]
            tauri::async_runtime::spawn(shell::listen(app.handle().clone()));
            let args: Vec<String> = std::env::args().collect();
            handle_args(app.handle(), &args, false);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Keep the window alive in the background; the tray quits the app.
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                windows::window_closed(window.app_handle());
            }
            tauri::WindowEvent::Resized(size) => windows::resized(window, *size),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            windows::show_overlay,
            windows::show_app,
            windows::hide_window,
            windows::take_open_request,
            take_snap,
            capture::current_capture,
            capture::crop_capture,
            capture::capture_permission,
            capture::request_capture_permission,
            elements::element_at,
            elements::element_text,
            elements::element_text_in,
            shell::show_bubble,
            shell::resize_bubble,
            shell::bubble_sized,
            shell::bubble_drag,
            live::live_start,
            live::live_look,
            live::live_watch_pick,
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
            setup::pointing_setup,
            setup::pointing_install,
            setup::pointing_extension,
            setup::pointing_extensions_on,
            setup::pointing_accessibility,
            setup::log_out,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Squint");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Agents>().kill_all();
            app.state::<WindowState>().save();
        }
    });
}
