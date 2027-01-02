# Squint

Squint at anything on your screen and ask your local agents about it.

Press a hotkey, click a thing on the screen or drag over part of it, and a chat bubble opens right next to it. The chat talks to the coding agent you already use, such as Claude Code or Codex, through the [Agent Client Protocol](https://agentclientprotocol.com). The agent gets the selected image and can read, run and edit things on your machine, asking first when it needs permission.

Squint is early. It runs on Linux with GNOME on Wayland; macOS is planned. See [docs/PLAN.md](docs/PLAN.md) and [docs/DESIGN.md](docs/DESIGN.md), or the website at <https://squint.it.com>.

## Requirements

- Ubuntu 24.04 or another GNOME desktop on Wayland
- Node.js 22+ and Rust (stable)
- At least one agent, installed and signed in: [Claude Code](https://claude.com/claude-code), Codex CLI, Antigravity (`agy`), Grok (`grok`, signed in with `grok login`), or any ACP agent
- GStreamer's PipeWire plugin and `gst-launch-1.0` (`gstreamer1.0-pipewire`, `gstreamer1.0-tools`), already installed on Ubuntu desktops

Install the system libraries Tauri needs:

```bash
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

## Run it

```bash
npm install
```

Start the frontend dev server and leave it running:

```bash
npm run dev
```

In a second terminal, build and start the app:

```bash
npm run dev:app
```

`dev:app` runs the debug build as its own desktop app (`dev.squint.app`). GNOME keys the screenshot permission to that id, so use it instead of `npm run tauri dev` when you want to capture.

## Install

Released versions are on the [Releases page](https://github.com/koshikraj/squint/releases). On Ubuntu, download the `.deb` and install it with `sudo apt install ./Squint_<version>_amd64.deb`.

To build the packages yourself instead:

```bash
npm run tauri build -- --bundles deb,rpm
```

This writes a `.deb` and an `.rpm` to `src-tauri/target/release/bundle/`. On Ubuntu, install the `.deb`:

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/Squint_0.1.0_amd64.deb
```

Then open Squint from the app grid and follow First run below. If you ran `npm run dev:app` before installing, its hidden launcher hides the installed one: delete `~/.local/share/applications/dev.squint.app.desktop`, or run `npm run dev:app` once, which removes it. Once the shortcut is set, it also starts Squint when it isn't running. Agents that start through `npx` still need Node.js.

## First run

Squint's window opens on launch. Until Squint is set up, it opens on Settings, at the step that's left.

1. **Screen capture:** choose Allow screen capture, pick your screen in GNOME's Share screen dialog, and choose Share. GNOME only asks once. After that, each capture grabs a single frame through screen sharing, with no shutter sound or flash; GNOME's screen-sharing icon shows for a moment. If screen sharing isn't available, Squint falls back to GNOME's screenshot service, which plays its shutter sound.
2. **Shortcut:** pick a shortcut (Super + Shift + S by default) and choose Set shortcut. It runs `squint --capture`.
3. **Pointing** (GNOME 46 or later, optional): Home offers it until you set it up or choose Not now. In Settings › Pointing, choose Install to put Squint's GNOME Shell extension in place, then log out and back in once; Log out now opens GNOME's own log out dialog. Turn on GNOME's accessibility setting there too; Chrome and apps built on it need a flag instead (see Point at things below).
4. **Agents:** Claude Code answers by default. To use another agent, open it in the list and choose Make default. Each agent starts an ACP adapter, for example `npx -y @agentclientprotocol/claude-agent-acp`. Open an agent to edit its command and use a different adapter, or add your own.

Then press the shortcut anywhere, drag over something and ask. With pointing set up, you point at things on the live screen instead (see Point at things below).

Settings is also in the chat: open the agent menu at the top of the chat and choose Settings. The tray menu has Open Squint and Settings too.

## Squint's window

Squint has one window. A capture fills the screen with the frozen screenshot and the chat floating beside your selection. The rest of the time it's an ordinary window you can move and resize, with a sidebar:

- **New capture** starts a new chat, like the shortcut.
- **All chats** lists your saved chats; **Today** and **Earlier** list the recent ones. Click one to switch to it.
- **Settings** has tabs for Agents, Shortcut, Screen capture and Appearance.
- The sidebar folds into a strip with its button at the top, and folds by itself when the window is narrow.

The window opens at the size you last gave it. Closing it keeps Squint running in the tray, and closes the open chat, which stays saved.

To move a floating chat into the window, press the expand button in its header. Its agent keeps running, and the chat stays open while you look at other chats or Settings. Esc closes a floating chat and goes back to where you were: the window, if it was open, or nothing.

## Agent options

Each agent in Settings sits on one line that sums up its main settings, such as "Opus 5.5 · High", or says what's stopping it, such as "Not signed in". Open it to change the options it offers, such as its model, effort, fast mode and permission mode. Squint reads the list from the agent itself, by starting it briefly the first time Settings is on screen. Each option starts at the agent's own default, and the ones you change turn pink. The refresh button reads the list again.

- A change applies to the next chat you start or carry on with that agent; Squint sets it right after the session starts.
- If a saved value isn't offered any more, or another choice rules it out (Claude Code has no fast mode on Haiku), the chat says so and the agent's own setting is used.
- "Use Claude Code's defaults" (or the agent you're on) clears your changes for that agent.
- If reading the options fails, say because the agent isn't signed in, Squint tries again when you come back to Settings. An agent that doesn't answer within 2 minutes is stopped.

## Point at things

With Squint's GNOME Shell extension on, the shortcut doesn't freeze the screen. You point at things while your apps keep running:

- A pink "Squint" label follows the pointer, and the thing under it, such as a button, a line of a test failure or a chart, gets an outline and a tag naming the app and the thing.
- Scroll up, or press ↑, to widen the outline to what holds the thing (the test failure, then the terminal, then the window). Scroll down or ↓ to narrow it again.
- Click to snap the outlined thing, or drag over any area to snap that. Esc or a right click stops pointing, as does doing nothing for two minutes.
- While you point, GNOME Shell holds the mouse, so clicks don't reach your apps. Afterwards the mouse is yours again.
- The extension captures the snap itself, so there's no screen-sharing icon or shutter sound.
- The thing's text goes to the agent along with its picture. It shows as a chip next to the snap: open it to see exactly what the agent gets, or choose Send picture only.
- The chat opens as a bubble beside the thing, joined to it by thought dots, and stays on top while you keep working in your apps. It starts as a small message box with the snap; sending grows it into the chat. The thing keeps a pink outline until it moves, changes or goes away.
- Esc closes the bubble while it has the keyboard, and the expand button moves the chat into Squint's window. The camera button points again and adds to the same chat.
- Drag the chat's header to move it anywhere. Once you've asked, a grip in its corner away from the thing resizes it, for long answers; Squint keeps that size for later chats too, and double-clicking the grip fits the chat to its messages again. A chat you moved or resized stays where you put it, and the thought dots point to it there, until you pick something new.
- The outline has handles: a dot on each corner and a pill on each side. Drag one to take in more or less of the screen; clicks anywhere else still go to your apps. When you let go, the snap is taken again and the bubble moves beside the new box.
- A resized pick is an area from then on and stays where you put it. Its text is the text inside the box: apps that say where their text sits on screen (GTK 3, Firefox, Chrome) give the lines inside it, while GTK 4 apps give all of the thing's text. Its new snap replaces one you haven't sent yet; after you've asked, it waits in the tray for your next message.

Squint finds things through each app's accessibility tree (AT-SPI) and asks the extension where each window is, since on Wayland only GNOME Shell knows. The extension answers only Squint.

- GTK and GNOME apps describe themselves. Some other apps only do while GNOME's accessibility setting is on: turn it on in Settings › Pointing, then restart apps that were already open.
- Chrome, Edge and apps built on Chrome, such as VS Code and Slack, ignore that setting. They only describe what's on the page when they start with `--force-renderer-accessibility`. To open Chrome that way from the app grid, put a copy of its launcher with the flag in your own applications folder, then quit Chrome completely and open it again:

  ```bash
  sed 's|^Exec=[^ ]*|& --force-renderer-accessibility|' /usr/share/applications/google-chrome.desktop > ~/.local/share/applications/google-chrome.desktop
  ```

- Over an app that gives nothing, the tag says "Whole window"; drag to pick part of it.
- Without the extension, or on another desktop, the shortcut freezes the screen as before and you drag over anything. Version 1 of the extension, before live pointing, lets you click things on the frozen screen.

Settings › Pointing installs the extension Squint carries into `~/.local/share/gnome-shell/extensions` and turns it on. GNOME Shell on Wayland only starts a new extension when you log in, so the first time, and after an update brings a newer one, log out and back in once. When a Squint update carries a newer extension, Squint puts it in place as it starts, and Pointing says which version runs and which waits for the log out. Pointing also turns the extension off and on, turns GNOME's switch for all extensions back on when it's off, and turns accessibility on and off. It checks again every few seconds, so changes made in GNOME's Extensions app show up.

From a checkout, `npm run extension:install` installs the extension from the source tree instead.

To see what Squint finds at a point on the screen, build the `element_at` example. The extension only answers a program named `squint`, so run a copy with that name:

```bash
cd src-tauri && cargo build --example element_at && cp target/debug/examples/element_at /tmp/squint && /tmp/squint 400 300
```

## Add more snaps

One chat can cover several parts of the screen. While a chat is open, press the camera button in its header, or the shortcut, and drag over something else. The chat stays as it is and gains the new snap.

- Snaps wait above the message box and go with your next message. Remove one with its ×.
- Dragging again on the same screen replaces a snap you haven't sent yet, so you can fix a selection. Or drag one of the selection's handles to make it bigger or smaller; it then carries the text inside it.
- Esc while adding goes back to the chat. A snap added from the window goes back to the window.
- The shortcut adds to the chat on screen. To start a new chat instead, close the chat or use New capture.
- Taking a snap stops **Watch**.

## Watch live

Press **Watch** in the chat to let the agent see what you picked as it is now, not just the snap.

**A thing you pointed at** (with Squint's GNOME Shell extension):

- The chat stays a bubble over your apps. The thing gets a pink "Live" outline and badge, drawn just outside it so they never show in what the agent sees.
- Squint follows the thing: if it moves or scrolls, the watched box moves with it. If it goes away, watching stops and the chat says so.
- The Live outline has handles too. Resizing it changes what the agent sees from then on, and the box stays where you put it.
- Each message you send carries a fresh picture of the thing and, when the app describes it, its text read again.
- The extension captures the box a few times a second, keeping only frames that changed, with no screen sharing, so GNOME's screen-sharing icon doesn't show. The Live badge is the sign that Squint is watching.

**An area of the frozen screen** (without the extension):

- The chat moves into Squint's window, which you can move aside and resize while you keep using the app underneath. Make it narrow and the sidebar folds away.
- Each message you send carries a fresh picture of the area.
- Squint keeps screen sharing on while watching, so GNOME's screen-sharing icon stays visible. Frames are saved only when the area changes, at most 4 a second.

Either way the agent also gets a `look` tool (Squint's own MCP server, `squint --mcp-look`), so it can check again after it changes something. Press **Watching** to stop, or close the chat.

## Saved chats

Squint keeps every chat once you've sent something. They're in the sidebar and under **All chats**. Click one to see it, and send a message or take a snap to carry on.

- The chat's agent picks it up where it left off and remembers what was said: Squint asks it to resume the session (`session/resume`, or `session/load` for agents that only offer that). The chat says when it was picked up. If the agent no longer has the session, it starts afresh, and the chat says that too.
- One chat is open at a time. Carrying on an old chat closes the open one, which stays saved; just looking at an old chat doesn't.
- Switching agents in an old chat starts a new chat with that agent, and the old chat's snaps come along.
- Watch needs a region picked since Squint started, so take a snap first.

- Each chat has its own folder in `~/.local/share/dev.squint.app/chats/`, holding `chat.json` (the messages, the agent and its session id) and a copy of each snap you sent. Nothing leaves your machine; delete a folder to forget that chat.
- The agent runs in the chat's folder, so it can open the snaps there.
- Each chat is one conversation with one agent. Switching agents after you've sent something starts a new chat, and your snaps come along to the new one.

## Preview the UI in a browser

`npm run dev` also serves the UI with a pretend agent and a sample screenshot, which is handy for design work:

- The app window: <http://localhost:1420/>. New capture opens the sample screenshot.
- A capture: <http://localhost:1420/#overlay>
- Settings: <http://localhost:1420/#settings>

Reload the page after changing the address; changing only the part after `#` doesn't reload it.

## Checks

```bash
npm test
```

```bash
npm run typecheck
```

```bash
cd src-tauri && cargo test && cargo clippy
```

To time silent capture on its own (it runs as Squint's app id, so GNOME's permission applies):

```bash
cd src-tauri && cargo build --example grab_frame && systemd-run --user --scope --unit=app-gnome-dev.squint.app-$$ target/debug/examples/grab_frame /tmp/frame.png ~/.config/dev.squint.app/screencast-token /tmp/gst-registry.bin
```

## Releasing

1. Set the new version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, run `npm install` and `cargo check` so the lock files follow, and merge it into main.
2. Tag main with the version and push the tag:

   ```bash
   git tag v0.1.0
   ```

   ```bash
   git push origin v0.1.0
   ```

3. The Release workflow builds the `.deb` and `.rpm` on Ubuntu 22.04, so they also install on older systems, and attaches them to a draft release. Check it on GitHub and publish it.

The workflow stops if the tag doesn't match the version in those three files.

## Website

The landing page is at <https://squint.it.com>. It's plain HTML, CSS and JavaScript in `site/public/`, with no build step. The fonts are bundled, so it makes no requests to Google.

To preview it locally, serve the folder and open <http://localhost:4322/>:

```bash
python3 -m http.server 4322 --directory site/public
```

To deploy it to Cloudflare, install the site's tools once:

```bash
cd site && npm install
```

Deploy from the Cloudflare account that has the `squint.it.com` zone. If `cf` is signed in to another account, sign in to that one once as a named profile with `npx cf auth create squint`, then:

```bash
cd site && npm run deploy -- --profile squint
```

`site/cloudflare.config.ts` names the Worker `squint` and attaches `squint.it.com` and `www.squint.it.com` to it; `cf deploy ./public` (cf 1.1.0, a dev dependency of the site) uploads the files.

- The download buttons ask GitHub for the newest release, so a new release needs no change to the site.
- The post on the pretend screen is OpenAI's Shirudo launch post, shown with X's official embed. Where X's script can't load, a placeholder shows instead.
- The `canonical` and `og:` addresses at the top of `site/public/index.html` point at `https://squint.it.com/`. Change them if the domain changes.

## How it fits together

| Part | Where | What it does |
| --- | --- | --- |
| Capture | `src-tauri/src/capture.rs` | Captures the screen (silently when it can), crops selections, checks the one-time permission |
| Silent capture | `src-tauri/src/screencast.rs` | One frame from a short screen-share session, read with GStreamer |
| Live view | `src-tauri/src/live.rs` | Keeps the screen share open and saves the region whenever it changes |
| `look` tool | `src-tauri/src/mcp.rs` | MCP server agents start to see the live region |
| Agent processes | `src-tauri/src/agent.rs` | Starts agents in their own process group and streams their stdio to the UI |
| Shortcut | `src-tauri/src/shortcut.rs` | Adds the GNOME custom shortcut |
| Window | `src-tauri/src/windows.rs` | Squint's one window: the fullscreen capture or the app, and its size |
| ACP client | `src/agents/acpDriver.ts` | Speaks ACP to the agent: new and picked-up sessions, prompts with images, tool calls, permissions |
| Chat state | `src/agents/useAgentChat.ts` | Turns agent updates into the chat transcript |
| Main page | `src/app/` | Switches between capture and app, keeps the open chat running, sidebar and screens |
| Capture | `src/overlay/` | Frozen screenshot, drag to select, click to snap, bubble placement |
| Finding things | `src-tauri/src/elements.rs` | Finds the thing under a point: window positions from the extension, the thing from the app's accessibility tree |
| Pointing | `src-tauri/src/pointing.rs` | Runs pointing on the live screen with the extension, and snaps what's picked |
| GNOME Shell extension | `gnome-extension/` | Draws the outline and holds the mouse while pointing, captures the picked area, tells Squint where windows are; answers only Squint |
| Chat UI | `src/chat/` | Bubble, messages, tool chips, permission card, composer |
| Saved chats | `src-tauri/src/chats.rs`, `src/chats/`, `src/home/` | Chat folders on disk, the open chat, saving as you go, the chat list |
| Pointing setup | `src-tauri/src/setup.rs`, `src/settings/PointingSection.tsx` | Installs the extension Squint carries, turns it and accessibility on or off, and says when GNOME needs a log out |
| Settings | `src/settings/` | Agents, shortcut, pointing, theme, capture permission |

## License

Squint is released under the [MIT License](LICENSE). The agent logos come from LobeHub Icons under their own MIT license and remain their owners' trademarks; see [src/agents/logos/NOTICE.md](src/agents/logos/NOTICE.md).
