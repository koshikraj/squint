//! `squint --mcp-look <live dir>`: a small MCP server (stdio, JSON-RPC) that
//! Squint hands to the agent with each session. Its one tool, `look`, returns
//! the selected region as it looks now, so the agent can check the result of
//! its own changes. It reads the frames live view writes, so it needs no
//! connection to the running app.

use std::{
    io::{BufRead, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

const LOOK_DESCRIPTION: &str = "See the part of the person's screen they selected in Squint, \
as it looks right now. Use it after you change something to check the result. \
It only works while the person has Watch turned on in Squint's chat.";

const OFF: &str = "Live view is off, so there's no current picture. Ask the person to press \
Watch in Squint's chat if you need to see the region as it is now.";

/// Runs the server on stdin and stdout until the agent closes the pipe.
pub fn serve_look(dir: PathBuf) {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(reply) = handle(&dir, &msg) else {
            continue;
        };
        if writeln!(out, "{reply}").and_then(|_| out.flush()).is_err() {
            break;
        }
    }
}

/// Answers one JSON-RPC message; notifications get no reply.
fn handle(dir: &Path, msg: &Value) -> Option<Value> {
    let id = msg.get("id")?.clone();
    let method = msg["method"].as_str().unwrap_or_default();
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "squint", "version": env!("CARGO_PKG_VERSION") },
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": [{
            "name": "look",
            "description": LOOK_DESCRIPTION,
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        }]})),
        "tools/call" if msg["params"]["name"] == "look" => Ok(look(dir)),
        "tools/call" => Err(json!({ "code": -32602, "message": "Unknown tool" })),
        _ => Err(json!({ "code": -32601, "message": format!("Unknown method {method}") })),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    })
}

fn text_result(text: &str, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": is_error })
}

fn look(dir: &Path) -> Value {
    let active = std::fs::read_to_string(dir.join("state.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .is_some_and(|s| s["active"] == true);
    if !active {
        return text_result(OFF, true);
    }
    let latest = dir.join("latest.png");
    let changed = std::fs::metadata(&latest)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .map(|d| d.as_secs());
    let image = image::open(&latest)
        .map_err(|e| e.to_string())
        .and_then(crate::capture::agent_png);
    match image {
        Ok(data) => json!({ "content": [
            { "type": "image", "data": data, "mimeType": "image/png" },
            { "type": "text", "text": match changed {
                Some(s) => format!("This is the selected region now. It last changed {s} s ago."),
                None => "This is the selected region now.".to_string(),
            }},
        ]}),
        Err(e) => text_result(&format!("Couldn't read the live picture: {e}"), true),
    }
}

/// How the agent should start this server (passed in ACP `session/new`).
#[derive(Serialize)]
pub struct LookServer {
    command: String,
    args: Vec<String>,
}

#[tauri::command]
pub fn look_server(app: AppHandle) -> Option<LookServer> {
    // Inside an AppImage, current_exe points into a temporary mount.
    let exe = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok())?;
    let dir = crate::live::live_dir(&app)?;
    Some(LookServer {
        command: exe.to_string_lossy().into_owned(),
        args: vec!["--mcp-look".into(), dir.to_string_lossy().into_owned()],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("squint-mcp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn answers_initialize_and_lists_look() {
        let dir = temp_dir("init");
        let init = handle(&dir, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}})).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-03-26");
        assert!(handle(&dir, &json!({"jsonrpc":"2.0","method":"notifications/initialized"})).is_none());
        let list = handle(&dir, &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
        assert_eq!(list["result"]["tools"][0]["name"], "look");
    }

    #[test]
    fn look_says_when_live_view_is_off() {
        let dir = temp_dir("off");
        let reply = handle(&dir, &json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"look"}})).unwrap();
        assert_eq!(reply["result"]["isError"], true);
    }

    #[test]
    fn look_returns_the_latest_frame() {
        let dir = temp_dir("on");
        std::fs::write(dir.join("state.json"), r#"{"active":true}"#).unwrap();
        image::RgbImage::new(8, 4).save(dir.join("latest.png")).unwrap();
        let reply = handle(&dir, &json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"look"}})).unwrap();
        let content = &reply["result"]["content"];
        assert_eq!(content[0]["type"], "image");
        assert_eq!(content[0]["mimeType"], "image/png");
        assert!(content[1]["text"].as_str().unwrap().starts_with("This is the selected region now."));
    }
}
