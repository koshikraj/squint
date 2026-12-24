//! Click to snap: what is under a point on the frozen screen.
//!
//! On Wayland an app only knows where things are inside its own window.
//! Squint's GNOME Shell extension says where each window is, and the app's
//! accessibility tree (AT-SPI) says what is at a spot inside it. Positions
//! come back relative to Squint's own window, which shows the frozen screen.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use serde::Serialize;
use tauri::State;
use tokio::sync::Mutex;
use zbus::{Connection, DynamicType, OwnedObjectPath, OwnedVariant, Type, Variant};

pub(crate) const SHELL_NAME: &str = "dev.squint.app.Shell";
pub(crate) const SHELL_PATH: &str = "/dev/squint/app/Shell";
pub(crate) const SHELL_IFACE: &str = "dev.squint.app.Shell1";

const REGISTRY: &str = "org.a11y.atspi.Registry";
const ROOT_PATH: &str = "/org/a11y/atspi/accessible/root";
const NULL_PATH: &str = "/org/a11y/atspi/null";
const ACCESSIBLE: &str = "org.a11y.atspi.Accessible";
const COMPONENT: &str = "org.a11y.atspi.Component";
const TEXT: &str = "org.a11y.atspi.Text";
/// Positions relative to the app's own window, the only kind Wayland apps know.
const COORD_WINDOW: u32 = 1;
const STATE_ACTIVE: u64 = 1 << 1;
const STATE_SHOWING: u64 = 1 << 25;
/// The embedded-object character: a child's place in its parent's text.
const OBJECT: char = '\u{FFFC}';

/// Deeper than any real app's tree; stops a looping one.
const MAX_DEPTH: usize = 80;
/// Nodes with more children than this ask the app to hit-test first.
const ASK_APP_ABOVE: usize = 48;
/// Children checked one by one, at most.
const SCAN_MAX: usize = 2000;
/// Smaller boxes are skipped: too small to pick.
const MIN_SIZE: i32 = 4;
const MAX_TEXT_NODES: usize = 800;
const MAX_TEXT_CHARS: usize = 8000;
const LOOKUPS_KEPT: u64 = 64;

const START_TIMEOUT: Duration = Duration::from_secs(2);
pub(crate) const LOOKUP_TIMEOUT: Duration = Duration::from_millis(1500);
/// On the live screen windows can move, so their list is read again this often.
const WINDOWS_FRESH: Duration = Duration::from_millis(400);
/// A thing found by a lookup, to check where it is later.
#[derive(Clone)]
pub(crate) struct Follow {
    conn: Connection,
    node: Node,
    base: (i32, i32),
}

impl Follow {
    /// Where the thing is on screen now, or None once it's gone or hidden.
    pub(crate) async fn rect(&self) -> Option<Rect> {
        let (state, ext) = tokio::join!(states(&self.conn, &self.node), extents(&self.conn, &self.node));
        let ext = ext.filter(|e| e.w > 0 && e.h > 0)?;
        (state & STATE_SHOWING != 0).then(|| ext.moved(self.base.0, self.base.1))
    }

    /// The thing's text as it is now.
    pub(crate) async fn text(&self) -> String {
        read_text(&self.conn, &self.node).await
    }
}

/// The whole screen, for lookups in screen coordinates.
const SCREEN: Rect = Rect { x: 0, y: 0, w: 1 << 20, h: 1 << 20 };
const TEXT_TIMEOUT: Duration = Duration::from_secs(4);
/// How long an app gets to say where a point falls in its text.
const OFFSET_TIMEOUT: Duration = Duration::from_millis(600);

/// A rectangle in whole pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h
    }

    pub fn moved(&self, dx: i32, dy: i32) -> Rect {
        Rect { x: self.x + dx, y: self.y + dy, ..*self }
    }

    /// True when all of `o` is inside this rectangle.
    pub fn holds(&self, o: &Rect) -> bool {
        o.x >= self.x && o.y >= self.y && o.x + o.w <= self.x + self.w && o.y + o.h <= self.y + self.h
    }

    pub fn intersect(&self, o: &Rect) -> Option<Rect> {
        let x = self.x.max(o.x);
        let y = self.y.max(o.y);
        let right = (self.x + self.w).min(o.x + o.w);
        let bottom = (self.y + self.h).min(o.y + o.h);
        (right > x && bottom > y).then_some(Rect { x, y, w: right - x, h: bottom - y })
    }

    fn distance(&self, o: &Rect) -> i32 {
        (self.x - o.x).abs() + (self.y - o.y).abs() + (self.w - o.w).abs() + (self.h - o.h).abs()
    }
}

/// A window as the GNOME Shell extension describes it.
#[derive(Clone, Debug, Default)]
struct ShellWindow {
    id: u64,
    pid: u32,
    title: String,
    app: String,
    /// The window as it looks, without shadows.
    frame: Rect,
    /// Everything the app draws, shadows included.
    buffer: Rect,
    /// The app's own surface, inside any title bar the shell draws.
    client: Rect,
    focused: bool,
    showing: bool,
}

/// An object in an app's accessibility tree: its bus name and path.
type Node = (String, OwnedObjectPath);

