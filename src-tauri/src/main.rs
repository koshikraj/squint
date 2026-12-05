// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `squint --mcp-look <dir>` is the MCP server agents start for the `look`
    // tool. It must not start the app (or hand off to the running one).
    #[cfg(target_os = "linux")]
    {
        let args: Vec<String> = std::env::args().collect();
        if let Some(i) = args.iter().position(|a| a == "--mcp-look") {
            let dir = args.get(i + 1).map(std::path::PathBuf::from).unwrap_or_default();
            squint_lib::serve_look(dir);
            return;
        }
    }
    squint_lib::run()
}
