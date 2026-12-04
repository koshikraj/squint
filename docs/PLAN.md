# Squint plan

Squint is a desktop "Google Lens" for your local coding agents. Press a hotkey, drag over anything on screen, and a chat bubble opens next to it, connected to the agent you already use (Claude Code, Codex, and other ACP agents).

## How it works

```
hotkey (GNOME custom shortcut → `squint --capture`)
  → single-instance plugin forwards --capture to the running app
  → Rust takes one full-screen screenshot (xdg-desktop-portal Screenshot)
  → fullscreen overlay window shows the frozen screenshot, dimmed
  → drag to select → Rust crops and saves ~/.cache/squint/captures/<id>/selection.png
  → chat bubble opens beside the selection, inside the overlay
  → TypeScript ACP client ⇄ Rust stdio pipe ⇄ agent process (claude-agent-acp, codex-acp, …)
  → streamed answer, tool calls and permission prompts render in the bubble
```

## Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Shell | Tauri 2 | Small, fast to pop up, Rust for capture and process control |
| UI | React + TypeScript + Vite | Overlay, chat bubble, settings |
| Capture (Linux) | `ashpd` Screenshot portal | Works on Wayland (GNOME, KDE) without extra system libraries |
| Agents | Agent Client Protocol via `@agentclientprotocol/sdk` | One client for every ACP agent |
| Settings | `tauri-plugin-store` | Agents, default agent, hotkey |

## Platform notes

- **GNOME 46 has no GlobalShortcuts portal.** The hotkey is a GNOME custom shortcut that runs `squint --capture`. Settings offers a button that adds it with `gsettings`.
- **Wayland cannot position windows.** The overlay is one fullscreen window, and the chat bubble is drawn inside it, next to the selection.
- **GUI apps miss shell PATH.** At startup Squint reads `PATH` from the login shell so `claude`, `codex` and `npx` resolve.
- **macOS later:** ScreenCaptureKit, NSPanel overlay, Developer ID signing. Same UI and ACP code.

## Milestones

### 1. Basic app (first PR)

- [ ] Tauri 2 + React scaffold, design tokens, fonts
- [ ] Tray icon with Capture, Settings, Quit
- [ ] Single instance; `squint --capture` triggers a capture
- [ ] Portal screenshot shown frozen in a fullscreen overlay
- [ ] Drag to select, Esc to cancel, crop saved to the cache folder
- [ ] Chat bubble placed beside the selection with a tail pointing at it
- [ ] Rust process bridge: spawn agent, pipe stdin/stdout, kill
- [ ] ACP client: initialize, new session, prompt with the image, stream the reply
- [ ] Tool call chips and permission prompts (allow once, always, deny)
- [ ] Settings: agent list, default agent, custom command, GNOME shortcut button

### 2. Live image work

- [ ] Squint's own MCP server passed to the agent: `annotate`, `highlight_region`, `show_image`
- [ ] Agent annotations render as an editable layer over the selection, with undo
- [ ] Copy or save the edited image

### 3. Polish and release

- [ ] Keep a bubble open after the overlay closes (pinned window)
- [ ] Capture history
- [ ] Multi-monitor and fractional scaling
- [ ] AppImage + .deb via `tauri-action`, updater
- [ ] macOS build
