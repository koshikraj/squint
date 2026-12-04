//! Apps started from the app menu or a desktop shortcut don't get the PATH that
//! the user's shell rc files build, so `npx`, `claude` or `codex` installed with
//! nvm, npm or into ~/.local/bin are not found. Read PATH from a login shell once
//! at startup and merge it in.

use std::{
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const MARKER: &str = "__SQUINT_PATH__";

/// Must run before any threads start, because it changes the environment.
pub fn import_login_shell_path() {
    let Some(login_path) = login_shell_path() else {
        return;
    };
    let current = std::env::var("PATH").unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let merged: Vec<&str> = login_path
        .split(':')
        .chain(current.split(':'))
        .filter(|p| !p.is_empty() && seen.insert(*p))
        .collect();
    // SAFETY: called from `main` before Tauri or any other thread starts.
    unsafe { std::env::set_var("PATH", merged.join(":")) };
}

fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
    let mut child = Command::new(shell)
        .args(["-ilc", &format!("printf '{MARKER}%s' \"$PATH\"")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // A slow or interactive rc file must not hang startup.
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let path = text.rsplit_once(MARKER)?.1.trim();
    (!path.is_empty()).then(|| path.to_string())
}