/// The thing under a point, and what holds it: `levels[0]` is the thing,
/// each next level what holds it, out to the window.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Hit {
    pub id: u64,
    pub app: String,
    pub levels: Vec<Level>,
    /// The app shows nothing inside its window here. Chrome and Electron apps
    /// do this while accessibility is off for them.
    pub bare: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Level {
    /// Relative to Squint's window, in its pixels.
    pub rect: Rect,
    /// What kind of thing it is, such as "push button" or "table cell".
    pub role: String,
    /// Its name or the start of its text; empty when it has neither.
    pub label: String,
}

/// The current capture's lookups.
#[derive(Default)]
pub struct ElementsState(Mutex<Option<Session>>);

/// A window of the app's tree: where its window coordinates start on screen.
#[derive(Clone, Debug)]
struct Frame {
    node: Node,
    extents: Rect,
    base: (i32, i32),
}

pub struct Session {
    capture_id: String,
    bus: Connection,
    a11y: Connection,
    windows: Vec<ShellWindow>,
    /// Squint's own window, which shows the frozen screen.
    overlay: Option<Rect>,
    /// Each app on the accessibility bus and its process.
    apps: Option<Vec<(Node, Option<u32>)>>,
    frames: HashMap<u64, Option<Frame>>,
    /// For each lookup, the node behind each level, to read its text later,
    /// and where the node's window coordinates start on screen.
    lookups: HashMap<u64, (Vec<Node>, (i32, i32))>,
    next_id: u64,
    /// When the window list was read, on the live screen; None when frozen.
    read_at: Option<Instant>,
}

