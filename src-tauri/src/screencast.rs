//! Silent capture: start a short screen-share session through the desktop's
//! ScreenCast portal, save one frame, and stop. Unlike the Screenshot portal,
//! GNOME plays no shutter sound and shows no flash for this.
//!
//! The first time, GNOME asks which screen to share. The portal then returns a
//! restore token; passing it next time skips the dialog. Tokens are single use,
//! so the newest one is always saved.

use std::{
    os::fd::{AsRawFd, OwnedFd},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use ashpd::desktop::{
    screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType},
    PersistMode,
};
use tokio::process::Command;

const FRAME_TIMEOUT: Duration = Duration::from_secs(6);

/// The error when the person closes GNOME's "Share screen" dialog.
pub const CANCELLED: &str = "Screen sharing was cancelled.";

/// Builds GStreamer's plugin cache in the background, so the first capture
/// doesn't pay for the scan.
pub fn warm_up(registry: PathBuf) {
    std::thread::spawn(move || {
        let _ = std::process::Command::new("gst-inspect-1.0")
            .arg("pipewiresrc")
            .env("GST_REGISTRY", registry)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    });
}

/// Saves one frame of the shared screen to `dest` as PNG. `token_file` keeps
/// the restore token between captures. `registry` is GStreamer's plugin cache:
/// Squint keeps its own, because Tauri adds a plugin folder to
/// `GST_PLUGIN_PATH` and sharing the system cache would force a slow rescan.
pub async fn grab_frame(dest: &Path, token_file: &Path, registry: &Path) -> Result<(), String> {
    let proxy = Screencast::new()
        .await
        .map_err(|e| format!("Screen sharing isn't available: {e}"))?;
    let session = proxy
        .create_session(Default::default())
        .await
        .map_err(|e| format!("Couldn't start screen sharing: {e}"))?;

    let result = async {
        let token = std::fs::read_to_string(token_file).ok();
        proxy
            .select_sources(
                &session,
                SelectSourcesOptions::default()
                    .set_cursor_mode(CursorMode::HIDDEN)
                    .set_sources(SourceType::MONITOR)
                    .set_multiple(false)
                    .set_persist_mode(PersistMode::ExplicitlyRevoked)
                    .set_restore_token(token.as_deref().map(str::trim)),
            )
            .await
            .map_err(|e| format!("Couldn't pick the screen to capture: {e}"))?
            .response()
            .map_err(|e| format!("Couldn't pick the screen to capture: {e}"))?;

        let streams = proxy
            .start(&session, None, Default::default())
            .await
            .map_err(|e| format!("Screen sharing didn't start: {e}"))?
            .response()
            .map_err(|e| match e {
                ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled) => {
                    CANCELLED.to_string()
                }
                other => format!("Screen sharing didn't start: {other}"),
            })?;

        if let Some(new_token) = streams.restore_token() {
            if let Some(dir) = token_file.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(token_file, new_token);
        }

        let node = streams
            .streams()
            .first()
            .ok_or("Screen sharing started without a screen")?
            .pipe_wire_node_id();
        let remote = proxy
            .open_pipe_wire_remote(&session, Default::default())
            .await
            .map_err(|e| format!("Couldn't open the screen stream: {e}"))?;

        save_frame(remote, node, dest, registry).await
    }
    .await;

    let _ = session.close().await;
    result
}

/// Reads one buffer from the PipeWire stream with GStreamer and writes a PNG.
async fn save_frame(remote: OwnedFd, node: u32, dest: &Path, registry: &Path) -> Result<(), String> {
    let fd = remote.as_raw_fd();
    // Let gst-launch inherit the PipeWire connection under the same fd number.
    // SAFETY: clears FD_CLOEXEC on an fd this function owns until it returns.
    unsafe { libc::fcntl(fd, libc::F_SETFD, 0) };

    let mut child = Command::new("gst-launch-1.0")
        .args([
            "-q",
            "pipewiresrc",
            &format!("fd={fd}"),
            &format!("path={node}"),
            "num-buffers=1",
            "!",
            "videoconvert",
            "!",
            "pngenc",
            "!",
            "filesink",
            &format!("location={}", dest.display()),
        ])
        .env("GST_REGISTRY", registry)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't run gst-launch-1.0 (install gstreamer1.0-tools): {e}"))?;

    let status = tokio::time::timeout(FRAME_TIMEOUT, child.wait())
        .await
        .map_err(|_| "The screen stream sent no picture.".to_string())?
        .map_err(|e| e.to_string())?;
    drop(remote);

    let size = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    if !status.success() || size == 0 {
        let mut detail = String::new();
        if let Some(mut err) = child.stderr.take() {
            use tokio::io::AsyncReadExt;
            let _ = err.read_to_string(&mut detail).await;
        }
        return Err(format!("Couldn't read a frame from the screen stream. {}", detail.trim()));
    }
    Ok(())
}
