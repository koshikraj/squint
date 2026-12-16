//! Saved chats. Each chat has its own folder under the app's data folder
//! (`~/.local/share/dev.squint.app/chats/<id>/`) holding `chat.json` and the
//! snaps sent in it. The agent runs in that folder too, so the chat can be
//! picked up again later.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const CHAT_FILE: &str = "chat.json";

/// Sent to every window when a chat is saved, with the chat's id.
pub const CHANGED_EVENT: &str = "chats:changed";

/// A new chat's id and folder.
#[derive(Serialize, Debug)]
pub struct NewChat {
    id: String,
    dir: String,
}

/// What the chat list shows, read from a chat's `chat.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatSummary {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub agent_name: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
    /// File names of the snaps sent in the chat, oldest first.
    #[serde(default)]
    pub snaps: Vec<String>,
    /// The chat's folder. Not stored in the file; filled in when listing.
    #[serde(default, skip_deserializing)]
    pub dir: String,
}

/// Chat ids name folders, so only letters, digits and `-` are allowed.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn chat_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if valid_id(id) {
        Ok(root.join(id))
    } else {
        Err(format!("`{id}` isn't a chat id."))
    }
}

/// Makes a new chat folder named after the time, with a suffix if that's taken.
fn create_in(root: &Path, now: u128) -> Result<(String, PathBuf), String> {
    let base = now.to_string();
    let mut id = base.clone();
    let mut n = 1;
    while root.join(&id).exists() {
        n += 1;
        id = format!("{base}-{n}");
    }
    let dir = root.join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    Ok((id, dir))
}

/// Writes `json` as the chat's `chat.json`, replacing the old one in one step.
fn save_in(root: &Path, id: &str, json: &str) -> Result<(), String> {
    let dir = chat_dir(root, id)?;
    let summary: ChatSummary =
        serde_json::from_str(json).map_err(|e| format!("That isn't a saved chat: {e}"))?;
    if summary.id != id {
        return Err(format!("The chat says it is `{}`, not `{id}`.", summary.id));
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let tmp = dir.join("chat.json.tmp");
    std::fs::write(&tmp, json).map_err(|e| format!("Couldn't save the chat: {e}"))?;
    std::fs::rename(&tmp, dir.join(CHAT_FILE)).map_err(|e| format!("Couldn't save the chat: {e}"))
}

fn load_in(root: &Path, id: &str) -> Result<String, String> {
    let file = chat_dir(root, id)?.join(CHAT_FILE);
    std::fs::read_to_string(&file).map_err(|e| format!("Couldn't open the chat: {e}"))
}

/// Every saved chat, most recently active first. Folders without a readable
/// `chat.json` are skipped.
fn list_in(root: &Path) -> Vec<ChatSummary> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut chats: Vec<ChatSummary> = entries
        .filter_map(|entry| {
            let dir = entry.ok()?.path();
            let text = std::fs::read_to_string(dir.join(CHAT_FILE)).ok()?;
            let mut chat: ChatSummary = serde_json::from_str(&text).ok()?;
            chat.dir = dir.to_string_lossy().into_owned();
            Some(chat)
        })
        .collect();
    chats.sort_by_key(|c| std::cmp::Reverse(c.updated_at));
    chats
}

