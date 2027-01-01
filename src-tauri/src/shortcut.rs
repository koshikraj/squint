//! The capture hotkey. GNOME before 48 has no portal for global shortcuts, so
//! Squint adds a GNOME custom keyboard shortcut that runs `squint --capture`.

use std::process::Command;

use serde::Serialize;
use tauri::AppHandle;

const MEDIA_KEYS: &str = "org.gnome.settings-daemon.plugins.media-keys";
const LIST_KEY: &str = "custom-keybindings";
const ENTRY: &str = "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding";
const PATH: &str = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/squint/";

#[derive(Serialize)]
pub struct ShortcutState {
    supported: bool,
    binding: Option<String>,
}

fn is_gnome() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP")
        .map(|d| d.split(':').any(|p| p.eq_ignore_ascii_case("GNOME")))
        .unwrap_or(false)
}

pub(crate) fn gsettings(args: &[&str]) -> Result<String, String> {
    let out = Command::new("gsettings")
        .args(args)
        .output()
        .map_err(|e| format!("Couldn't run gsettings: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Quotes a value as a GVariant string literal.
pub(crate) fn gvariant_string(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// Strips the quotes gsettings prints around a string value.
fn unquote(value: &str) -> String {
    value
        .trim()
        .trim_start_matches('\'')
        .trim_end_matches('\'')
        .to_string()
}

/// Adds `path` to a printed GVariant string array such as `@as []` or `['/a/']`.
fn with_entry(list: &str, path: &str) -> String {
    let body = list.trim().trim_start_matches("@as").trim();
    let inner = body.trim_start_matches('[').trim_end_matches(']').trim();
    if inner.is_empty() {
        format!("[{}]", gvariant_string(path))
    } else {
        format!("[{inner}, {}]", gvariant_string(path))
    }
}

fn entry_schema() -> String {
    format!("{ENTRY}:{PATH}")
}

#[tauri::command]
pub fn shortcut_status() -> ShortcutState {
    if !is_gnome() {
        return ShortcutState {
            supported: false,
            binding: None,
        };
    }
    let listed = gsettings(&["get", MEDIA_KEYS, LIST_KEY])
        .map(|l| l.contains(PATH))
        .unwrap_or(false);
    let binding = listed
        .then(|| gsettings(&["get", &entry_schema(), "binding"]).ok())
        .flatten()
        .map(|b| unquote(&b))
        .filter(|b| !b.is_empty());
    ShortcutState {
        supported: true,
        binding,
    }
}

/// Quotes `s` as one word for a POSIX shell (and for GLib's argv parser).
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The command the shortcut runs. GNOME starts shortcut commands in a scope
/// named after the program file (`app-gnome-squint-…`), and the screenshot
/// portal reads the app id from that scope. When Squint isn't running yet, the
/// shortcut would start it under the wrong app id, so the command starts it
/// through `systemd-run` in a scope named after Squint's real app id.
fn capture_command(app_id: &str, exe: &str) -> String {
    let script = format!(
        "exec systemd-run --user --scope --quiet --collect --unit=app-gnome-{app_id}-$$ -- {} --capture",
        shell_quote(exe)
    );
    format!("sh -c {}", shell_quote(&script))
}

/// Re-saves an existing shortcut so its command points at the current program
/// (it changes between builds, and AppImages can be moved anywhere).
pub fn refresh(app: &AppHandle) {
    if let Some(Err(e)) = shortcut_status()
        .binding
        .map(|binding| install_shortcut(app.clone(), binding))
    {
        eprintln!("squint: couldn't refresh the capture shortcut: {e}");
    }
}

#[tauri::command]
pub fn install_shortcut(app: AppHandle, binding: String) -> Result<(), String> {
    if !is_gnome() {
        return Err("Squint can only add shortcuts on GNOME so far.".into());
    }
    if binding.is_empty()
        || !binding
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '<' || c == '>' || c == '_')
    {
        return Err(format!("`{binding}` isn't a shortcut GNOME understands."));
    }
    // Inside an AppImage, current_exe points into a temporary mount.
    let exe = std::env::var_os("APPIMAGE")
        .map(std::path::PathBuf::from)
        .map(Ok)
        .unwrap_or_else(std::env::current_exe)
        .map_err(|e| e.to_string())?;
    let command = capture_command(&app.config().identifier, &exe.to_string_lossy());

    let schema = entry_schema();
    gsettings(&["set", &schema, "name", &gvariant_string("Squint capture")])?;
    gsettings(&["set", &schema, "command", &gvariant_string(&command)])?;
    gsettings(&["set", &schema, "binding", &gvariant_string(&binding)])?;

    let list = gsettings(&["get", MEDIA_KEYS, LIST_KEY])?;
    if !list.contains(PATH) {
        gsettings(&["set", MEDIA_KEYS, LIST_KEY, &with_entry(&list, PATH)])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_to_an_empty_list() {
        assert_eq!(with_entry("@as []", "/x/"), "['/x/']");
    }

    #[test]
    fn appends_to_an_existing_list() {
        assert_eq!(with_entry("['/a/', '/b/']", "/x/"), "['/a/', '/b/', '/x/']");
    }

    #[test]
    fn starts_squint_in_its_own_scope() {
        assert_eq!(
            capture_command("dev.squint.app", "/opt/squint/squint"),
            r#"sh -c 'exec systemd-run --user --scope --quiet --collect --unit=app-gnome-dev.squint.app-$$ -- '\''/opt/squint/squint'\'' --capture'"#
        );
    }

    #[test]
    fn shell_quoting_survives_a_real_shell() {
        let path = "/opt/it's a \"test\"/$HOME/squint";
        let out = Command::new("sh")
            .args(["-c", &format!("printf %s {}", shell_quote(path))])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), path);
    }

    #[test]
    fn quotes_gvariant_strings() {
        assert_eq!(gvariant_string("it's"), "'it\\'s'");
        assert_eq!(unquote("'<Super><Shift>s'"), "<Super><Shift>s");
    }
}
