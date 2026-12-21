//! Full-screen capture through the desktop's screenshot service, and cropping
//! the part the person selects.

use std::{
    io::Cursor,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use base64::Engine;
use image::{imageops::FilterType, ImageFormat};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

/// Longest edge of the image sent to the agent. Bigger images cost more and
/// vision models downscale them anyway; the full-size file stays on disk.
const MAX_AGENT_EDGE: u32 = 1568;
/// Capture folders kept in the cache before older ones are removed.
const KEEP_CAPTURES: usize = 20;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub id: String,
    pub path: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Crop {
    path: String,
    base64: String,
    width: u32,
    height: u32,
}

#[derive(Default)]
pub struct CaptureState {
    pub current: Mutex<Option<Capture>>,
    pub busy: Mutex<bool>,
    /// The capture whose overlay hasn't been shown or dismissed yet. The
    /// fallback reveal only fires while this still names its capture.
    pending_reveal: Mutex<Option<String>>,
}

impl CaptureState {
    pub fn expect_reveal(&self, id: &str) {
        if let Ok(mut pending) = self.pending_reveal.lock() {
            *pending = Some(id.to_string());
        }
    }

    /// The overlay was shown or dismissed, so no fallback should fire.
    pub fn settle_reveal(&self) {
        if let Ok(mut pending) = self.pending_reveal.lock() {
            *pending = None;
        }
    }

    /// True once, if capture `id` is still waiting to be shown.
    pub fn take_reveal(&self, id: &str) -> bool {
        let Ok(mut pending) = self.pending_reveal.lock() else {
            return false;
        };
        if pending.as_deref() == Some(id) {
            *pending = None;
            true
        } else {
            false
        }
    }
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

fn captures_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("No cache folder: {e}"))?
        .join("captures");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Takes a screenshot of the whole screen and stores it in a new capture folder.
pub async fn take(app: &AppHandle) -> Result<Capture, String> {
    let root = captures_dir(app)?;
    prune(&root);
    let id = now_millis().to_string();
    let dir = root.join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join("screen.png");
    grab_screen(app, &dest).await?;
    let (width, height) =
        image::image_dimensions(&dest).map_err(|e| format!("Couldn't read the screenshot: {e}"))?;
    Ok(Capture {
        id,
        path: dest.to_string_lossy().into_owned(),
        width,
        height,
    })
}

/// Removes all but the newest capture folders.
fn prune(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    let excess = dirs.len().saturating_sub(KEEP_CAPTURES - 1);
    for dir in dirs.into_iter().take(excess) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Shown when the desktop refuses a screenshot, almost always because Squint
/// hasn't been allowed to take screenshots yet.
pub const NOT_ALLOWED: &str =
    "Squint isn't allowed to take screenshots yet. Choose Allow screen capture in Squint's settings.";

/// Where the screen-share restore token lives between captures.
fn token_file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("screencast-token"))
}

/// Squint's own GStreamer plugin cache (see `screencast::grab_frame`).
pub fn gst_registry(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("gstreamer-registry.bin"))
}

/// Captures the whole screen: silently through screen sharing when possible,
/// otherwise through the Screenshot portal (which flashes and plays a sound).
#[cfg(target_os = "linux")]
async fn grab_screen(app: &AppHandle, dest: &Path) -> Result<(), String> {
    if let (Some(token), Some(registry)) = (token_file(app), gst_registry(app)) {
        match crate::screencast::grab_frame(dest, &token, &registry).await {
            Ok(()) => return Ok(()),
            Err(e) if e == crate::screencast::CANCELLED => return Err(e),
            Err(e) => eprintln!("squint: silent capture failed, using a screenshot instead: {e}"),
        }
    }
    screenshot_portal(dest).await
}

