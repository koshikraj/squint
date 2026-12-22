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
- **GNOME asks once before an app can take screenshots,** and only shows that dialog for the focused app. Settings has an Allow screen capture button for it. The permission is stored per app id, which the portal reads from the systemd scope, so Squint must run as `dev.squint.app` (`npm run dev:app` in development, a matching desktop file when packaged).
- **GUI apps miss shell PATH.** At startup Squint reads `PATH` from the login shell so `claude`, `codex` and `npx` resolve.
- **macOS later:** ScreenCaptureKit, NSPanel overlay, Developer ID signing. Same UI and ACP code.

## Milestones

### 1. Basic app (first PR)

- [x] Tauri 2 + React scaffold, design tokens, fonts
- [x] Tray icon with Capture, Settings, Quit
- [x] Single instance; `squint --capture` triggers a capture
- [x] Portal screenshot shown frozen in a fullscreen overlay
- [x] Drag to select, Esc to cancel, crop saved to the cache folder
- [x] Chat bubble placed beside the selection with a tail pointing at it
- [x] Rust process bridge: spawn agent, pipe stdin/stdout, kill
- [x] ACP client: initialize, new session, prompt with the image, stream the reply
- [x] Tool call chips and permission prompts (allow once, always, deny)
- [x] Settings: agent list, default agent, custom command, GNOME shortcut button
- [x] One-time screen capture permission from settings

### 2. Live image work

- [x] Live view: Watch turns the overlay into a chat window and streams the region; each message carries a fresh frame ([#2](https://github.com/koshikraj/squint/issues/2))
- [x] Squint's own MCP server passed to the agent, starting with `look` (the region as it is now)
- [x] Click to snap on the frozen screen: a GNOME Shell extension reports windows, AT-SPI finds the thing, and its text goes with the snap ([#17](https://github.com/koshikraj/squint/issues/17))
- [x] Point at things on the live screen: the extension draws and holds the mouse, Squint finds the thing and snaps it ([#17](https://github.com/koshikraj/squint/issues/17))
- [x] The chat as a bubble beside the picked thing, over your apps ([#17](https://github.com/koshikraj/squint/issues/17))
- [ ] Setup: install the extension from Settings, turn on accessibility for Chrome and Electron apps ([#17](https://github.com/koshikraj/squint/issues/17))
- [x] Resize a picked thing, a watched one, or a selection with handles; the new box is snapped with the text inside it ([#19](https://github.com/koshikraj/squint/issues/19))
- [x] Resize the chat bubble with a grip in its corner, and move it by its header ([#19](https://github.com/koshikraj/squint/issues/19))
- [ ] Record a clip of the region and send key frames ([#3](https://github.com/koshikraj/squint/issues/3))
- [ ] More MCP tools: `annotate`, `highlight_region`, `show_image`
- [ ] Agent annotations render as an editable layer over the selection, with undo
- [ ] Copy or save the edited image

### 3. Polish and release

- [x] Silent capture: one frame from a screen-share session, no shutter sound or flash
- [ ] Start the agent when the overlay opens, so the first answer comes faster
- [ ] Capture history
- [ ] Multi-monitor and fractional scaling
- [ ] AppImage + .deb via `tauri-action`, updater
- [ ] macOS build
