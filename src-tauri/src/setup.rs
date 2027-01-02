//! Setting up pointing on the live screen: Squint's GNOME Shell extension,
//! which Squint carries and installs, and GNOME's accessibility setting,
//! which some apps wait for before they say what's on screen. Chrome and
//! apps built on it ignore it and need `--force-renderer-accessibility`.
//!
//! GNOME Shell only starts an extension it hasn't seen before when the
//! person logs in, so after an install or an update the extension waits for
//! a log out. Until it runs, the shortcut freezes the screen as before.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use zbus::{Connection, OwnedVariant};

use crate::elements::{SHELL_IFACE, SHELL_NAME, SHELL_PATH};
use crate::shortcut::{gsettings, gvariant_string};

pub(crate) const UUID: &str = "squint@squint.it.com";

/// The oldest GNOME Shell the extension runs on.
const OLDEST_SHELL: u32 = 46;

/// GNOME Shell's own extension service. (The bus name
/// org.gnome.Shell.Extensions is a helper for the Extensions app, which
/// isn't always running.)
const EXTENSIONS_NAME: &str = "org.gnome.Shell";
const EXTENSIONS_PATH: &str = "/org/gnome/Shell";
const EXTENSIONS_IFACE: &str = "org.gnome.Shell.Extensions";
const SHELL_SCHEMA: &str = "org.gnome.shell";
const A11Y_SCHEMA: &str = "org.gnome.desktop.interface";
const A11Y_KEY: &str = "toolkit-accessibility";

const CALL_TIMEOUT: Duration = Duration::from_secs(3);
/// How long GNOME Shell takes to turn an extension on or off.
const SETTLE: Duration = Duration::from_millis(400);

/// GNOME Shell's extension states (js/misc/extensionUtils.js).
const STATE_ACTIVE: f64 = 1.0;
const STATE_ERROR: f64 = 3.0;
const STATE_OUT_OF_DATE: f64 = 4.0;

/// Everything the Settings › Pointing tab shows.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PointingSetup {
    desktop: Desktop,
    extension: Extension,
    /// GNOME's accessibility setting, which some apps wait for.
    accessibility: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Desktop {
    /// GNOME Shell new enough for the extension.
    Gnome { version: String },
    /// GNOME Shell older than the extension supports.
    OldGnome { version: String },
    /// Another desktop. `name` is what to call it, if it says.
    Other { name: Option<String> },
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Extension {
    state: ExtensionState,
    /// The version GNOME Shell is running now.
    running: Option<u32>,
    /// The version in the extension's folder, which runs after a log in.
    installed: Option<u32>,
    /// The version Squint carries.
    bundled: Option<u32>,
    /// What GNOME said went wrong, when it couldn't start the extension.
    error: Option<String>,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
enum ExtensionState {
    /// Not installed.
    Missing,
    /// GNOME's switch for all extensions is off.
    ExtensionsOff,
    /// Installed and turned off.
    Off,
    /// Installed and on, but GNOME starts it at the next log in.
    LoginNeeded,
    /// Running, and a newer version starts at the next log in.
    UpdateWaiting,
    /// Running, and Squint carries a newer version.
    Outdated,
    /// GNOME couldn't start it.
    Failed,
    /// Running and up to date.
    On,
}

/// What GNOME Shell says about the extension, when it knows it.
#[derive(Debug, Clone, PartialEq)]
struct Known {
    state: f64,
    enabled: bool,
    error: String,
}

/// What Squint found out, to work out the extension's state.
#[derive(Debug, Default)]
struct Facts {
    installed: Option<u32>,
    bundled: Option<u32>,
    running: Option<u32>,
    known: Option<Known>,
    /// GNOME's switch for all extensions.
    user_extensions: bool,
    /// Whether the extension is on GNOME's list of extensions to start.
    listed: bool,
}

fn extension_state(f: &Facts) -> ExtensionState {
    if f.installed.is_none() && f.running.is_none() && f.known.is_none() {
        return ExtensionState::Missing;
    }
    if !f.user_extensions {
        return ExtensionState::ExtensionsOff;
    }
    if let Some(k) = &f.known {
        if k.state == STATE_ERROR || k.state == STATE_OUT_OF_DATE {
            return ExtensionState::Failed;
        }
        if !k.enabled {
            return ExtensionState::Off;
        }
    }
    let Some(running) = f.running else {
        return match &f.known {
            // GNOME hasn't seen it yet: it starts at the next log in if it's listed.
            None if f.listed => ExtensionState::LoginNeeded,
            None => ExtensionState::Off,
            // On, but its service isn't there.
            Some(_) => ExtensionState::Failed,
        };
    };
    if f.installed.is_some_and(|v| v > running) {
        return ExtensionState::UpdateWaiting;
    }
    if f.bundled.is_some_and(|v| v > running) {
        return ExtensionState::Outdated;
    }
    ExtensionState::On
}

/// The extension's version, from `const VERSION = 6;` in its extension.js.
fn version_in(dir: &Path) -> Option<u32> {
    let js = std::fs::read_to_string(dir.join("extension.js")).ok()?;
    js.lines().find_map(|line| {
        let rest = line.trim().strip_prefix("const VERSION = ")?;
        rest.trim_end_matches(';').trim().parse().ok()
    })
}

/// The copy of the extension Squint carries.
fn bundled_dir(app: &AppHandle) -> Option<PathBuf> {
    let shipped = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("gnome-extension").join(UUID));
    if let Some(dir) = shipped.filter(|d| d.join("metadata.json").is_file()) {
        return Some(dir);
    }
    // A development build runs from the source tree.
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../gnome-extension").join(UUID);
    (cfg!(debug_assertions) && source.join("metadata.json").is_file()).then_some(source)
}

/// Where GNOME looks for this person's extensions.
fn user_dir() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("gnome-shell/extensions").join(UUID))
}

