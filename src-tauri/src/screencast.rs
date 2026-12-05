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
    PersistMode, Session,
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

/// An open screen-share session for one monitor. Close it when done: GNOME
/// shows its screen-sharing icon for as long as it is open.
pub struct ScreenStream {
    proxy: Screencast,
    session: Session<Screencast>,
    /// The PipeWire node that carries the frames.
    pub node: u32,
    /// The shared monitor's size in stream pixels, when the portal reports it.
    pub size: Option<(u32, u32)>,
}

impl ScreenStream {
    /// Starts sharing the monitor, skipping GNOME's dialog when `token_file`
    /// holds a valid restore token, and saves the new token.
    pub async fn open(token_file: &Path) -> Result<Self, String> {
        let proxy = Screencast::new()
            .await
            .map_err(|e| format!("Screen sharing isn't available: {e}"))?;
        let session = proxy
            .create_session(Default::default())
            .await
            .map_err(|e| format!("Couldn't start screen sharing: {e}"))?;
        match Self::start(&proxy, &session, token_file).await {
            Ok((node, size)) => Ok(Self { proxy, session, node, size }),
            Err(e) => {
                let _ = session.close().await;
                Err(e)
            }
        }
    }

    async fn start(
        proxy: &Screencast,
        session: &Session<Screencast>,
        token_file: &Path,
    ) -> Result<(u32, Option<(u32, u32)>), String> {
        let token = std::fs::read_to_string(token_file).ok();
        proxy
            .select_sources(
                session,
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
            .start(session, None, Default::default())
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

        let stream = streams
            .streams()
            .first()
            .ok_or("Screen sharing started without a screen")?;
        let size = stream
            .size()
            .and_then(|(w, h)| Some((u32::try_from(w).ok()?, u32::try_from(h).ok()?)));
        Ok((stream.pipe_wire_node_id(), size))
    }

    /// A new PipeWire connection to the stream, for one reader.
    pub async fn remote(&self) -> Result<OwnedFd, String> {
        self.proxy
            .open_pipe_wire_remote(&self.session, Default::default())
            .await
            .map_err(|e| format!("Couldn't open the screen stream: {e}"))
    }

    pub async fn close(self) {
        let _ = self.session.close().await;
    }
}

/// A `gst-launch-1.0` command that reads the PipeWire connection `remote` and
/// uses Squint's own plugin cache. `options` are gst-launch flags (`-q`, `-m`),
/// `src` extra `pipewiresrc` properties, and `pipeline` everything after it.
pub fn gst_command(
    remote: &OwnedFd,
    node: u32,
    registry: &Path,
    options: &[&str],
    src: &[&str],
    pipeline: &[String],
) -> Command {
    let fd = remote.as_raw_fd();
    // Let gst-launch inherit the connection under the same fd number.
    // SAFETY: clears FD_CLOEXEC on an fd the caller keeps open while gst runs.
    unsafe { libc::fcntl(fd, libc::F_SETFD, 0) };
    let mut cmd = Command::new("gst-launch-1.0");
    cmd.args(options)
        .args(["pipewiresrc".to_string(), format!("fd={fd}"), format!("path={node}")])
        .args(src)
        .arg("!")
        .args(pipeline)
        .env("GST_REGISTRY", registry)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    cmd
}

/// Saves one frame of the shared screen to `dest` as PNG. `token_file` keeps
/// the restore token between captures. `registry` is GStreamer's plugin cache:
/// Squint keeps its own, because Tauri adds a plugin folder to
/// `GST_PLUGIN_PATH` and sharing the system cache would force a slow rescan.
pub async fn grab_frame(dest: &Path, token_file: &Path, registry: &Path) -> Result<(), String> {
    let stream = ScreenStream::open(token_file).await?;
    let result = async {
        let remote = stream.remote().await?;
        save_frame(remote, stream.node, dest, registry).await
    }
    .await;
    stream.close().await;
    result
}

/// Reads one buffer from the PipeWire stream with GStreamer and writes a PNG.
async fn save_frame(remote: OwnedFd, node: u32, dest: &Path, registry: &Path) -> Result<(), String> {
    let pipeline = ["videoconvert", "!", "pngenc", "!", "filesink"]
        .iter()
        .map(|s| s.to_string())
        .chain([format!("location={}", dest.display())])
        .collect::<Vec<_>>();
    let mut child = gst_command(&remote, node, registry, &["-q"], &["num-buffers=1"], &pipeline)
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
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