impl Session {
    async fn start(capture_id: String, overlay: Option<Rect>) -> Result<Session, String> {
        let bus = Connection::session().await.map_err(|e| e.to_string())?;
        let windows = list_windows(&bus).await?;
        let address: String = call(&bus, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", &())
            .await
            .map_err(|e| format!("The accessibility bus isn't running: {e}"))?;
        let a11y = zbus::connection::Builder::address(address.as_str())
            .build()
            .await
            .map_err(|e| format!("Couldn't reach the accessibility bus: {e}"))?;
        let mut session = Session {
            capture_id,
            bus,
            a11y,
            windows,
            overlay,
            apps: None,
            frames: HashMap::new(),
            lookups: HashMap::new(),
            next_id: 1,
            read_at: None,
        };
        if session.overlay.is_none() {
            session.overlay = own_window(&session.windows);
        }
        Ok(session)
    }

    /// Lookups on the live screen, in screen coordinates.
    pub(crate) async fn live() -> Result<Session, String> {
        let mut session = tokio::time::timeout(START_TIMEOUT, Session::start("live".into(), Some(SCREEN)))
            .await
            .map_err(|_| "Squint's GNOME Shell extension didn't answer in time".to_string())??;
        session.read_at = Some(Instant::now());
        Ok(session)
    }

    /// What is at `(x, y)` on the live screen.
    pub(crate) async fn lookup(&mut self, x: i32, y: i32) -> Option<Hit> {
        self.refresh_windows().await;
        self.element_at(x, y).await
    }

    /// The text of a level found by `lookup`.
    pub(crate) async fn text_of(&self, id: u64, level: usize) -> Option<String> {
        let node = self.lookups.get(&id)?.0.get(level)?;
        Some(read_text(&self.a11y, node).await)
    }

    /// The text inside `area` of the screen, and the app it's in: the app
    /// under the area's middle, read from the innermost thing that holds the
    /// whole area, keeping only what shows inside it.
    /// `area` is relative to Squint's window, like lookups.
    async fn text_in(&mut self, area: Rect) -> Option<(String, String)> {
        let hit = self.element_at(area.x + area.w / 2, area.y + area.h / 2).await?;
        let overlay = self.overlay?;
        let (nodes, base) = self.lookups.get(&hit.id)?.clone();
        let level = hit.levels.iter().position(|l| l.rect.holds(&area)).unwrap_or(hit.levels.len().saturating_sub(1));
        let node = nodes.get(level)?;
        let inside = area.moved(overlay.x - base.0, overlay.y - base.1);
        let mut budget = Budget { nodes: MAX_TEXT_NODES, chars: MAX_TEXT_CHARS };
        let text = gather_in(&self.a11y, node, &inside, true, &mut budget).await;
        Some((hit.app, tidy(&text)))
    }

    /// A way to follow where a level found by `lookup` is on screen, after
    /// the session is gone.
    pub(crate) fn follow(&self, id: u64, level: usize) -> Option<Follow> {
        let (nodes, base) = self.lookups.get(&id)?;
        Some(Follow { conn: self.a11y.clone(), node: nodes.get(level)?.clone(), base: *base })
    }

    /// Reads the window list again if it's stale, and forgets where moved
    /// windows' contents start.
    async fn refresh_windows(&mut self) {
        let Some(at) = self.read_at else { return };
        if at.elapsed() < WINDOWS_FRESH {
            return;
        }
        let Ok(windows) = list_windows(&self.bus).await else { return };
        let old: HashMap<u64, (Rect, Rect, Rect)> =
            self.windows.iter().map(|w| (w.id, (w.frame, w.buffer, w.client))).collect();
        let same = |w: &ShellWindow| old.get(&w.id) == Some(&(w.frame, w.buffer, w.client));
        let kept: Vec<u64> = windows.iter().filter(|w| same(w)).map(|w| w.id).collect();
        self.frames.retain(|id, _| kept.contains(id));
        self.windows = windows;
        self.read_at = Some(Instant::now());
    }

    /// Squint's window may not have been on screen yet when the session started.
    async fn find_overlay(&mut self) -> Option<Rect> {
        if self.overlay.is_none()
            && let Ok(windows) = list_windows(&self.bus).await
        {
            self.overlay = own_window(&windows);
            self.windows = windows;
        }
        self.overlay
    }

    async fn element_at(&mut self, x: i32, y: i32) -> Option<Hit> {
        let overlay = self.find_overlay().await?;
        let (sx, sy) = (x + overlay.x, y + overlay.y);
        let me = std::process::id();
        let win = self
            .windows
            .iter()
            .find(|w| w.pid != me && w.showing && w.frame.contains(sx, sy))?
            .clone();
        let frame = self.frame_for(&win).await?;
        let path = walk(&self.a11y, &frame, sx - frame.base.0, sy - frame.base.1).await;
        let visible = win.frame.intersect(&overlay)?.moved(-overlay.x, -overlay.y);
        let shift = (frame.base.0 - overlay.x, frame.base.1 - overlay.y);
        let groups = group_levels(&path, shift, &visible);
        let described = join_all(groups.iter().map(|g| describe(&self.a11y, &g.nodes))).await;

        let id = self.next_id;
        self.next_id += 1;
        self.lookups.retain(|k, _| *k + LOOKUPS_KEPT > id);
        self.lookups.insert(
            id,
            (groups.iter().map(|g| g.nodes.last().cloned().expect("groups aren't empty")).collect(), frame.base),
        );
        let mut levels: Vec<Level> = groups
            .iter()
            .zip(described)
            .map(|(g, (role, label))| Level { rect: g.rect, role, label })
            .collect();
        // The outermost level is the window: its title says what it is.
        if let Some(last) = levels.last_mut()
            && last.rect == visible
            && !win.title.is_empty()
        {
            last.role = "window".into();
            last.label = win.title.clone();
        }
        Some(Hit { id, app: win.app.clone(), levels, bare: path.len() == 1 })
    }

    async fn frame_for(&mut self, win: &ShellWindow) -> Option<Frame> {
        if let Some(frame) = self.frames.get(&win.id) {
            return frame.clone();
        }
        if self.apps.is_none() {
            self.apps = Some(load_apps(&self.a11y).await);
        }
        let frame = find_frame(&self.a11y, self.apps.as_deref().unwrap_or_default(), win).await;
        self.frames.insert(win.id, frame.clone());
        frame
    }
}

/// Squint's own window: the biggest one on screen, which is the capture.
fn own_window(windows: &[ShellWindow]) -> Option<Rect> {
    let me = std::process::id();
    windows
        .iter()
        .filter(|w| w.pid == me && w.showing)
        .map(|w| w.client)
        .max_by_key(|r| r.w as i64 * r.h as i64)
}

async fn call<B, R>(conn: &Connection, dest: &str, path: &str, iface: &str, method: &str, body: &B) -> zbus::Result<R>
where
    B: serde::Serialize + DynamicType,
    R: serde::de::DeserializeOwned + Type,
{
    let reply = conn.call_method(Some(dest), path, Some(iface), method, body).await?;
    reply.body().deserialize::<R>()
}

async fn list_windows(bus: &Connection) -> Result<Vec<ShellWindow>, String> {
    let raw: Vec<HashMap<String, OwnedVariant>> = call(bus, SHELL_NAME, SHELL_PATH, SHELL_IFACE, "ListWindows", &())
        .await
        .map_err(|e| {
            let text = e.to_string();
            if text.contains("ServiceUnknown") || text.contains("NameHasNoOwner") {
                "Squint's GNOME Shell extension isn't on".to_string()
            } else {
                format!("Squint's GNOME Shell extension didn't answer: {text}")
            }
        })?;
    Ok(raw.iter().filter_map(parse_window).collect())
}

fn parse_window(m: &HashMap<String, OwnedVariant>) -> Option<ShellWindow> {
    let get = |k: &str| m.get(k).map(|v| &**v);
    let text = |k: &str| match get(k) {
        Some(Variant::Str(s)) => s.as_str().to_string(),
        _ => String::new(),
    };
    let flag = |k: &str| matches!(get(k), Some(Variant::Bool(true)));
    let rect = |k: &str| match get(k) {
        Some(Variant::Structure(s)) => {
            let n = |i: usize| match s.fields().get(i)? {
                Variant::I32(n) => Some(*n),
                _ => None,
            };
            Some(Rect { x: n(0)?, y: n(1)?, w: n(2)?, h: n(3)? })
        }
        _ => None,
    };
    let frame = rect("frame")?;
    let app = text("app-name");
    Some(ShellWindow {
        id: match get("id")? {
            Variant::U64(n) => *n,
            _ => return None,
        },
        pid: match get("pid") {
            Some(Variant::I32(n)) if *n > 0 => *n as u32,
            _ => 0,
        },
        title: text("title"),
        app: if app.is_empty() { text("wm-class") } else { app },
        frame,
        buffer: rect("buffer").unwrap_or(frame),
        client: rect("client").unwrap_or(frame),
        focused: flag("focused"),
        showing: flag("showing"),
    })
}

fn root() -> Node {
    (REGISTRY.to_string(), OwnedObjectPath::try_from(ROOT_PATH).expect("valid path"))
}

async fn children(conn: &Connection, node: &Node) -> Vec<Node> {
    call::<_, Vec<Node>>(conn, &node.0, node.1.as_str(), ACCESSIBLE, "GetChildren", &())
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|n| n.1.as_str() != NULL_PATH)
        .collect()
}