#[cfg(target_os = "linux")]
async fn screenshot_portal(dest: &Path) -> Result<(), String> {
    use ashpd::desktop::{screenshot::Screenshot, ResponseError};

    let response = Screenshot::request()
        .interactive(false)
        .modal(false)
        .send()
        .await
        .map_err(|e| format!("The screenshot service didn't respond: {e}"))?
        .response()
        .map_err(|e| match e {
            ashpd::Error::Response(ResponseError::Other) => NOT_ALLOWED.to_string(),
            ashpd::Error::Response(ResponseError::Cancelled) => "The screenshot was cancelled.".into(),
            other => format!("The screenshot wasn't taken: {other}"),
        })?;
    let uri = response.uri().as_str();
    let src = url::Url::parse(uri)
        .ok()
        .and_then(|u| u.to_file_path().ok())
        .ok_or_else(|| format!("The screenshot is somewhere Squint can't read: {uri}"))?;
    // GNOME saves portal screenshots into ~/Pictures/Screenshots. Move ours out.
    if std::fs::rename(&src, dest).is_err() {
        std::fs::copy(&src, dest).map_err(|e| format!("Couldn't copy the screenshot: {e}"))?;
        let _ = std::fs::remove_file(&src);
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
async fn grab_screen(_app: &AppHandle, _dest: &Path) -> Result<(), String> {
    Err("Screen capture is only available on Linux so far.".into())
}

/// The capture the page should show when it (re)loads: one still
/// waiting to be revealed, or the one on screen. A closed capture stays closed.
/// Base64 PNG for an agent, shrunk so its longest edge is at most
/// `MAX_AGENT_EDGE`.
/// A part of the live screen picked by pointing, as the page gets it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picked {
    pub path: String,
    pub base64: String,
    pub width: u32,
    pub height: u32,
    /// The text of the thing it shows, when it was picked by clicking it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element: Option<PickedText>,
}

#[derive(Clone, Serialize)]
pub struct PickedText {
    pub app: String,
    pub label: String,
    pub text: String,
}

/// Saves a PNG of a picked part of the screen in a new capture folder.
pub fn keep_picked(app: &AppHandle, png: &[u8]) -> Result<Picked, String> {
    let img = image::load_from_memory_with_format(png, ImageFormat::Png)
        .map_err(|e| format!("Couldn't read the picked area: {e}"))?;
    let root = captures_dir(app)?;
    prune(&root);
    let dir = root.join(now_millis().to_string());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join("selection.png");
    std::fs::write(&dest, png).map_err(|e| format!("Couldn't save the picked area: {e}"))?;
    Ok(Picked {
        path: dest.to_string_lossy().into_owned(),
        width: img.width(),
        height: img.height(),
        base64: agent_png(img)?,
        element: None,
    })
}

pub fn agent_png(img: image::DynamicImage) -> Result<String, String> {
    let img = if img.width().max(img.height()) > MAX_AGENT_EDGE {
        img.resize(MAX_AGENT_EDGE, MAX_AGENT_EDGE, FilterType::Triangle)
    } else {
        img
    };
    let mut png = Vec::new();
    img.write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

#[tauri::command]
pub fn current_capture(app: AppHandle, state: State<'_, CaptureState>) -> Option<Capture> {
    let capture = state.current.lock().ok()?.clone()?;
    let waiting = state
        .pending_reveal
        .lock()
        .ok()
        .is_some_and(|p| p.as_deref() == Some(capture.id.as_str()));
    (waiting || crate::windows::showing_capture(&app)).then_some(capture)
}

/// Saves the selected region (in image pixels) next to the screenshot and
/// returns it, downscaled if large, as base64 PNG for the agent.
#[tauri::command]
pub async fn crop_capture(
    state: State<'_, CaptureState>,
    id: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<Crop, String> {
    let capture = state
        .current
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .filter(|c| c.id == id)
        .ok_or("That capture is gone. Capture again.")?;

    tauri::async_runtime::spawn_blocking(move || {
        let img = image::open(&capture.path).map_err(|e| format!("Couldn't open the screenshot: {e}"))?;
        let x = x.min(img.width().saturating_sub(1));
        let y = y.min(img.height().saturating_sub(1));
        let w = width.clamp(1, img.width() - x);
        let h = height.clamp(1, img.height() - y);
        let selection = img.crop_imm(x, y, w, h);

        let dest = Path::new(&capture.path).with_file_name(format!("selection-{}.png", now_millis()));
        selection
            .save(&dest)
            .map_err(|e| format!("Couldn't save the selection: {e}"))?;

        Ok(Crop {
            path: dest.to_string_lossy().into_owned(),
            base64: agent_png(selection)?,
            width: w,
            height: h,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePermission {
    /// `granted`, `denied`, `unset` or `unknown`.
    state: &'static str,
    /// `silent` (screen sharing) or `screenshot` (shutter sound and flash).
    method: Option<&'static str>,
    /// The app id the screenshot service sees Squint as.
    app_id: Option<String>,
}

/// The app id xdg-desktop-portal gives an unsandboxed app: taken from the
/// systemd scope it runs in, e.g. `app-gnome-dev.squint.app-1234.scope`.
fn portal_app_id() -> Option<String> {
    let cgroup = std::fs::read_to_string("/proc/self/cgroup").ok()?;
    app_id_from_unit(cgroup.lines().last()?.rsplit('/').next()?)
}

fn app_id_from_unit(unit: &str) -> Option<String> {
    let name = unit
        .strip_suffix(".scope")
        .and_then(|s| s.rsplit_once('-').map(|(head, _random)| head))
        .or_else(|| unit.strip_suffix(".service").map(|s| s.split('@').next().unwrap_or(s)))?
        .strip_prefix("app-")?;
    // Drop the launcher prefix ("gnome-") if there is one.
    let id = name.split_once('-').map(|(_, id)| id).unwrap_or(name);
    (!id.is_empty()).then(|| id.to_string())
}

/// Whether Squint may capture, and how. A saved screen-share token means
/// silent capture; otherwise this reads the screenshot permission GNOME stored.
#[tauri::command]
pub fn capture_permission(app: AppHandle) -> CapturePermission {
    let app_id = portal_app_id();
    if token_file(&app).is_some_and(|t| t.is_file()) {
        return CapturePermission { state: "granted", method: Some("silent"), app_id };
    }
    let Some(id) = app_id.as_deref() else {
        return CapturePermission { state: "unknown", method: None, app_id };
    };
    let out = std::process::Command::new("gdbus")
        .args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.impl.portal.PermissionStore",
            "--object-path",
            "/org/freedesktop/impl/portal/PermissionStore",
            "--method",
            "org.freedesktop.impl.portal.PermissionStore.Lookup",
            "screenshot",
            "screenshot",
        ])
        .output();
    let text = match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).into_owned(),
        // No screenshot table yet means nothing was ever allowed.
        _ => String::new(),
    };
    let (state, method) = if text.contains(&format!("'{id}': ['yes']")) {
        ("granted", Some("screenshot"))
    } else if text.contains(&format!("'{id}': ['no']")) {
        ("denied", None)
    } else {
        ("unset", None)
    };
    CapturePermission { state, method, app_id }
}

/// Captures once and throws the picture away, so GNOME shows its one-time
/// dialog: "Share screen" for silent capture, or "Allow screenshots" (which
/// GNOME only shows while Squint's settings window has focus).
#[tauri::command]
pub async fn request_capture_permission(app: AppHandle) -> Result<CapturePermission, String> {
    let probe = captures_dir(&app)?.join("permission-check.png");
    let result = grab_screen(&app, &probe).await;
    let _ = std::fs::remove_file(&probe);
    result.map(|_| capture_permission(app))
}

#[cfg(test)]
mod tests {
    use super::{app_id_from_unit, CaptureState};

    #[test]
    fn fallback_reveal_fires_only_for_an_unsettled_current_capture() {
        let state = CaptureState::default();
        state.expect_reveal("a");
        state.settle_reveal(); // shown or dismissed
        assert!(!state.take_reveal("a"));

        state.expect_reveal("b");
        state.expect_reveal("c"); // a newer capture replaced it
        assert!(!state.take_reveal("b"));
        assert!(state.take_reveal("c"));
        assert!(!state.take_reveal("c"));
    }

    #[test]
    fn reads_app_ids_from_scope_names() {
        let id = |u: &str| app_id_from_unit(u);
        assert_eq!(id("app-gnome-dev.squint.app-4242.scope").as_deref(), Some("dev.squint.app"));
        assert_eq!(id("app-com.anthropic.Claude-4079.scope").as_deref(), Some("com.anthropic.Claude"));
        assert_eq!(id("app-dev.squint.app@abc.service").as_deref(), Some("dev.squint.app"));
        assert_eq!(id("session-2.scope"), None);
    }
}
