//! Live view, two ways. After a frozen capture it keeps a screen-share
//! session open and saves the selected region whenever the screen changes (at
//! most `MAX_FPS` times a second). After pointing at a thing on the live
//! screen it asks Squint's GNOME Shell extension for the thing's box instead,
//! following the thing as it moves, with no screen sharing. Either way the
//! newest frame is always `<cache>/live/latest.png`; the chat and Squint's MCP
//! `look` tool read it from there.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::oneshot,
};

use crate::{
    capture::CaptureState,
    elements::{self, Follow, Rect},
    shell, windows,
};

/// Frames per second the live view saves while the screen is changing.
const MAX_FPS: u32 = 4;
/// Saved frames kept on disk; older ones are deleted by GStreamer.
const KEEP_FRAMES: u32 = 6;

#[derive(Default)]
pub struct LiveState {
    stop: Mutex<Option<oneshot::Sender<()>>>,
    /// Where frames sent to the agent are kept: beside the capture or the snap.
    keep: Mutex<Option<PathBuf>>,
    /// Where the watched text comes from and what its tag said, to send the
    /// text fresh.
    thing: Mutex<Option<(Source, (String, String))>>,
    /// True while a picked thing is watched through the extension.
    watching_pick: AtomicBool,
    /// A box the person resized the watched one to, for the loop to take up.
    reshape: Mutex<Option<Rect>>,
}

/// Where a watched pick's text comes from.
#[derive(Clone)]
enum Source {
    /// The thing that was clicked, wherever it is now.
    Thing(Follow),
    /// Whatever shows inside an area the person resized.
    Area(Rect),
}

impl Source {
    async fn text(&self) -> String {
        match self {
            Source::Thing(follow) => follow.text().await,
            Source::Area(area) => elements::text_in_area(*area).await.map(|(_, t)| t).unwrap_or_default(),
        }
    }
}

/// While a picked thing is watched, makes `area` what is watched, and says
/// so. False when nothing picked is being watched.
pub(crate) fn reshape_watched(app: &AppHandle, area: Rect) -> bool {
    let state = app.state::<LiveState>();
    if !state.watching_pick.load(Ordering::SeqCst) {
        return false;
    }
    if let Ok(mut r) = state.reshape.lock() {
        *r = Some(area);
    }
    true
}

/// How often a watched thing is captured: as often as the screen share saves.
const WATCH_EVERY: Duration = Duration::from_millis(1000 / MAX_FPS as u64);
/// Failed captures in a row before watching gives up.
const WATCH_FAILURES: u32 = 3;

/// Selected region in screenshot pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Region {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// What `videocrop` removes from each edge of a stream frame.
#[derive(Debug, PartialEq, Eq)]
struct Margins {
    left: u32,
    right: u32,
    top: u32,
    bottom: u32,
}

/// Maps a region on the screenshot onto the stream, which can differ in size
/// (for example with display scaling), and returns the edges to crop away.
fn crop_margins(region: Region, screenshot: (u32, u32), stream: (u32, u32)) -> Margins {
    let sx = stream.0 as f64 / screenshot.0.max(1) as f64;
    let sy = stream.1 as f64 / screenshot.1.max(1) as f64;
    let left = ((region.x as f64 * sx).round() as u32).min(stream.0.saturating_sub(1));
    let top = ((region.y as f64 * sy).round() as u32).min(stream.1.saturating_sub(1));
    let width = ((region.width as f64 * sx).round() as u32).clamp(1, stream.0 - left);
    let height = ((region.height as f64 * sy).round() as u32).clamp(1, stream.1 - top);
    Margins {
        left,
        right: stream.0 - left - width,
        top,
        bottom: stream.1 - top - height,
    }
}

/// Picks the saved file name out of a `gst-launch-1.0 -m` bus message line.
fn saved_frame(line: &str) -> Option<&str> {
    let rest = line.split_once("GstMultiFileSink, filename=(string)")?.1;
    if let Some(quoted) = rest.strip_prefix('"') {
        quoted.split('"').next()
    } else {
        rest.split(',').next()
    }
    .filter(|f| !f.is_empty())
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

pub fn live_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("live"))
}