/// The names in a printed GVariant string array, such as `['a', 'b']` or `@as []`.
fn parse_list(printed: &str) -> Vec<String> {
    let body = printed.trim().trim_start_matches("@as").trim();
    let inner = body.trim_start_matches('[').trim_end_matches(']');
    inner
        .split(',')
        .map(|s| s.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn format_list(items: &[String]) -> String {
    let quoted: Vec<String> = items.iter().map(|s| gvariant_string(s)).collect();
    format!("[{}]", quoted.join(", "))
}

fn read_list(key: &str) -> Vec<String> {
    gsettings(&["get", SHELL_SCHEMA, key]).map(|l| parse_list(&l)).unwrap_or_default()
}

/// Puts the extension on GNOME's list to start, or takes it off, so it
/// holds when GNOME Shell doesn't know the extension yet.
fn list_extension(on: bool) -> Result<(), String> {
    let (add, remove) = if on {
        ("enabled-extensions", "disabled-extensions")
    } else {
        ("disabled-extensions", "enabled-extensions")
    };
    let mut adding = read_list(add);
    if !adding.iter().any(|u| u == UUID) {
        adding.push(UUID.into());
        gsettings(&["set", SHELL_SCHEMA, add, &format_list(&adding)])?;
    }
    let removing = read_list(remove);
    if removing.iter().any(|u| u == UUID) {
        let kept: Vec<String> = removing.into_iter().filter(|u| u != UUID).collect();
        gsettings(&["set", SHELL_SCHEMA, remove, &format_list(&kept)])?;
    }
    Ok(())
}

async fn bus() -> Result<Connection, String> {
    Connection::session().await.map_err(|e| e.to_string())
}

async fn call<B, R>(conn: &Connection, dest: &str, path: &str, iface: &str, method: &str, body: &B) -> Result<R, String>
where
    B: serde::Serialize + zbus::zvariant::DynamicType,
    R: serde::de::DeserializeOwned + zbus::zvariant::Type,
{
    let reply = tokio::time::timeout(CALL_TIMEOUT, conn.call_method(Some(dest), path, Some(iface), method, body))
        .await
        .map_err(|_| format!("{dest} didn't answer {method}"))?
        .map_err(|e| e.to_string())?;
    reply.body().deserialize::<R>().map_err(|e| e.to_string())
}

async fn property(conn: &Connection, dest: &str, path: &str, iface: &str, name: &str) -> Result<OwnedVariant, String> {
    call(conn, dest, path, "org.freedesktop.DBus.Properties", "Get", &(iface, name)).await
}

/// The GNOME Shell version, such as "46.0", or None on another desktop.
async fn shell_version(conn: &Connection) -> Option<String> {
    let v = property(conn, EXTENSIONS_NAME, EXTENSIONS_PATH, EXTENSIONS_IFACE, "ShellVersion").await.ok()?;
    String::try_from(v).ok()
}

fn desktop_for(version: Option<String>) -> Desktop {
    match version {
        Some(version) => {
            let major: u32 = version.split('.').next().and_then(|m| m.parse().ok()).unwrap_or(0);
            if major >= OLDEST_SHELL {
                Desktop::Gnome { version }
            } else {
                Desktop::OldGnome { version }
            }
        }
        None => Desktop::Other {
            name: std::env::var("XDG_CURRENT_DESKTOP").ok().and_then(|d| desktop_name(&d)),
        },
    }
}

/// What to call a desktop from `XDG_CURRENT_DESKTOP`, such as `KDE`.
fn desktop_name(current: &str) -> Option<String> {
    let parts: Vec<&str> = current.split(':').filter(|p| !p.is_empty()).collect();
    let named = |p: &str| match p.to_ascii_lowercase().as_str() {
        "kde" => Some("KDE Plasma"),
        "xfce" => Some("Xfce"),
        "x-cinnamon" | "cinnamon" => Some("Cinnamon"),
        "mate" => Some("MATE"),
        "lxqt" => Some("LXQt"),
        "budgie" => Some("Budgie"),
        "cosmic" => Some("COSMIC"),
        "pantheon" => Some("Pantheon"),
        "sway" => Some("Sway"),
        "hyprland" => Some("Hyprland"),
        _ => None,
    };
    parts
        .iter()
        .find_map(|p| named(p))
        .map(String::from)
        .or_else(|| parts.first().map(|p| p.to_string()))
}

async fn known(conn: &Connection) -> Option<Known> {
    let info: HashMap<String, OwnedVariant> =
        call(conn, EXTENSIONS_NAME, EXTENSIONS_PATH, EXTENSIONS_IFACE, "GetExtensionInfo", &(UUID,))
            .await
            .ok()?;
    // An empty answer means GNOME Shell hasn't seen the extension.
    let state = f64::try_from(info.get("state")?.try_clone().ok()?).ok()?;
    let enabled = info
        .get("enabled")
        .and_then(|v| v.try_clone().ok())
        .and_then(|v| bool::try_from(v).ok())
        // Before GNOME 46 only the state says.
        .unwrap_or(state == STATE_ACTIVE);
    let error = info
        .get("error")
        .and_then(|v| v.try_clone().ok())
        .and_then(|v| String::try_from(v).ok())
        .unwrap_or_default();
    Some(Known { state, enabled, error })
}

/// The version of the extension GNOME Shell runs, from its own service.
async fn running(conn: &Connection) -> Option<u32> {
    let v = property(conn, SHELL_NAME, SHELL_PATH, SHELL_IFACE, "Version").await.ok()?;
    u32::try_from(v).ok()
}

fn accessibility() -> bool {
    gsettings(&["get", A11Y_SCHEMA, A11Y_KEY]).is_ok_and(|v| v == "true")
}

async fn read(app: &AppHandle) -> Result<PointingSetup, String> {
    let conn = bus().await?;
    let desktop = desktop_for(shell_version(&conn).await);
    let bundled = bundled_dir(app).and_then(|d| version_in(&d));
    if !matches!(desktop, Desktop::Gnome { .. }) {
        let extension = Extension {
            state: ExtensionState::Missing,
            running: None,
            installed: None,
            bundled,
            error: None,
        };
        return Ok(PointingSetup { desktop, extension, accessibility: false });
    }
    let known = known(&conn).await;
    let facts = Facts {
        installed: user_dir().and_then(|d| version_in(&d)),
        bundled,
        running: running(&conn).await,
        user_extensions: gsettings(&["get", SHELL_SCHEMA, "disable-user-extensions"]).map_or(true, |v| v != "true"),
        listed: read_list("enabled-extensions").iter().any(|u| u == UUID),
        known: known.clone(),
    };
    let state = extension_state(&facts);
    let extension = Extension {
        state,
        running: facts.running,
        installed: facts.installed,
        bundled,
        error: (state == ExtensionState::Failed)
            .then(|| known.map(|k| k.error).filter(|e| !e.is_empty()))
            .flatten(),
    };
    Ok(PointingSetup { desktop, extension, accessibility: accessibility() })
}

/// Copies every file in `from` into `to`, through a fresh folder beside it,
/// so a half-done copy never replaces a working extension.
fn copy_dir(from: &Path, to: &Path) -> Result<(), String> {
    let parent = to.parent().ok_or("No folder for the extension")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let fresh = parent.join(format!(".{UUID}.new"));
    let _ = std::fs::remove_dir_all(&fresh);
    copy_tree(from, &fresh).map_err(|e| format!("Couldn't copy the extension: {e}"))?;
    if to.exists() {
        std::fs::remove_dir_all(to).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&fresh, to).map_err(|e| e.to_string())
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Turns the extension on or off: right away when GNOME Shell knows it,
/// otherwise from the next log in.
async fn switch_extension(on: bool) -> Result<(), String> {
    let conn = bus().await?;
    let method = if on { "EnableExtension" } else { "DisableExtension" };
    let done: bool = call(&conn, EXTENSIONS_NAME, EXTENSIONS_PATH, EXTENSIONS_IFACE, method, &(UUID,))
        .await
        .unwrap_or(false);
    if !done {
        list_extension(on)?;
    }
    tokio::time::sleep(SETTLE).await;
    Ok(())
}

#[tauri::command]
pub async fn pointing_setup(app: AppHandle) -> Result<PointingSetup, String> {
    read(&app).await
}

/// Puts the extension Squint carries in place and turns it on.
#[tauri::command]
pub async fn pointing_install(app: AppHandle) -> Result<PointingSetup, String> {
    let from = bundled_dir(&app).ok_or("Squint's copy of the extension is missing. Reinstall Squint.")?;
    let to = user_dir().ok_or("Couldn't find your data folder")?;
    copy_dir(&from, &to)?;
    switch_extension(true).await?;
    read(&app).await
}

#[tauri::command]
pub async fn pointing_extension(app: AppHandle, on: bool) -> Result<PointingSetup, String> {
    switch_extension(on).await?;
    read(&app).await
}

/// Turns GNOME's switch for all extensions back on.
#[tauri::command]
pub async fn pointing_extensions_on(app: AppHandle) -> Result<PointingSetup, String> {
    gsettings(&["set", SHELL_SCHEMA, "disable-user-extensions", "false"])?;
    tokio::time::sleep(SETTLE).await;
    read(&app).await
}

#[tauri::command]
pub async fn pointing_accessibility(app: AppHandle, on: bool) -> Result<PointingSetup, String> {
    gsettings(&["set", A11Y_SCHEMA, A11Y_KEY, if on { "true" } else { "false" }])?;
    read(&app).await
}

/// Opens GNOME's log out dialog, which asks first.
#[tauri::command]
pub async fn log_out() -> Result<(), String> {
    let conn = bus().await?;
    // Mode 0 lets GNOME ask before logging out.
    call::<_, ()>(&conn, "org.gnome.SessionManager", "/org/gnome/SessionManager", "org.gnome.SessionManager", "Logout", &(0u32,))
        .await
        .map_err(|e| {
            eprintln!("squint: couldn't open GNOME's log out dialog: {e}");
            "Couldn't open GNOME's log out dialog. Log out from the menu at the top right of the screen instead.".to_string()
        })
}

/// After a Squint update, replaces an installed extension with the newer
/// one Squint carries. It runs from the next log in.
pub fn update_installed(app: &AppHandle) {
    let (Some(from), Some(to)) = (bundled_dir(app), user_dir()) else { return };
    let (Some(bundled), Some(installed)) = (version_in(&from), version_in(&to)) else { return };
    if bundled <= installed {
        return;
    }
    match copy_dir(&from, &to) {
        Ok(()) => eprintln!("squint: updated the GNOME Shell extension from version {installed} to {bundled}; it runs after the next log in"),
        Err(e) => eprintln!("squint: couldn't update the GNOME Shell extension: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts {
            installed: Some(6),
            bundled: Some(6),
            running: Some(6),
            known: Some(Known { state: STATE_ACTIVE, enabled: true, error: String::new() }),
            user_extensions: true,
            listed: true,
        }
    }

    #[test]
    fn running_and_current_is_on() {
        assert_eq!(extension_state(&facts()), ExtensionState::On);
    }

    #[test]
    fn nothing_installed_is_missing() {
        let f = Facts { user_extensions: true, ..Facts::default() };
        assert_eq!(extension_state(&f), ExtensionState::Missing);
    }

    #[test]
    fn a_new_install_waits_for_a_log_in() {
        let f = Facts { running: None, known: None, ..facts() };
        assert_eq!(extension_state(&f), ExtensionState::LoginNeeded);
        let unlisted = Facts { listed: false, ..f };
        assert_eq!(extension_state(&unlisted), ExtensionState::Off);
    }

    #[test]
    fn newer_files_than_the_running_one_wait_for_a_log_in() {
        let f = Facts { running: Some(5), ..facts() };
        assert_eq!(extension_state(&f), ExtensionState::UpdateWaiting);
    }

    #[test]
    fn a_newer_copy_in_squint_is_outdated() {
        let f = Facts { running: Some(5), installed: Some(5), ..facts() };
        assert_eq!(extension_state(&f), ExtensionState::Outdated);
    }

    #[test]
    fn the_switch_for_all_extensions_comes_first() {
        let f = Facts { user_extensions: false, running: None, ..facts() };
        assert_eq!(extension_state(&f), ExtensionState::ExtensionsOff);
    }

    #[test]
    fn turned_off_and_failed() {
        let off = Facts {
            running: None,
            known: Some(Known { state: 2.0, enabled: false, error: String::new() }),
            ..facts()
        };
        assert_eq!(extension_state(&off), ExtensionState::Off);
        let failed = Facts {
            running: None,
            known: Some(Known { state: STATE_ERROR, enabled: true, error: "boom".into() }),
            ..facts()
        };
        assert_eq!(extension_state(&failed), ExtensionState::Failed);
    }

    #[test]
    fn reads_and_writes_gsettings_lists() {
        assert_eq!(parse_list("@as []"), Vec::<String>::new());
        assert_eq!(parse_list("['a@b', 'squint@squint.it.com']"), vec!["a@b", UUID]);
        assert_eq!(format_list(&["a@b".into(), UUID.into()]), "['a@b', 'squint@squint.it.com']");
        assert_eq!(format_list(&[]), "[]");
    }

    #[test]
    fn names_desktops() {
        assert_eq!(desktop_name("KDE").as_deref(), Some("KDE Plasma"));
        assert_eq!(desktop_name("X-Cinnamon").as_deref(), Some("Cinnamon"));
        assert_eq!(desktop_name("Budgie:GNOME").as_deref(), Some("Budgie"));
        assert_eq!(desktop_name("Unity7").as_deref(), Some("Unity7"));
        assert_eq!(desktop_name(""), None);
    }

    #[test]
    fn needs_gnome_46() {
        assert_eq!(desktop_for(Some("46.0".into())), Desktop::Gnome { version: "46.0".into() });
        assert_eq!(desktop_for(Some("45.2".into())), Desktop::OldGnome { version: "45.2".into() });
    }

    #[test]
    fn reads_the_version_in_extension_js() {
        let dir = std::env::temp_dir().join(format!("squint-setup-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("extension.js"), "import x from 'y';\nconst VERSION = 7;\n").unwrap();
        assert_eq!(version_in(&dir), Some(7));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