async fn extents(conn: &Connection, node: &Node) -> Option<Rect> {
    let (x, y, w, h): (i32, i32, i32, i32) =
        call(conn, &node.0, node.1.as_str(), COMPONENT, "GetExtents", &COORD_WINDOW).await.ok()?;
    Some(Rect { x, y, w, h })
}

async fn states(conn: &Connection, node: &Node) -> u64 {
    let words: Vec<u32> = call(conn, &node.0, node.1.as_str(), ACCESSIBLE, "GetState", &())
        .await
        .unwrap_or_default();
    words.first().copied().unwrap_or(0) as u64 | (words.get(1).copied().unwrap_or(0) as u64) << 32
}

async fn name(conn: &Connection, node: &Node) -> String {
    let value: zbus::Result<OwnedVariant> = call(
        conn,
        &node.0,
        node.1.as_str(),
        "org.freedesktop.DBus.Properties",
        "Get",
        &(ACCESSIBLE, "Name"),
    )
    .await;
    value.ok().and_then(|v| String::try_from(v).ok()).unwrap_or_default()
}

/// The node's kind by AT-SPI's own names: toolkits' `GetRoleName` differ
/// (GTK 4 says "generic" where others say "panel").
async fn role(conn: &Connection, node: &Node) -> String {
    let n: u32 = call(conn, &node.0, node.1.as_str(), ACCESSIBLE, "GetRole", &())
        .await
        .unwrap_or(0);
    ROLES.get(n as usize).unwrap_or(&"unknown").to_string()
}

/// AT-SPI's roles, by number.
const ROLES: [&str; 130] = [
    "invalid", "accelerator label", "alert", "animation", "arrow", "calendar", "canvas", "check box",
    "check menu item", "color chooser", "column header", "combo box", "date editor", "desktop icon",
    "desktop frame", "dial", "dialog", "directory pane", "drawing area", "file chooser", "filler",
    "focus traversable", "font chooser", "frame", "glass pane", "html container", "icon", "image",
    "internal frame", "label", "layered pane", "list", "list item", "menu", "menu bar", "menu item",
    "option pane", "page tab", "page tab list", "panel", "password text", "popup menu", "progress bar",
    "push button", "radio button", "radio menu item", "root pane", "row header", "scroll bar",
    "scroll pane", "separator", "slider", "spin button", "split pane", "status bar", "table",
    "table cell", "table column header", "table row header", "tearoff menu item", "terminal", "text",
    "toggle button", "tool bar", "tool tip", "tree", "tree table", "unknown", "viewport", "window",
    "extended", "header", "footer", "paragraph", "ruler", "application", "autocomplete", "editbar",
    "embedded", "entry", "chart", "caption", "document frame", "heading", "page", "section",
    "redundant object", "form", "link", "input method window", "table row", "tree item",
    "document spreadsheet", "document presentation", "document text", "document web",
    "document email", "comment", "list box", "grouping", "image map", "notification", "info bar",
    "level bar", "title bar", "block quote", "audio", "video", "definition", "article", "landmark",
    "log", "marquee", "math", "rating", "timer", "static", "math fraction", "math root", "subscript",
    "superscript", "description list", "description term", "description value", "footnote",
    "content deletion", "content insertion", "mark", "suggestion", "push button menu",
];

/// The node's text, if it has any, up to `limit` characters.
async fn text(conn: &Connection, node: &Node, limit: usize) -> Option<String> {
    let end = i32::try_from(limit).unwrap_or(i32::MAX);
    call(conn, &node.0, node.1.as_str(), TEXT, "GetText", &(0i32, end)).await.ok()
}

async fn load_apps(conn: &Connection) -> Vec<(Node, Option<u32>)> {
    let apps = children(conn, &root()).await;
    let pids = join_all(apps.iter().map(|a| async move {
        call::<_, u32>(
            conn,
            "org.freedesktop.DBus",
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "GetConnectionUnixProcessID",
            &a.0.as_str(),
        )
        .await
        .ok()
    }))
    .await;
    apps.into_iter().zip(pids).collect()
}

/// Finds the window's top-level node in its app's tree.
async fn find_frame(conn: &Connection, apps: &[(Node, Option<u32>)], win: &ShellWindow) -> Option<Frame> {
    let own: Vec<&Node> = apps.iter().filter(|(_, pid)| *pid == Some(win.pid)).map(|(n, _)| n).collect();
    let by_pid = !own.is_empty();
    // Sandboxed apps reach the bus through a proxy, so their process differs.
    let owners: Vec<&Node> = if by_pid { own } else { apps.iter().map(|(n, _)| n).collect() };
    let tops: Vec<Node> = join_all(owners.iter().map(|a| children(conn, a))).await.into_iter().flatten().collect();
    let infos = join_all(tops.iter().map(|t| async move {
        let (title, state, ext) = tokio::join!(name(conn, t), states(conn, t), extents(conn, t));
        (title, state, ext)
    }))
    .await;
    let (score, node, ext) = tops
        .into_iter()
        .zip(infos)
        .filter_map(|(node, (title, state, ext))| {
            let ext = ext?;
            let score = frame_score(&title, state & STATE_SHOWING != 0, state & STATE_ACTIVE != 0, ext, win);
            Some((score, node, ext))
        })
        .min_by_key(|(score, _, _)| *score)?;
    // Without the app to go by, only a matching title will do.
    if !by_pid && score >= 1000 {
        return None;
    }
    Some(Frame { node, extents: ext, base: window_origin(ext, win) })
}