/// Tells the MCP `look` tool whether live view is on.
fn write_state(dir: &Path, active: bool) {
    let state = serde_json::json!({ "active": active, "updatedAt": now_millis() as u64 });
    let _ = std::fs::write(dir.join("state.json"), state.to_string());
}

/// Makes `frame` the newest live frame. The rename is atomic, so readers never
/// see a half-written file.
fn publish(dir: &Path, frame: &Path) -> bool {
    let tmp = dir.join("latest.tmp");
    std::fs::copy(frame, &tmp).is_ok() && std::fs::rename(&tmp, dir.join("latest.png")).is_ok()
}

/// Makes `png` the newest live frame, atomically like `publish`.
fn publish_png(dir: &Path, png: &[u8]) -> bool {
    let tmp = dir.join("latest.tmp");
    std::fs::write(&tmp, png).is_ok() && std::fs::rename(&tmp, dir.join("latest.png")).is_ok()
}

/// Remembers where kept frames go and what thing, if any, is watched.
fn set_watched(app: &AppHandle, keep: PathBuf, thing: Option<(Source, (String, String))>) {
    let state = app.state::<LiveState>();
    if let Ok(mut k) = state.keep.lock() {
        *k = Some(keep);
    }
    if let Ok(mut t) = state.thing.lock() {
        *t = thing;
    }
}

/// Watches the thing picked on the live screen through Squint's GNOME Shell
/// extension: its box is captured a few times a second, following the thing
/// as it moves, and only frames that changed are kept. The extension shows a
/// "Live" outline and badge around it meanwhile.
#[tauri::command]
pub async fn live_watch_pick(app: AppHandle) -> Result<(), String> {
    stop(&app);
    let picked = app
        .state::<shell::BubbleState>()
        .picked()
        .ok_or("There's nothing picked to watch. Point at something first.")?;
    let dir = live_dir(&app).ok_or("No cache folder for live view")?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut follow = picked.follow.clone();
    let mut rect = match &follow {
        Some(f) => f.rect().await.ok_or("What you picked isn't on screen any more.")?,
        None => picked.thing,
    };
    // The live outline takes the pin's place, and neither is in the frames.
    shell::clear_pin().await;
    let mut last = shell::capture_area(rect).await?;
    if !publish_png(&dir, &last) {
        return Err("Couldn't save the first live frame".into());
    }
    if let Err(e) = shell::show_watching(rect).await {
        return Err(format!("Squint's GNOME Shell extension can't show live view yet; install it again and log out and back in. ({e})"));
    }

    write_state(&dir, true);
    // A clicked thing's text is read from it; a resized area's from inside
    // it. A dragged area is a picture only.
    let source = match (&follow, &picked.about) {
        (Some(f), _) => Some(Source::Thing(f.clone())),
        (None, Some(_)) => Some(Source::Area(rect)),
        (None, None) => None,
    };
    let about = picked.about.clone().unwrap_or_default();
    set_watched(&app, picked.folder.clone(), source.map(|s| (s, about.clone())));
    {
        let state = app.state::<LiveState>();
        state.watching_pick.store(true, Ordering::SeqCst);
        if let Ok(mut r) = state.reshape.lock() {
            *r = None;
        }
    }
    let (tx, mut stop_rx) = oneshot::channel::<()>();
    if let Ok(mut slot) = app.state::<LiveState>().stop.lock() {
        *slot = Some(tx);
    }

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut failures = 0;
        let reason = loop {
            tokio::select! {
                _ = &mut stop_rx => break None,
                _ = tokio::time::sleep(WATCH_EVERY) => {}
            }
            // Resized by the person: the new box stays where they put it.
            let reshaped = app2.state::<LiveState>().reshape.lock().ok().and_then(|mut r| r.take());
            if let Some(area) = reshaped {
                follow = None;
                rect = area;
                let _ = shell::show_watching(rect).await;
                if let Ok(mut t) = app2.state::<LiveState>().thing.lock() {
                    *t = Some((Source::Area(area), (about.0.clone(), "Area".into())));
                }
            }
            if let Some(f) = &follow {
                match f.rect().await {
                    Some(now) if now != rect => {
                        rect = now;
                        let _ = shell::show_watching(rect).await;
                    }
                    Some(_) => {}
                    None => break Some("What you were watching is gone.".to_string()),
                }
            }
            match shell::capture_area(rect).await {
                Ok(png) => {
                    failures = 0;
                    if png != last && publish_png(&dir, &png) {
                        last = png;
                        let _ = app2.emit_to(windows::MAIN, "live:frame", now_millis() as u64);
                    }
                }
                Err(e) => {
                    failures += 1;
                    if failures >= WATCH_FAILURES {
                        break Some(format!("Squint's GNOME Shell extension stopped answering: {e}"));
                    }
                }
            }
        };
        shell::hide_watching().await;
        write_state(&dir, false);
        let state = app2.state::<LiveState>();
        state.watching_pick.store(false, Ordering::SeqCst);
        if let Ok(mut t) = state.thing.lock() {
            *t = None;
        }
        let _ = app2.emit_to(windows::MAIN, "live:stopped", Stopped { reason });
    });
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stopped {
    /// Why live view ended, when it wasn't asked to.
    reason: Option<String>,
}