/// Copies a snap into the chat's folder as `snap-<n>.png` and returns the copy.
/// Only files inside `allowed` (Squint's own folders) can be copied.
fn keep_snap_in(root: &Path, id: &str, src: &Path, allowed: &[PathBuf]) -> Result<PathBuf, String> {
    let dir = chat_dir(root, id)?;
    let src = src
        .canonicalize()
        .map_err(|e| format!("Couldn't find {}: {e}", src.display()))?;
    let inside = allowed
        .iter()
        .filter_map(|a| a.canonicalize().ok())
        .any(|a| src.starts_with(a));
    if !inside {
        return Err("Only snaps Squint took can be added to a chat.".into());
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let dest = (1..)
        .map(|n| dir.join(format!("snap-{n}.png")))
        .find(|p| !p.exists())
        .expect("some snap number is free");
    std::fs::copy(&src, &dest).map_err(|e| format!("Couldn't keep the snap: {e}"))?;
    Ok(dest)
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No data folder: {e}"))?
        .join("chats");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    Ok(dir)
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default()
}

/// Makes a folder for a new chat. The agent runs in it.
#[tauri::command]
pub async fn chat_create(app: AppHandle) -> Result<NewChat, String> {
    let (id, dir) = create_in(&root(&app)?, now_millis())?;
    Ok(NewChat {
        id,
        dir: dir.to_string_lossy().into_owned(),
    })
}

/// Saves a chat and tells every window it changed.
#[tauri::command]
pub async fn chat_save(app: AppHandle, id: String, json: String) -> Result<(), String> {
    save_in(&root(&app)?, &id, &json)?;
    let _ = app.emit(CHANGED_EVENT, &id);
    Ok(())
}

/// The chat's `chat.json`, as text.
#[tauri::command]
pub async fn chat_load(app: AppHandle, id: String) -> Result<String, String> {
    load_in(&root(&app)?, &id)
}

#[tauri::command]
pub async fn chats_list(app: AppHandle) -> Result<Vec<ChatSummary>, String> {
    Ok(list_in(&root(&app)?))
}

/// Copies a snap into the chat's folder, so it outlasts the capture it came
/// from, and returns the copy's path.
#[tauri::command]
pub async fn chat_keep_snap(app: AppHandle, id: String, path: String) -> Result<String, String> {
    let root = root(&app)?;
    let mut allowed = vec![root.clone()];
    if let Ok(cache) = app.path().app_cache_dir() {
        allowed.push(cache);
    }
    let kept = keep_snap_in(&root, &id, Path::new(&path), &allowed)?;
    Ok(kept.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder for one test, removed when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("squint-chats-{name}-{}", now_millis()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn chat_json(id: &str, updated_at: u64) -> String {
        format!(
            r#"{{"version":1,"id":"{id}","title":"Why is this failing?","agentId":"claude-code","agentName":"Claude Code","createdAt":1,"updatedAt":{updated_at},"snaps":["snap-1.png"],"items":[]}}"#
        )
    }

    #[test]
    fn create_picks_a_free_folder() {
        let tmp = TempDir::new("create");
        let (first, _) = create_in(&tmp.0, 42).unwrap();
        let (second, dir) = create_in(&tmp.0, 42).unwrap();
        assert_eq!(first, "42");
        assert_eq!(second, "42-2");
        assert!(dir.is_dir());
    }

    #[test]
    fn saves_loads_and_lists_newest_first() {
        let tmp = TempDir::new("list");
        save_in(&tmp.0, "older", &chat_json("older", 10)).unwrap();
        save_in(&tmp.0, "newer", &chat_json("newer", 20)).unwrap();
        save_in(&tmp.0, "older", &chat_json("older", 5)).unwrap();

        assert_eq!(load_in(&tmp.0, "older").unwrap(), chat_json("older", 5));
        let chats = list_in(&tmp.0);
        let ids: Vec<&str> = chats.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["newer", "older"]);
        assert_eq!(chats[0].title, "Why is this failing?");
        assert_eq!(chats[0].snaps, ["snap-1.png"]);
        assert_eq!(chats[0].dir, tmp.0.join("newer").to_string_lossy());
    }

    #[test]
    fn list_skips_folders_without_a_chat() {
        let tmp = TempDir::new("skip");
        std::fs::create_dir_all(tmp.0.join("empty")).unwrap();
        std::fs::create_dir_all(tmp.0.join("broken")).unwrap();
        std::fs::write(tmp.0.join("broken").join(CHAT_FILE), "not json").unwrap();
        assert!(list_in(&tmp.0).is_empty());
    }

    #[test]
    fn refuses_bad_ids_and_mismatched_chats() {
        let tmp = TempDir::new("ids");
        assert!(save_in(&tmp.0, "../escape", &chat_json("../escape", 1)).is_err());
        assert!(save_in(&tmp.0, "a", &chat_json("b", 1)).is_err());
        assert!(save_in(&tmp.0, "a", "{}").is_err());
        assert!(load_in(&tmp.0, "a/b").is_err());
    }

    #[test]
    fn keeps_snaps_from_allowed_folders_only() {
        let tmp = TempDir::new("snaps");
        let root = tmp.0.join("chats");
        let cache = tmp.0.join("cache");
        std::fs::create_dir_all(&cache).unwrap();
        let crop = cache.join("crop.png");
        std::fs::write(&crop, b"png").unwrap();
        let outside = tmp.0.join("secret.txt");
        std::fs::write(&outside, b"no").unwrap();
        let allowed = vec![root.clone(), cache.clone()];

        let first = keep_snap_in(&root, "chat", &crop, &allowed).unwrap();
        let second = keep_snap_in(&root, "chat", &crop, &allowed).unwrap();
        assert_eq!(first, root.join("chat").join("snap-1.png"));
        assert_eq!(second, root.join("chat").join("snap-2.png"));
        assert_eq!(std::fs::read(&first).unwrap(), b"png");

        // A snap carried over from another chat is allowed.
        assert!(keep_snap_in(&root, "other", &first, &allowed).is_ok());
        assert!(keep_snap_in(&root, "chat", &outside, &allowed).is_err());
    }
}
