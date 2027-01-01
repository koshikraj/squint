# Squint design system

Minimal, fun, bubbly, and easy to read. Squint's UI always sits on top of someone else's screen, so every choice serves one job first: the chat must stay readable over any screenshot.

## Principles

1. **Solid surfaces over busy backgrounds.** No glass or blur. The bubble is opaque paper with a crisp edge, so text reads the same over a terminal or a photo.
2. **One playful thing.** Squint, the eye mascot, is the personality. It squints while the agent thinks and blinks when the answer lands. Everything else stays quiet.
3. **Round means friendly, not uniform.** Radius follows hierarchy: the bubble is the roundest container, pills are fully round, code is only gently rounded.
4. **Show what is connected.** A thought-bubble tail of three shrinking dots runs from the selection to the chat, so it is always clear what the agent is looking at.
5. **Motion answers actions.** Things pop in when you open them and settle when you close them. Nothing moves on its own except the thinking mascot.

## Color

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--ink` | `#241F45` | `#F3F1FF` | Text, icons |
| `--ink-soft` | `#625C82` | `#B3AED0` | Secondary text, placeholders |
| `--paper` | `#FFFFFF` | `#221D3F` | Bubble and window surface |
| `--mist` | `#F2F0FA` | `#2D2752` | Input, code, tool chips |
| `--pop` | `#FF4F9A` | `#FF6BAE` | Selection outline, send button, mascot |
| `--pop-strong` | `#D61F6E` | `#FF8BC0` | Links and pink text on paper |
| `--pop-tint` | `#FFE4F0` | `#4A2347` | Your messages |
| `--mint` | `#3DDC97` | `#3DDC97` | Allow, success |
| `--sun` | `#FFC23D` | `#FFC23D` | Mascot highlight, warnings |
| `--scrim` | `rgb(36 31 69 / 42%)` | same | Dims the screenshot outside the selection |

Contrast (WCAG): ink on paper 15.5:1, ink-soft on paper 6.2:1, ink on pop-tint 13:1, ink on pop 5:1 (send icon), ink on mint 8.8:1. Dark mode pairs are all above 6:1.

## Type

| Role | Family | Size / line height | Weight |
| --- | --- | --- | --- |
| Wordmark, empty states, page and chat titles | Fredoka | 22 / 28 | 600 |
| Body, messages | Lexend | 15 / 23 | 400 |
| Labels, chips, buttons | Lexend | 13 / 18 | 500 |
| Code | JetBrains Mono | 13 / 20 | 400 |

Fredoka is round and bubbly, so it is kept for the few places that carry personality. Lexend was designed for reading ease and does the real work. Fonts are bundled locally, so the app works offline. Messages are capped at about 62 characters per line by the bubble width.

## Shape and depth

| Token | Value | Use |
| --- | --- | --- |
| `--r-bubble` | 26px | Chat bubble, message box |
| `--r-card` | 20px | Chat cards, agent rows, menus, your messages |
| `--r-pill` | 999px | Buttons, chips, fields, agent switcher |
| `--r-soft` | 12px | Code blocks, permission card, snaps and pictures inside cards |
| `--r-tiny` | 6px | Inline code, key caps, badges |
| `--r-select` | 10px | Selection outline |
| `--edge` | 1.5px solid ink at 12% | Bubble edge |
| `--lift` | `0 18px 40px -12px rgb(36 31 69 / 45%)` | Bubble only |

Spacing follows a 4px grid: 4, 8, 12, 16, 20, 24, 32.

In Squint's window, every screen lines up the same way: content reads in a centered column 820px wide (`--column`) with 24px inside it on each side, and a page's title and the open chat's header sit in a 64px band at the top. The chat spans the whole width so its messages scroll at the window's edge.

## Motion

| Moment | Motion |
| --- | --- |
| Bubble opens | Scales from 0.6 to 1 from the corner nearest the selection, springy (`cubic-bezier(.34,1.56,.64,1)`, 260ms) |
| Tail dots | Pop in one after another, 40ms apart |
| Agent thinking | Squint narrows its eye and glances left and right |
| Answer done | Squint blinks once |
| Close | Fades and shrinks to 0.95 in 140ms |

`prefers-reduced-motion` turns all of these into simple fades.

## Overlay layout