/// Lower is a better match for the window.
fn frame_score(title: &str, showing: bool, active: bool, ext: Rect, win: &ShellWindow) -> i32 {
    let mut score = 0;
    if title != win.title {
        score += 1000;
    }
    if !showing {
        score += 400;
    }
    if active != win.focused {
        score += 50;
    }
    let size = [win.frame, win.client, win.buffer]
        .iter()
        .map(|r| (r.w - ext.w).abs() + (r.h - ext.h).abs())
        .min()
        .unwrap_or(0);
    score + size.min(300)
}

/// Where the app's window coordinates start on screen. Toolkits differ: GTK 3
/// counts from the corner of its shadow, GTK 4 from the window itself, and
/// apps under a shell-drawn title bar from below it. The app's top-level node
/// lands on the window under the right one.
fn window_origin(ext: Rect, win: &ShellWindow) -> (i32, i32) {
    let bases = [win.frame, win.client, win.buffer];
    bases
        .iter()
        .map(|b| {
            let placed = ext.moved(b.x, b.y);
            let miss = bases.iter().map(|t| placed.distance(t)).min().unwrap_or(0);
            (miss, (b.x, b.y))
        })
        .min_by_key(|(miss, _)| *miss)
        .map(|(_, origin)| origin)
        .unwrap_or((win.frame.x, win.frame.y))
}

/// The path from the window's node down to the deepest thing at `(x, y)`, in
/// window coordinates, with each node's box.
async fn walk(conn: &Connection, frame: &Frame, x: i32, y: i32) -> Vec<(Node, Rect)> {
    let mut path = vec![(frame.node.clone(), frame.extents)];
    let mut node = frame.node.clone();
    for _ in 0..MAX_DEPTH {
        let Some((child, rect)) = child_at(conn, &node, x, y).await else { break };
        path.push((child.clone(), rect));
        node = child;
    }
    path
}

/// The child of `node` at `(x, y)`. Apps' own hit tests are fast but some are
/// wrong (GTK 4 can answer with a hidden menu item), so an answer only counts
/// when it is a showing child that covers the point; otherwise the children
/// are checked, and the last one that covers it, the topmost, wins.
async fn child_at(conn: &Connection, node: &Node, x: i32, y: i32) -> Option<(Node, Rect)> {
    let kids = children(conn, node).await;
    if kids.is_empty() {
        return None;
    }
    if kids.len() > ASK_APP_ABOVE {
        let hit: zbus::Result<Node> =
            call(conn, &node.0, node.1.as_str(), COMPONENT, "GetAccessibleAtPoint", &(x, y, COORD_WINDOW)).await;
        if let Ok(hit) = hit
            && kids.contains(&hit)
            && let Some(rect) = covering(conn, &hit, x, y).await
        {
            return Some((hit, rect));
        }
    }
    let scan = &kids[..kids.len().min(SCAN_MAX)];
    let found = join_all(scan.iter().map(|k| covering(conn, k, x, y))).await;
    found.into_iter().zip(scan).rev().find_map(|(rect, k)| rect.map(|r| (k.clone(), r)))
}

/// The node's box, if it is showing and covers `(x, y)`.
async fn covering(conn: &Connection, node: &Node, x: i32, y: i32) -> Option<Rect> {
    let (state, ext) = tokio::join!(states(conn, node), extents(conn, node));
    let ext = ext?;
    (state & STATE_SHOWING != 0 && ext.w > 0 && ext.h > 0 && ext.contains(x, y)).then_some(ext)
}

/// One level to pick: nodes that share a box, innermost first.
#[derive(Debug, PartialEq)]
struct Group<N> {
    rect: Rect,
    nodes: Vec<N>,
}

/// Turns the path (window first) into levels (innermost first): boxes in
/// Squint's window, cut to what shows, tiny ones dropped, and nodes with the
/// same box merged into one level.
fn group_levels<N: Clone>(path: &[(N, Rect)], shift: (i32, i32), visible: &Rect) -> Vec<Group<N>> {
    let mut groups: Vec<Group<N>> = Vec::new();
    for (node, ext) in path.iter().rev() {
        let Some(rect) = ext.moved(shift.0, shift.1).intersect(visible) else { continue };
        if rect.w < MIN_SIZE || rect.h < MIN_SIZE {
            continue;
        }
        match groups.last_mut() {
            Some(g) if g.rect == rect => g.nodes.push(node.clone()),
            _ => groups.push(Group { rect, nodes: vec![node.clone()] }),
        }
    }
    groups
}

/// A level's kind and label: the innermost name in it, else the start of its
/// text, else nothing.
async fn describe(conn: &Connection, nodes: &[Node]) -> (String, String) {
    let names = join_all(nodes.iter().map(|n| name(conn, n))).await;
    let named = names.iter().position(|n| !n.trim().is_empty());
    let source = &nodes[named.unwrap_or(0)];
    let kind = role(conn, source).await;
    let label = match named {
        Some(i) => names[i].trim().to_string(),
        None => text(conn, &nodes[0], 200).await.map(|t| preview(&t)).unwrap_or_default(),
    };
    (kind, label)
}

