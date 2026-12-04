//! The capture hotkey. GNOME before 48 has no portal for global shortcuts, so
//! Squint adds a GNOME custom keyboard shortcut that runs `squint --capture`.

use std::process::Command;

use serde::Serialize;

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

fn gsettings(args: &[&str]) -> Result<String, String> {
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
fn gvariant_string(value: &str) -> String {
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

#[tauri::command]
pub fn install_shortcut(binding: String) -> Result<(), String> {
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
    let exe = exe.to_string_lossy();
    let command = if exe.contains(char::is_whitespace) {
        format!("\"{exe}\" --capture")
    } else {
        format!("{exe} --capture")
    };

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
    fn quotes_gvariant_strings() {
        assert_eq!(gvariant_string("it's"), "'it\\'s'");
        assert_eq!(unquote("'<Super><Shift>s'"), "<Super><Shift>s");
    }
}