```
┌──────────── frozen screenshot, dimmed by --scrim ────────────────────┐
│                     ( Drag to select   Esc to close )  ← hint pill   │
│                                                                      │
│     ╭┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮                                               │
│     ┆   selection     ┆  bright, undimmed, pink dashed outline       │
│     ╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╯ ●                                             │
│                          •                                           │
│                           · ╭──────────────────────────────╮         │
│                             │ (◉) Claude Code ▾          ✕ │         │
│                             │                              │         │
│                             │ agent text, plain on paper   │         │
│                             │          ╭ your message ╮    │         │
│                             │ [ Reading main.rs ]          │         │
│                             │ ╭──────────────────────╮ (➤) │         │
│                             ╰──────────────────────────────╯         │
└──────────────────────────────────────────────────────────────────────┘
```

The bubble is 380px wide and at most 70% of the screen tall. It goes to the right of the selection, or else below, left, or above, whichever fits first, and is kept 16px inside the screen.

## Components

- **Hint pill:** paper pill at top center. Disappears once you start dragging.
- **Selection:** 2px dashed `--pop` outline with a 1px white outer ring, so it shows on dark and light content. Size label (`640 × 320`) in a small pill below it while dragging.
- **Handles:** on a selection, a pinned thing or a watched one: a 14px white dot with a 2px `--pop` ring on each corner and a 26 × 10px pill on each side, which fill with `--pop` while hovered or held. Dragging one shows the size pill. On a watched thing they sit on the Live outline, outside the thing, so frames never include them.
- **Click to snap:** the thing under the pointer gets a 2px solid `--pop` outline with the same white ring, and stays bright while the rest dims. A paper pill above it names the app (in a `--pop` pill) and the thing. Scrolling widens the outline to what holds the thing; the hint pill adds "Scroll to widen".
- **Pointing on the live screen:** drawn by the GNOME Shell extension over every window, nothing dimmed. The thing under the pointer gets a 3px `--pop` outline inside a white ring, easing from thing to thing in 120ms, with the same app-and-thing tag. A small `--pop` "Squint" pill follows the pointer, and a paper hint pill at the top of the screen says "Click a thing or drag over an area · Scroll to widen · Esc to stop".
- **Chat bubble beside a picked thing:** Squint's window becomes just the bubble, with no title bar and see-through around its rounded corners and shadow. The extension places it right of the thing, else below, left or above (the same order as on the frozen screen), keeps it above other windows, and draws the thing's outline and three paper thought dots just above the thing's own window, so other windows still cover them. Before anything is sent it's only the snap tray and the message box. Its header has a grab cursor and moves it. Once something is sent, a 20px grip (two `--ink-soft` arcs hugging the corner, `--pop` and a little bigger on hover) sits in the corner away from the thing: bottom right, or bottom left when the bubble is left of the thing. Dragging it resizes the bubble, which then fills the window; double-clicking it fits the messages again.
- **Watching a picked thing:** the pin gives way to a pink outline with a white ring drawn 7px outside the thing, so frames of it never include it, and a `--pop` "Live" pill with a pulsing white dot above its top-left corner, over every window.
- **Setup steps** (Settings › Pointing): one `--mist` card per step, 20px corners. A 32px paper circle with the step number, a `--mint` circle with a check once it's done, or a `--sun` circle with an up arrow while an update waits. Then the step's name and one line on what it's doing now, a status word with a dot (`--pop` needs you, `--sun` waits, `--mint` on, faded `--ink-soft` off), and one 44px pill button: `--pop` for the first step that needs you, paper otherwise. A step that's stuck gets a 2px `--pop` ring. Above the steps, a callout says what's next: `--sun` tint with Log out now while GNOME waits for a log in, `--mint` tint with the shortcut once pointing is on.
- **Pointing nudge** (Home): a `--pop-tint` card, 26px corners, with a small picture of a window with one thing outlined and the chat beside it, a title, one line, and Set up pointing (`--pop`) and Not now (paper).
- **Snap text chip:** a `--mist` pill beside a snap's thumbnail with a pink "T" and the thing's name. Opening it shows the exact text going to the agent and a Send picture only button.
- **Agent switcher:** pill with the mascot and agent name; opens a short list.
- **Messages:** agent text sits directly on paper (long answers read better without a box). Your messages are `--pop-tint` pills aligned right.
- **Tool chips:** `--mist` pills naming what the agent is doing in plain words, for example "Reading main.rs" or "Running npm test". A spinner dot while running, a check when done.
- **Permission card:** `--mist` card with a short question ("Run npm test?") and three buttons: Allow once (mint), Always allow (quiet), Deny (quiet).
- **Input:** `--mist` pill, grows up to 5 lines. Enter sends, Shift+Enter adds a line. Round `--pop` send button with an ink arrow.

## Voice

Plain, short, sentence case. Name things by what people do: "Capture", "Ask", "Allow once", not "Submit" or "Execute". Errors say what happened and what to do: "Couldn't start Claude Code. Check the command in Settings."
