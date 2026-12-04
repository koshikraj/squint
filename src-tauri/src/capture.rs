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
    grab_screen(&dest).await?;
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

#[cfg(target_os = "linux")]
async fn grab_screen(dest: &Path) -> Result<(), String> {
    use ashpd::desktop::screenshot::Screenshot;

    let response = Screenshot::request()
        .interactive(false)
        .modal(false)
        .send()
        .await
        .map_err(|e| format!("The screenshot service didn't respond: {e}"))?
        .response()
        .map_err(|e| format!("The screenshot wasn't taken: {e}"))?;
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
async fn grab_screen(_dest: &Path) -> Result<(), String> {
    Err("Screen capture is only available on Linux so far.".into())
}

#[tauri::command]
pub fn current_capture(state: State<'_, CaptureState>) -> Option<Capture> {
    state.current.lock().ok()?.clone()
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

        let for_agent = if w.max(h) > MAX_AGENT_EDGE {
            selection.resize(MAX_AGENT_EDGE, MAX_AGENT_EDGE, FilterType::Triangle)
        } else {
            selection
        };
        let mut png = Vec::new();
        for_agent
            .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
            .map_err(|e| e.to_string())?;

        Ok(Crop {
            path: dest.to_string_lossy().into_owned(),
            base64: base64::engine::general_purpose::STANDARD.encode(png),
            width: w,
            height: h,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