/// The first line of `text`, shortened for a tag.
fn preview(text: &str) -> String {
    let line = text
        .split('\n')
        .map(|l| l.replace(OBJECT, "").trim().to_string())
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    shorten(&line, 80)
}

fn shorten(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let cut: String = s.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

struct Budget {
    nodes: usize,
    chars: usize,
}

/// All the text in a node, in reading order. A node whose text holds its
/// children (as web pages do) gets each child's text in its place.
fn gather<'a>(
    conn: &'a Connection,
    node: &'a Node,
    top: bool,
    budget: &'a mut Budget,
) -> Pin<Box<dyn Future<Output = String> + Send + 'a>> {
    Box::pin(async move {
        if budget.nodes == 0 || budget.chars == 0 {
            return String::new();
        }
        budget.nodes -= 1;
        if !top && states(conn, node).await & STATE_SHOWING == 0 {
            return String::new();
        }
        let own = text(conn, node, MAX_TEXT_CHARS).await.filter(|t| !t.trim().is_empty());
        match own {
            Some(t) if t.contains(OBJECT) => {
                let kids = children(conn, node).await;
                let mut kids = kids.iter();
                let mut out = String::new();
                for (i, part) in t.split(OBJECT).enumerate() {
                    if i > 0
                        && let Some(kid) = kids.next()
                    {
                        out.push_str(&gather(conn, kid, false, budget).await);
                    }
                    budget.chars = budget.chars.saturating_sub(part.chars().count());
                    out.push_str(part);
                }
                out
            }
            Some(t) => {
                budget.chars = budget.chars.saturating_sub(t.chars().count());
                t
            }
            None => {
                let mut parts = Vec::new();
                for kid in &children(conn, node).await {
                    let part = gather(conn, kid, false, budget).await;
                    if !part.trim().is_empty() && parts.last() != Some(&part) {
                        parts.push(part);
                    }
                    if budget.nodes == 0 || budget.chars == 0 {
                        break;
                    }
                }
                if parts.is_empty() {
                    let n = name(conn, node).await;
                    budget.chars = budget.chars.saturating_sub(n.chars().count());
                    n
                } else {
                    parts.join("\n")
                }
            }
        }
    })
}

/// Like `gather`, but only what shows inside `area` (window coordinates):
/// nodes outside it are skipped, and a text that runs past it keeps the
/// lines inside it.
fn gather_in<'a>(
    conn: &'a Connection,
    node: &'a Node,
    area: &'a Rect,
    top: bool,
    budget: &'a mut Budget,
) -> Pin<Box<dyn Future<Output = String> + Send + 'a>> {
    Box::pin(async move {
        if budget.nodes == 0 || budget.chars == 0 {
            return String::new();
        }
        budget.nodes -= 1;
        let (state, ext) = tokio::join!(states(conn, node), extents(conn, node));
        if !top && state & STATE_SHOWING == 0 {
            return String::new();
        }
        let Some(seen) = ext.and_then(|e| e.intersect(area)) else { return String::new() };
        let ext = ext.unwrap_or(seen);
        let own = text(conn, node, MAX_TEXT_CHARS).await.filter(|t| !t.trim().is_empty());
        match own {
            // A web page's paragraph: its children sit in its text. Those
            // inside the area go in their places, with the text around them.
            Some(t) if t.contains(OBJECT) => {
                let kids = children(conn, node).await;
                let mut kids = kids.iter();
                let mut out = String::new();
                for (i, part) in t.split(OBJECT).enumerate() {
                    if i > 0
                        && let Some(kid) = kids.next()
                    {
                        out.push_str(&gather_in(conn, kid, area, false, budget).await);
                    }
                    budget.chars = budget.chars.saturating_sub(part.chars().count());
                    out.push_str(part);
                }
                out
            }
            Some(t) => {
                let t = if seen == ext { t } else { lines_inside(conn, node, &seen, &t).await };
                budget.chars = budget.chars.saturating_sub(t.chars().count());
                t
            }
            None => {
                let mut parts = Vec::new();
                for kid in &children(conn, node).await {
                    let part = gather_in(conn, kid, area, false, budget).await;
                    if !part.trim().is_empty() && parts.last() != Some(&part) {
                        parts.push(part);
                    }
                    if budget.nodes == 0 || budget.chars == 0 {
                        break;
                    }
                }
                if parts.is_empty() {
                    let n = name(conn, node).await;
                    budget.chars = budget.chars.saturating_sub(n.chars().count());
                    n
                } else {
                    parts.join("\n")
                }
            }
        }
    })
}

/// The lines of a node's text that show inside `seen`: from the line at its
/// top-left corner to the line at its bottom-right. Apps that can't say where
/// a point falls in their text keep all of it. (GTK 4's text views never
/// answer, so the wait is short.)
async fn lines_inside(conn: &Connection, node: &Node, seen: &Rect, text: &str) -> String {
    let at = |x: i32, y: i32| async move {
        let point = (x, y, COORD_WINDOW);
        let ask = call::<_, i32>(conn, &node.0, node.1.as_str(), TEXT, "GetOffsetAtPoint", &point);
        tokio::time::timeout(OFFSET_TIMEOUT, ask)
            .await
            .ok()?
            .ok()
            .and_then(|o| usize::try_from(o).ok())
    };
    let (start, end) = tokio::join!(at(seen.x, seen.y), at(seen.x + seen.w - 1, seen.y + seen.h - 1));
    whole_lines(text, start, end)
}

