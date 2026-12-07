//! Runs agent processes (ACP adapters) and pipes their stdio to the webview.
//! The ACP protocol itself is handled in TypeScript.

use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, Command},
    sync::{oneshot, Mutex as AsyncMutex},
};

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
pub enum ProcessEvent {
    Stdout { line: String },
    Stderr { line: String },
    Exit { code: Option<i32> },
}

struct AgentProcess {
    stdin: Arc<AsyncMutex<ChildStdin>>,
    kill: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct Agents {
    procs: Mutex<HashMap<String, AgentProcess>>,
}

impl Agents {
    fn remove(&self, id: &str) -> Option<AgentProcess> {
        self.procs.lock().ok()?.remove(id)
    }

    /// Stops every agent, used when Squint quits.
    pub fn kill_all(&self) {
        if let Ok(mut procs) = self.procs.lock() {
            for (_, mut p) in procs.drain() {
                if let Some(tx) = p.kill.take() {
                    let _ = tx.send(());
                }
            }
        }
    }
}

#[tauri::command]
pub async fn agent_spawn(
    app: AppHandle,
    state: State<'_, Agents>,
    id: String,
    command: String,
    args: Vec<String>,
    cwd: String,
    on_event: Channel<ProcessEvent>,
) -> Result<(), String> {
    let mut cmd = Command::new(&command);
    cmd.args(&args)
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Own process group, so stopping `npx` also stops the node process it starts.
    #[cfg(unix)]
    cmd.process_group(0);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Couldn't start `{command}`: {e}"))?;
    let pid = child.id();
    let stdin = child.stdin.take().ok_or("The agent has no stdin")?;
    let stdout = child.stdout.take().ok_or("The agent has no stdout")?;
    let stderr = child.stderr.take().ok_or("The agent has no stderr")?;

    let out = on_event.clone();
    let stdout_task = tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if out.send(ProcessEvent::Stdout { line }).is_err() {
                break;
            }
        }
    });

    let err = on_event.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = err.send(ProcessEvent::Stderr { line });
        }
    });

    let (kill_tx, kill_rx) = oneshot::channel::<()>();
    let waiter_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let status = tokio::select! {
            status = child.wait() => status.ok(),
            _ = kill_rx => {
                stop_group(pid).await;
                let _ = child.kill().await;
                child.wait().await.ok()
            }
        };
        // Let the last stdout lines through before reporting the exit.
        let _ = tokio::time::timeout(Duration::from_millis(500), stdout_task).await;
        let _ = on_event.send(ProcessEvent::Exit {
            code: status.and_then(|s| s.code()),
        });
        app.state::<Agents>().remove(&waiter_id);
    });

    state.procs.lock().map_err(|e| e.to_string())?.insert(
        id,
        AgentProcess {
            stdin: Arc::new(AsyncMutex::new(stdin)),
            kill: Some(kill_tx),
        },
    );
    Ok(())
}

/// Asks the whole process group to stop, then forces it after a moment.
async fn stop_group(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        let pgid = pid as libc::pid_t;
        // SAFETY: signals the process group this module created with process_group(0).
        unsafe { libc::kill(-pgid, libc::SIGTERM) };
        tokio::time::sleep(Duration::from_millis(800)).await;
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
    }
    #[cfg(not(unix))]
    let _ = pid;
}

#[tauri::command]
pub async fn agent_write(state: State<'_, Agents>, id: String, data: String) -> Result<(), String> {
    let stdin = state
        .procs
        .lock()
        .map_err(|e| e.to_string())?
        .get(&id)
        .map(|p| p.stdin.clone())
        .ok_or("The agent isn't running")?;
    let mut stdin = stdin.lock().await;
    stdin
        .write_all(data.as_bytes())
        .await
        .map_err(|e| format!("Couldn't write to the agent: {e}"))?;
    stdin.flush().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn agent_kill(state: State<'_, Agents>, id: String) {
    if let Some(tx) = state.remove(&id).and_then(|mut p| p.kill.take()) {
        let _ = tx.send(());
    }
}

/// Whether `command` is an executable path or can be found on PATH.
/// The folder agents are started in when Squint only reads the options they
/// offer, kept apart from captures. Created if needed.
#[tauri::command]
pub fn options_workdir(app: AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("agent-options");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn command_exists(command: String) -> bool {
    if command.contains('/') {
        return is_executable(Path::new(&command));
    }
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| is_executable(&dir.join(&command))))
        .unwrap_or(false)
}

fn is_executable(path: &Path) -> bool {
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}