/// Stops live view, if it's on. Screen sharing ends a moment later.
pub fn stop(app: &AppHandle) {
    if let Some(tx) = app.state::<LiveState>().stop.lock().ok().and_then(|mut s| s.take()) {
        let _ = tx.send(());
    }
}

#[tauri::command]
pub fn live_stop(app: AppHandle) {
    stop(&app);
}

/// Starts live view of `region` (screenshot pixels) of capture `id`.
#[tauri::command]
pub async fn live_start(
    app: AppHandle,
    captures: State<'_, CaptureState>,
    id: String,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<(), String> {
    stop(&app);
    let region = Region { x, y, width, height };
    let capture = captures
        .current
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .filter(|c| c.id == id)
        .ok_or("That capture is gone. Capture again.")?;

    let dir = live_dir(&app).ok_or("No cache folder for live view")?;
    let frames = dir.join("frames");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&frames).map_err(|e| e.to_string())?;

    // Until the screen changes there are no new frames, so start from the
    // region of the screenshot the person just selected.
    set_watched(
        &app,
        Path::new(&capture.path).parent().map(Path::to_path_buf).unwrap_or_default(),
        None,
    );
    let seed = image::open(&capture.path)
        .map_err(|e| format!("Couldn't open the screenshot: {e}"))?
        .crop_imm(x, y, width.max(1), height.max(1));
    seed.save(dir.join("latest.png")).map_err(|e| e.to_string())?;

    let token = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("screencast-token");
    let registry = crate::capture::gst_registry(&app).ok_or("No cache folder for GStreamer")?;

    let stream = crate::screencast::ScreenStream::open(&token).await?;
    let margins = crop_margins(
        region,
        (capture.width, capture.height),
        stream.size.unwrap_or((capture.width, capture.height)),
    );
    let remote = match stream.remote().await {
        Ok(r) => r,
        Err(e) => {
            stream.close().await;
            return Err(e);
        }
    };

    // GNOME sends frames only when the screen changes; the caps cap that at
    // MAX_FPS at the source. (`videorate` can't be used: it asserts on the
    // stream's frames, which carry no duration.)
    let pipeline: Vec<String> = vec![
        format!("video/x-raw,framerate=0/1,max-framerate={MAX_FPS}/1"),
        "!".into(),
        "videocrop".into(),
        format!("left={}", margins.left),
        format!("right={}", margins.right),
        format!("top={}", margins.top),
        format!("bottom={}", margins.bottom),
        "!".into(),
        "videoconvert".into(),
        "!".into(),
        "pngenc".into(),
        "!".into(),
        "multifilesink".into(),
        format!("location={}", frames.join("frame-%05d.png").display()),
        format!("max-files={KEEP_FRAMES}"),
        "post-messages=true".into(),
    ];
    let mut child = match crate::screencast::gst_command(&remote, stream.node, &registry, &["-m"], &[], &pipeline)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            stream.close().await;
            return Err(format!("Couldn't run gst-launch-1.0: {e}"));
        }
    };
    let stdout = child.stdout.take().ok_or("gst-launch-1.0 has no output")?;

    write_state(&dir, true);
    let (tx, mut stop_rx) = oneshot::channel::<()>();
    if let Ok(mut slot) = app.state::<LiveState>().stop.lock() {
        *slot = Some(tx);
    }

    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        let reason = loop {
            tokio::select! {
                _ = &mut stop_rx => {
                    let _ = child.kill().await;
                    break None;
                }
                line = lines.next_line() => match line {
                    Ok(Some(line)) => {
                        if saved_frame(&line).is_some_and(|f| publish(&dir, Path::new(f))) {
                            let _ = app2.emit_to(windows::MAIN, "live:frame", now_millis() as u64);
                        }
                    }
                    _ => {
                        let _ = child.wait().await;
                        break Some("Screen sharing stopped.".to_string());
                    }
                }
            }
        };
        drop(remote);
        stream.close().await;
        write_state(&dir, false);
        let _ = app2.emit_to(windows::MAIN, "live:stopped", Stopped { reason });
    });
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFrame {
    path: String,
    base64: String,
    taken_at: u64,
    /// The watched thing's text as it is now, when a thing is watched.
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<LiveText>,
}