/// The whole lines of `text` from the one holding character `start` to the
/// one holding character `end`. Without a start it begins at the top, and
/// without an end it runs to the bottom.
fn whole_lines(text: &str, start: Option<usize>, end: Option<usize>) -> String {
    let chars: Vec<char> = text.chars().collect();
    let last = chars.len();
    let start = start.unwrap_or(0).min(last);
    let end = end.map(|e| e.min(last)).unwrap_or(last).max(start);
    let from = chars[..start].iter().rposition(|c| *c == '\n').map(|i| i + 1).unwrap_or(0);
    let to = chars[end..].iter().position(|c| *c == '\n').map(|i| end + i).unwrap_or(last);
    chars[from..to].iter().collect()
}

/// Trims blank runs and caps the length of text sent to the agent.
fn tidy(text: &str) -> String {
    let mut out = String::new();
    let mut blank = 0;
    for line in text.replace(OBJECT, "").lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            blank += 1;
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank > 0 { "\n\n" } else { "\n" });
        }
        blank = 0;
        out.push_str(line);
    }
    shorten(&out, MAX_TEXT_CHARS)
}

/// What is at `(x, y)` in Squint's window, during the capture `capture_id`.
/// An error means lookups can't work for this capture (no extension, say).
#[tauri::command]
pub async fn element_at(
    state: State<'_, ElementsState>,
    capture_id: String,
    x: f64,
    y: f64,
) -> Result<Option<Hit>, String> {
    let mut guard = state.0.lock().await;
    if guard.as_ref().is_none_or(|s| s.capture_id != capture_id) {
        *guard = None;
        let started = tokio::time::timeout(START_TIMEOUT, Session::start(capture_id, None))
            .await
            .map_err(|_| "Squint's GNOME Shell extension didn't answer in time".to_string())
            .and_then(|r| r);
        match started {
            Ok(session) => *guard = Some(session),
            Err(e) => {
                eprintln!("squint: click to snap is off for this capture: {e}");
                return Err(e);
            }
        }
    }
    let Some(session) = guard.as_mut() else { return Ok(None) };
    let found = tokio::time::timeout(LOOKUP_TIMEOUT, session.element_at(x.round() as i32, y.round() as i32)).await;
    // A slow app finds nothing this time; the next move tries again.
    Ok(found.ok().flatten())
}

/// The text of a level found by `element_at`, to send to the agent.
#[tauri::command]
pub async fn element_text(state: State<'_, ElementsState>, id: u64, level: usize) -> Result<String, String> {
    let (conn, node) = {
        let guard = state.0.lock().await;
        let session = guard.as_ref().ok_or("No capture is open")?;
        let node = session.lookups.get(&id).and_then(|l| l.0.get(level)).ok_or("That thing is gone")?;
        (session.a11y.clone(), node.clone())
    };
    Ok(read_text(&conn, &node).await)
}

#[derive(Serialize)]
pub struct AreaText {
    app: String,
    text: String,
}

/// The text inside an area of the capture (relative to Squint's window), after
/// the person resized a selection; None when none can be read there.
#[tauri::command]
pub async fn element_text_in(
    state: State<'_, ElementsState>,
    capture_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<Option<AreaText>, String> {
    let mut guard = state.0.lock().await;
    let Some(session) = guard.as_mut().filter(|s| s.capture_id == capture_id) else { return Ok(None) };
    let area = Rect { x: x.round() as i32, y: y.round() as i32, w: width.round() as i32, h: height.round() as i32 };
    let found = tokio::time::timeout(TEXT_TIMEOUT, session.text_in(area)).await.ok().flatten();
    Ok(found.filter(|(_, t)| !t.trim().is_empty()).map(|(app, text)| AreaText { app, text }))
}

async fn read_text(conn: &Connection, node: &Node) -> String {
    let mut budget = Budget { nodes: MAX_TEXT_NODES, chars: MAX_TEXT_CHARS };
    let text = tokio::time::timeout(TEXT_TIMEOUT, gather(conn, node, true, &mut budget)).await;
    tidy(&text.unwrap_or_default())
}

/// The text inside `area` of the screen, and the app it's in. None when
/// nothing can be read there.
pub(crate) async fn text_in_area(area: Rect) -> Option<(String, String)> {
    let mut session = Session::live().await.ok()?;
    tokio::time::timeout(TEXT_TIMEOUT, session.text_in(area)).await.ok().flatten()
}

/// For trying lookups outside Squint's window: what is at `(x, y)` on the
/// screen, with the text of the thing itself.
pub async fn probe(x: i32, y: i32) -> Result<Option<(Hit, String)>, String> {
    let mut session = Session::start("probe".into(), Some(SCREEN)).await?;
    let Some(hit) = session.element_at(x, y).await else { return Ok(None) };
    let node = session.lookups[&hit.id].0[0].clone();
    let text = read_text(&session.a11y, &node).await;
    Ok(Some((hit, text)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(frame: Rect, buffer: Rect, client: Rect) -> ShellWindow {
        ShellWindow { title: "Notes".into(), frame, buffer, client, showing: true, ..Default::default() }
    }

    const fn r(x: i32, y: i32, w: i32, h: i32) -> Rect {
        Rect { x, y, w, h }
    }

    #[test]
    fn gtk4_counts_from_the_window_itself() {
        // Text Editor in a headless GNOME Shell: a 61 by 55 pixel shadow.
        let w = win(r(66, 32, 700, 520), r(5, -23, 822, 642), r(5, -23, 822, 642));
        assert_eq!(window_origin(r(0, 0, 700, 520), &w), (66, 32));
    }

    #[test]
    fn gtk3_counts_from_the_shadow() {
        let w = win(r(100, 100, 600, 400), r(74, 77, 652, 452), r(74, 77, 652, 452));
        assert_eq!(window_origin(r(0, 0, 652, 452), &w), (74, 77));
        assert_eq!(window_origin(r(26, 23, 600, 400), &w), (74, 77));
    }

    #[test]
    fn shell_title_bars_push_the_app_down() {
        // An X11 app under a 37 pixel title bar the shell draws.
        let w = win(r(200, 100, 800, 637), r(190, 90, 820, 657), r(200, 137, 800, 600));
        assert_eq!(window_origin(r(0, 0, 800, 600), &w), (200, 137));
    }

    #[test]
    fn the_titled_showing_frame_wins() {
        let w = ShellWindow { focused: true, ..win(r(0, 0, 800, 600), r(0, 0, 800, 600), r(0, 0, 800, 600)) };
        let right = frame_score("Notes", true, true, r(0, 0, 800, 600), &w);
        let popup = frame_score("", true, false, r(0, 0, 48, 48), &w);
        let hidden = frame_score("Notes", false, false, r(0, 0, 800, 600), &w);
        assert!(right < hidden && hidden < popup);
    }

    #[test]
    fn levels_merge_equal_boxes_and_drop_tiny_ones() {
        let path = vec![
            ("frame", r(0, 0, 800, 600)),
            ("panel", r(0, 0, 800, 600)),
            ("list", r(0, 40, 800, 560)),
            ("row", r(0, 80, 800, 30)),
            ("label", r(10, 85, 200, 20)),
            ("dot", r(12, 90, 2, 2)),
        ];
        let visible = r(100, 50, 800, 600);
        let groups = group_levels(&path, (100, 50), &visible);
        let rects: Vec<Rect> = groups.iter().map(|g| g.rect).collect();
        assert_eq!(rects, vec![r(110, 135, 200, 20), r(100, 130, 800, 30), r(100, 90, 800, 560), visible]);
        assert_eq!(groups[3].nodes, vec!["panel", "frame"]);
    }

    #[test]
    fn levels_are_cut_to_what_shows() {
        // A list scrolled past the bottom of its window.
        let path = vec![("frame", r(0, 0, 400, 300)), ("list", r(0, 20, 400, 900))];
        let groups = group_levels(&path, (0, 0), &r(0, 0, 400, 300));
        assert_eq!(groups[0].rect, r(0, 20, 400, 280));
    }

    #[test]
    fn previews_take_the_first_line() {
        assert_eq!(preview("\n  Received: 81\nExpected: 90"), "Received: 81");
        assert_eq!(preview("\u{FFFC} Buy now"), "Buy now");
        assert_eq!(preview(&"a".repeat(100)).chars().count(), 80);
    }

    #[test]
    fn whole_lines_take_every_line_the_area_touches() {
        let text = "one\ntwo three\nfour\nfive";
        // "thr" of line two to "fo" of line three.
        assert_eq!(whole_lines(text, Some(8), Some(15)), "two three\nfour");
        assert_eq!(whole_lines(text, None, Some(1)), "one");
        assert_eq!(whole_lines(text, Some(19), None), "five");
        assert_eq!(whole_lines(text, None, None), text);
        // An end before the start, or past the text, still gives the start's line.
        assert_eq!(whole_lines(text, Some(5), Some(2)), "two three");
        assert_eq!(whole_lines(text, Some(99), Some(120)), "five");
    }

    #[test]
    fn rects_hold_what_fits_inside() {
        let outer = r(10, 10, 100, 50);
        assert!(outer.holds(&r(10, 10, 100, 50)));
        assert!(outer.holds(&r(20, 20, 10, 10)));
        assert!(!outer.holds(&r(5, 20, 10, 10)));
        assert!(!outer.holds(&r(20, 20, 100, 10)));
    }

    #[test]
    fn tidy_keeps_paragraphs_and_drops_blank_runs() {
        assert_eq!(tidy("one  \n\n\n\ntwo\nthree\u{FFFC}\n"), "one\n\ntwo\nthree");
    }

    #[test]
    fn windows_come_from_the_extension() {
        use zbus::Structure;
        let mut m: HashMap<String, OwnedVariant> = HashMap::new();
        let v = |x: Variant<'static>| OwnedVariant::try_from(x).unwrap();
        m.insert("id".into(), v(Variant::U64(7)));
        m.insert("pid".into(), v(Variant::I32(42)));
        m.insert("title".into(), v(Variant::from("Calculator")));
        m.insert("wm-class".into(), v(Variant::from("org.gnome.Calculator")));
        m.insert("app-name".into(), v(Variant::from("")));
        m.insert("frame".into(), v(Variant::from(Structure::from((116, 82, 360, 491)))));
        m.insert("showing".into(), v(Variant::Bool(true)));
        let w = parse_window(&m).unwrap();
        assert_eq!((w.id, w.pid, w.app.as_str()), (7, 42, "org.gnome.Calculator"));
        assert_eq!(w.frame, r(116, 82, 360, 491));
        assert_eq!(w.client, w.frame);
        assert!(w.showing && !w.focused);
    }
}