#[derive(Serialize)]
pub struct LiveText {
    app: String,
    label: String,
    text: String,
}

/// The region as it looks now: copies the newest frame beside the capture or
/// snap (so the chat keeps it) and returns it ready for the agent, with the
/// watched thing's text read again.
#[tauri::command]
pub async fn live_look(app: AppHandle) -> Result<LiveFrame, String> {
    let dir = live_dir(&app).ok_or("No cache folder for live view")?;
    let state = app.state::<LiveState>();
    let keep_dir = state
        .keep
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or("There's nothing being watched.")?;
    let thing = state.thing.lock().ok().and_then(|t| t.clone());
    let text = match thing {
        Some((source, (app_name, label))) => {
            let text = source.text().await;
            (!text.trim().is_empty()).then_some(LiveText { app: app_name, label, text })
        }
        None => None,
    };
    let mut frame = tauri::async_runtime::spawn_blocking(move || {
        let latest = dir.join("latest.png");
        let taken_at = std::fs::metadata(&latest)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or_default();
        let keep = keep_dir.join(format!("live-{}.png", now_millis()));
        std::fs::copy(&latest, &keep).map_err(|e| format!("No live frame yet: {e}"))?;
        let img = image::open(&keep).map_err(|e| format!("Couldn't read the live frame: {e}"))?;
        Ok::<_, String>(LiveFrame {
            path: keep.to_string_lossy().into_owned(),
            base64: crate::capture::agent_png(img)?,
            taken_at,
            text: None,
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    frame.text = text;
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crops_the_region_out_of_a_same_size_stream() {
        let r = Region { x: 100, y: 50, width: 400, height: 300 };
        assert_eq!(
            crop_margins(r, (1920, 1080), (1920, 1080)),
            Margins { left: 100, right: 1420, top: 50, bottom: 730 }
        );
    }

    #[test]
    fn scales_the_region_to_a_bigger_stream() {
        let r = Region { x: 100, y: 50, width: 400, height: 300 };
        assert_eq!(
            crop_margins(r, (1920, 1080), (3840, 2160)),
            Margins { left: 200, right: 2840, top: 100, bottom: 1460 }
        );
    }

    #[test]
    fn never_crops_past_the_frame() {
        let r = Region { x: 1900, y: 1070, width: 400, height: 300 };
        let m = crop_margins(r, (1920, 1080), (1920, 1080));
        assert_eq!(m.left + m.right + 20, 1920);
        assert_eq!(m.top + m.bottom + 10, 1080);
    }

    #[test]
    fn reads_saved_frames_from_bus_messages() {
        let line = r#"Got message #42 from element "multifilesink0" (element): GstMultiFileSink, filename=(string)/c/live/frames/frame-00003.png, index=(int)3, timestamp=(guint64)1;"#;
        assert_eq!(saved_frame(line), Some("/c/live/frames/frame-00003.png"));
        let quoted = r#"GstMultiFileSink, filename=(string)"/my cache/frame-00001.png", index=(int)1"#;
        assert_eq!(saved_frame(quoted), Some("/my cache/frame-00001.png"));
        assert_eq!(saved_frame("Setting pipeline to PLAYING ..."), None);
    }
}
