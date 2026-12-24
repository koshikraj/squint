// Squint's GNOME Shell extension. On Wayland only the shell knows where
// windows are, can draw over them and can hold the pointer, so it does those
// things for Squint over D-Bus. It answers no other program.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'dev.squint.app.Shell';
const OBJECT_PATH = '/dev/squint/app/Shell';
const IFACE_NAME = 'dev.squint.app.Shell1';
const VERSION = 6;

const IFACE = `
<node>
  <interface name="dev.squint.app.Shell1">
    <!-- Every window, topmost first. -->
    <method name="ListWindows">
      <arg type="aa{sv}" direction="out" name="windows"/>
    </method>
    <!-- Starts pointing on the live screen. Squint's label follows the
         pointer, the shell holds the mouse, and what the person does comes
         back to the caller as signals. Options: "hint" (s). -->
    <method name="StartPointing">
      <arg type="a{sv}" direction="in" name="options"/>
    </method>
    <!-- Outlines a thing while pointing: "rect" (iiii), "app" (s),
         "name" (s), "soft" (s). Without "rect" the outline goes. -->
    <method name="ShowTarget">
      <arg type="a{sv}" direction="in" name="target"/>
    </method>
    <method name="StopPointing"/>
    <!-- A PNG of part of the screen, without Squint's outline or pin. -->
    <method name="CaptureArea">
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/>
      <arg type="i" direction="in" name="height"/>
      <arg type="ay" direction="out" name="png"/>
    </method>
    <!-- Places the caller's window beside a thing on screen and keeps it
         on top, pinning the thing with an outline and thought dots.
         Options: "rect" (iiii) the thing, "size" (ii) the window,
         "max" (i) its tallest height, "focus" (b), "fresh" (b). Once the
         person moves or resizes the window it stays where they put it,
         until a fresh placement. If the window isn't on screen yet, it is
         placed as it appears. -->
    <method name="PlaceBubble">
      <arg type="a{sv}" direction="in" name="options"/>
    </method>
    <!-- Takes the pin away and leaves the caller's window like any other. -->
    <method name="ReleaseBubble"/>
    <!-- Takes the pin away; the window stays where it is. -->
    <method name="ClearPin"/>
    <!-- Shows that Squint is watching an area: an outline just outside it
         and a "Live" badge, never inside the area, so frames don't show
         them. Options: "rect" (iiii). -->
    <method name="ShowWatching">
      <arg type="a{sv}" direction="in" name="options"/>
    </method>
    <method name="HideWatching"/>
    <signal name="PointerMoved">
      <arg type="i" name="x"/>
      <arg type="i" name="y"/>
    </signal>
    <!-- Positive steps widen, negative narrow. -->
    <signal name="Scrolled">
      <arg type="i" name="steps"/>
    </signal>
    <signal name="Clicked">
      <arg type="i" name="x"/>
      <arg type="i" name="y"/>
    </signal>
    <signal name="Dragged">
      <arg type="i" name="x"/>
      <arg type="i" name="y"/>
      <arg type="i" name="width"/>
      <arg type="i" name="height"/>
    </signal>
    <!-- Pointing ended without a pick: Esc, a right click, or a timeout. -->
    <signal name="Stopped"/>
    <!-- The person resized the pinned or watched box with its handles. -->
    <signal name="Reshaped">
      <arg type="i" name="x"/>
      <arg type="i" name="y"/>
      <arg type="i" name="width"/>
      <arg type="i" name="height"/>
    </signal>
    <!-- Which side of the thing the bubble is on: "right", "bottom",
         "left", "top", or "inside" when it overlaps the thing. -->
    <signal name="Placed">
      <arg type="s" name="side"/>
    </signal>
    <property name="Version" type="u" access="read"/>
  </interface>
</node>`;

/** A press that moves less than this is a click. */
const DRAG_START = 5;
/** Smallest drag that counts, in pixels. */
const MIN_DRAG = 12;
/** Smallest box the handles resize to. */
const MIN_BOX = 16;
/** Pointing ends by itself after this long, so the mouse is never stuck. */
const POINTING_LIMIT_S = 120;

const PINK = '#ff4f9a';
const INK = '#241f45';
const SOFT = '#625c82';

Gio._promisify(Gio.DBusConnection.prototype, 'call');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

/** True when the caller is Squint's own program, installed or a dev build. */
async function callerIsSquint(connection, sender) {
    const reply = await connection.call(
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus',
        'GetConnectionUnixProcessID',
        new GLib.Variant('(s)', [sender]),
        new GLib.VariantType('(u)'),
        Gio.DBusCallFlags.NONE,
        -1,
        null);
    const [pid] = reply.deepUnpack();
    let exe;
    try {
        exe = GLib.file_read_link(`/proc/${pid}/exe`);
    } catch {
        return false;
    }
    // A rebuilt dev binary shows up as "… (deleted)" until it restarts.
    exe = exe.replace(/ \(deleted\)$/, '');
    return GLib.path_get_basename(exe) === 'squint';
}

const rect = r => new GLib.Variant('(iiii)', [r.x, r.y, r.width, r.height]);

/** Sends a signal to one caller only. */
function emitTo(owner, name, type, values) {
    const params = type ? new GLib.Variant(type, values) : null;
    Gio.DBus.session.emit_signal(owner, OBJECT_PATH, IFACE_NAME, name, params);
}

/** The pid behind a D-Bus caller. */
async function callerPid(connection, sender) {
    const reply = await connection.call(
        'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
        'GetConnectionUnixProcessID', new GLib.Variant('(s)', [sender]),
        new GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, -1, null);
    return reply.deepUnpack()[0];
}

/** Where the bubble goes beside the thing: right, else below, left, above. */
function placeBubble(thing, area, width, height, max, gap = 56, margin = 16) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const maxX = area.x + area.width - width - margin;
    const maxY = area.y + area.height - max - margin;
    const right = thing.x + thing.width + gap;
    if (right <= maxX)
        return {x: right, y: clamp(thing.y, area.y + margin, maxY), side: 'right'};
    const below = thing.y + thing.height + gap;
    if (below <= maxY)
        return {x: clamp(thing.x, area.x + margin, maxX), y: below, side: 'bottom'};
    const left = thing.x - gap - width;
    if (left >= area.x + margin)
        return {x: left, y: clamp(thing.y, area.y + margin, maxY), side: 'left'};
    const above = thing.y - gap;
    if (above - max >= area.y + margin)
        return {x: clamp(thing.x, area.x + margin, maxX), y: above - height, side: 'top'};
    // Nothing fits: the corner farthest from the thing.
    const cx = thing.x + thing.width / 2;
    const cy = thing.y + thing.height / 2;
    return {
        x: cx > area.x + area.width / 2 ? area.x + margin : Math.max(area.x + margin, maxX),
        y: cy > area.y + area.height / 2 ? area.y + margin : Math.max(area.y + margin, maxY),
        side: 'inside',
    };
}

/**
 * Which side of the thing a bubble the person put somewhere sits on: the one
 * with the widest gap, or "inside" when it overlaps the thing.
 */
function sideOf(thing, bubble) {
    const gaps = [
        ['right', bubble.x - (thing.x + thing.width)],
        ['left', thing.x - (bubble.x + bubble.width)],
        ['bottom', bubble.y - (thing.y + thing.height)],
        ['top', thing.y - (bubble.y + bubble.height)],
    ];
    const [side, gap] = gaps.reduce((a, b) => (b[1] > a[1] ? b : a));
    return gap > 0 ? side : 'inside';
}

/** Three thought dots from the thing's edge to the bubble, growing toward it. */
function tailDots(thing, bubble, side) {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const anchorY = clamp(bubble.y + 44, thing.y + 8, thing.y + thing.height - 8);
    const anchorX = clamp(bubble.x + 44, thing.x + 8, thing.x + thing.width - 8);
    let from, to;
    switch (side) {
    case 'right':
        from = [thing.x + thing.width, anchorY];
        to = [bubble.x, clamp(anchorY, bubble.y + 24, bubble.y + bubble.height - 24)];
        break;
    case 'left':
        from = [thing.x, anchorY];
        to = [bubble.x + bubble.width, clamp(anchorY, bubble.y + 24, bubble.y + bubble.height - 24)];
        break;
    case 'bottom':
        from = [anchorX, thing.y + thing.height];
        to = [clamp(anchorX, bubble.x + 24, bubble.x + bubble.width - 24), bubble.y];
        break;
    case 'top':
        from = [anchorX, thing.y];
        to = [clamp(anchorX, bubble.x + 24, bubble.x + bubble.width - 24), bubble.y + bubble.height];
        break;
    default:
        return [];
    }
    return [[0.22, 5], [0.5, 7.5], [0.78, 10]].map(([t, r]) => ({
        x: from[0] + (to[0] - from[0]) * t,
        y: from[1] + (to[1] - from[1]) * t,
        r,
    }));
}

/** Where each handle sits on its box, as fractions of its width and height. */
const SIDES = {
    nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5],
    se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
};

/** GNOME 47 renamed the resize cursors, so each side has a few names to try. */
const CURSORS = {
    n: ['NORTH_RESIZE', 'N_RESIZE', 'NS_RESIZE'],
    s: ['SOUTH_RESIZE', 'S_RESIZE', 'NS_RESIZE'],
    e: ['EAST_RESIZE', 'E_RESIZE', 'EW_RESIZE'],
    w: ['WEST_RESIZE', 'W_RESIZE', 'EW_RESIZE'],
    nw: ['NW_RESIZE', 'NWSE_RESIZE'],
    se: ['SE_RESIZE', 'NWSE_RESIZE'],
    ne: ['NE_RESIZE', 'NESW_RESIZE'],
    sw: ['SW_RESIZE', 'NESW_RESIZE'],
};

const cursorFor = side =>
    CURSORS[side].map(n => Meta.Cursor[n]).find(c => c !== undefined) ?? Meta.Cursor.DEFAULT;

/** `box` with the `side` handle moved by (dx, dy), never smaller than MIN_BOX. */
function resizeBox(box, side, dx, dy) {
    let left = box.x, top = box.y;
    let right = box.x + box.width, bottom = box.y + box.height;
    if (side.includes('w'))
        left = Math.min(left + dx, right - MIN_BOX);
    if (side.includes('e'))
        right = Math.max(right + dx, left + MIN_BOX);
    if (side.includes('n'))
        top = Math.min(top + dy, bottom - MIN_BOX);
    if (side.includes('s'))
        bottom = Math.max(bottom + dy, top + MIN_BOX);
    left = Math.round(left);
    top = Math.round(top);
    return {x: left, y: top, width: Math.round(right) - left, height: Math.round(bottom) - top};
}

const HANDLE_STYLE = `background-color: #ffffff; border: 2px solid ${PINK}; border-radius: 999px;` +
    ' box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);';
const HANDLE_HOT = `background-color: ${PINK}; border: 2px solid #ffffff; border-radius: 999px;` +
    ' box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);';

/**
 * Handles on an outlined box: a dot on each corner and a pill on each side.
 * Dragging one resizes the box; `onMove` hears about it while dragging and
 * `onDone` once it's let go. Only the handles take the mouse, so clicks
 * anywhere else still reach the apps. They sit `out` pixels outside the box.
 */
class Handles {
    constructor(parent, out, onMove, onDone) {
        this._out = out;
        this._onMove = onMove;
        this._onDone = onDone;
        this._box = null;
        this._drag = null;
        this._grab = null;
        this._handles = Object.keys(SIDES).map(side => {
            const corner = side.length === 2;
            const across = side === 'n' || side === 's';
            const handle = new St.Widget({
                reactive: true,
                width: corner ? 14 : across ? 26 : 10,
                height: corner ? 14 : across ? 10 : 26,
                style: HANDLE_STYLE,
            });
            handle._side = side;
            handle.connect('enter-event', () => {
                handle.style = HANDLE_HOT;
                if (!this._drag)
                    global.display.set_cursor(cursorFor(side));
                return Clutter.EVENT_PROPAGATE;
            });
            handle.connect('leave-event', () => {
                if (this._drag?.handle !== handle)
                    handle.style = HANDLE_STYLE;
                if (!this._drag)
                    global.display.set_cursor(Meta.Cursor.DEFAULT);
                return Clutter.EVENT_PROPAGATE;
            });
            handle.connect('button-press-event', (_a, e) => this._press(handle, e));
            handle.connect('motion-event', (_a, e) => this._motion(e));
            handle.connect('button-release-event', (_a, e) => this._release(e));
            return handle;
        });
        // The size, while dragging.
        this._size = new St.Label({
            visible: false,
            style: `background-color: #ffffff; color: ${INK}; border-radius: 999px;` +
                ' padding: 2px 10px; font-size: 13px; font-weight: 500;' +
                ' box-shadow: 0 6px 16px rgba(36, 31, 69, 0.35);',
        });
        this.actors = [this._size, ...this._handles];
        for (const a of this.actors)
            parent.add_child(a);
    }

    get dragging() {
        return this._drag !== null;
    }

    /** Puts the handles on `box`; ignored while one is being dragged. */
    show(box) {
        if (this._drag)
            return;
        this._box = box;
        this._layout();
    }

    _layout() {
        const o = this._out;
        const b = this._box;
        const r = {x: b.x - o, y: b.y - o, width: b.width + o * 2, height: b.height + o * 2};
        for (const h of this._handles) {
            const [fx, fy] = SIDES[h._side];
            h.set_position(
                Math.round(r.x + r.width * fx - h.width / 2),
                Math.round(r.y + r.height * fy - h.height / 2));
        }
        if (this._size.visible) {
            this._size.text = `${b.width} × ${b.height}`;
            const [, w] = this._size.get_preferred_width(-1);
            const [, h] = this._size.get_preferred_height(-1);
            const below = r.y + r.height + 12;
            const y = below + h <= global.stage.height - 8 ? below : Math.max(8, r.y - h - 12);
            this._size.set_position(Math.round(r.x + (r.width - w) / 2), Math.round(y));
        }
    }

    setVisible(visible) {
        for (const h of this._handles)
            h.visible = visible;
    }

    _press(handle, event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY || !this._box)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        this._drag = {handle, side: handle._side, x, y, from: {...this._box}};
        // Every move and the release come here, wherever the pointer goes.
        this._grab = global.stage.grab(handle);
        handle.style = HANDLE_HOT;
        global.display.set_cursor(cursorFor(handle._side));
        this._size.show();
        this._layout();
        return Clutter.EVENT_STOP;
    }

    _motion(event) {
        if (!this._drag)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const d = this._drag;
        this._box = resizeBox(d.from, d.side, x - d.x, y - d.y);
        this._layout();
        this._onMove(this._box);
        return Clutter.EVENT_STOP;
    }

    _release(event) {
        if (!this._drag || event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        this._end();
        this._onDone(this._box);
        return Clutter.EVENT_STOP;
    }

    _end() {
        const handle = this._drag?.handle;
        this._drag = null;
        this._grab?.dismiss();
        this._grab = null;
        if (handle)
            handle.style = HANDLE_STYLE;
        this._size.hide();
        global.display.set_cursor(Meta.Cursor.DEFAULT);
    }

    destroy() {
        if (this._drag)
            this._end();
        for (const a of this.actors)
            a.destroy();
        this.actors = [];
        this._handles = [];
    }
}

/**
 * Squint's chat bubble beside the thing it is about: the caller's window is
 * moved there and kept on top, and the thing gets an outline and thought
 * dots, drawn just above its own window so other windows still cover them.
 * The pin lets go when that window moves, resizes, hides or closes.
 */
class Bubble {
    constructor(pid) {
        this._pid = pid;
        // Squint's connection, which hears when the pin is resized.
        this.owner = null;
        this._actors = [];
        this._ring = null;
        this._dots = [];
        this._handles = null;
        this._target = null;
        // Where the bubble belongs, until it's released: every window the
        // caller shows in the meantime goes there.
        this._wanted = null;
        // While Squint watches the thing live, its pin stays off: it would
        // show in the frames, and the live outline marks the thing instead.
        this.watching = false;
        // Once the person moves or resizes the bubble, it stays where they
        // put it until it's placed afresh beside a new pick.
        this._moved = false;
        // Hides the thought dots while the person drags the bubble around,
        // and points them at wherever it ends up.
        this._grabIds = [
            global.display.connect('grab-op-begin', (_d, w) => {
                if (this._ours(w))
                    this._dots.forEach(dot => dot.hide());
            }),
            global.display.connect('grab-op-end', (_d, w) => {
                if (!this._ours(w) || !this._wanted)
                    return;
                this._moved = true;
                const f = w.get_frame_rect();
                this._wanted.size = [f.width, f.height];
                this._placeWindow(w);
            }),
        ];
        // A window is only moved once it has drawn its first frame; moving
        // or raising it while it is still being set up crashes the shell.
        this._createdId = global.display.connect('window-created', (_d, w) => {
            if (!this._wanted || !this._ours(w))
                return;
            const actor = w.get_compositor_private();
            if (!actor)
                return;
            const id = actor.connect('first-frame', () => {
                actor.disconnect(id);
                if (this._wanted)
                    this._placeWindow(w);
            });
        });
        this._restackId = global.display.connect('restacked', () => this._restack());
    }

    /** The caller's window on screen, if any. */
    _window() {
        return global.get_window_actors()
            .map(a => a.meta_window)
            .find(w => this._ours(w) && !w.minimized);
    }

    /** The caller's own window: not one of its tooltips or menus. */
    _ours(w) {
        return w?.get_pid() === this._pid && w.get_window_type() === Meta.WindowType.NORMAL;
    }

    place(opts) {
        this._wanted = opts;
        if (opts.fresh)
            this._moved = false;
        const w = this._window();
        // A window that is showing moves now; one still to appear moves after
        // its first frame.
        if (w && w.get_compositor_private()?.visible && w.showing_on_its_workspace())
            this._placeWindow(w);
    }

    _placeWindow(w) {
        const opts = this._wanted;
        const [x, y, width, height] = opts.rect;
        const thing = {x, y, width, height};
        const [ww, wh] = opts.size;
        let bubble, side;
        if (this._moved) {
            // Where the person put it; it may still be taking its new size.
            const f = w.get_frame_rect();
            bubble = {x: f.x, y: f.y, width: ww, height: wh};
            side = sideOf(thing, bubble);
        } else {
            const monitor = global.display.get_monitor_index_for_rect(
                new Mtk.Rectangle({x, y, width: Math.max(1, width), height: Math.max(1, height)}));
            const area = Main.layoutManager.getWorkAreaForMonitor(monitor >= 0 ? monitor : 0);
            const spot = placeBubble(thing, area, ww, wh, Math.max(wh, opts.max));
            // A maximized or fullscreen window can't be moved beside the thing.
            if (w.is_fullscreen())
                w.unmake_fullscreen();
            if (w.maximized_horizontally || w.maximized_vertically)
                w.unmaximize(Meta.MaximizeFlags.BOTH);
            w.move_frame(true, Math.round(spot.x), Math.round(spot.y));
            bubble = {x: spot.x, y: spot.y, width: ww, height: wh};
            side = spot.side;
        }
        w.make_above();

        if (opts.focus)
            Main.activateWindow(w);
        if (!this.watching)
            this._pin(thing, bubble, side, w);
        if (this.owner)
            emitTo(this.owner, 'Placed', '(s)', [side]);
    }

    _pin(thing, bubble, side, own) {
        this.clearPin();
        // The thing's own window: the topmost other window under its middle.
        const cx = thing.x + thing.width / 2;
        const cy = thing.y + thing.height / 2;
        const workspace = global.workspace_manager.get_active_workspace();
        const target = global.display.sort_windows_by_stacking(
            global.get_window_actors().map(a => a.meta_window).filter(w => w))
            .reverse()
            .find(w => w !== own && w.get_pid() !== this._pid && !w.minimized &&
                w.located_on_workspace(workspace) && (() => {
                const r = w.get_frame_rect();
                return cx >= r.x && cy >= r.y && cx < r.x + r.width && cy < r.y + r.height;
            })());

        const ring = new St.Widget({
            style: 'border: 2px solid rgba(255, 255, 255, 0.85); border-radius: 8px;',
            layout_manager: new Clutter.BinLayout(),
        });
        ring.add_child(new St.Widget({
            x_expand: true, y_expand: true,
            style: `border: 3px solid ${PINK}; border-radius: 6px;`,
        }));
        this._ring = ring;
        this._ringTo(thing);
        this._actors.push(ring);
        for (const d of tailDots(thing, bubble, side)) {
            const dot = new St.Widget({
                x: Math.round(d.x - d.r), y: Math.round(d.y - d.r),
                width: Math.round(d.r * 2), height: Math.round(d.r * 2),
                style: `background-color: #ffffff; border-radius: 999px; border: 1px solid rgba(36, 31, 69, 0.12);` +
                    ' box-shadow: 0 4px 10px rgba(36, 31, 69, 0.3);',
            });
            this._dots.push(dot);
            this._actors.push(dot);
        }
        for (const a of this._actors)
            global.window_group.add_child(a);
        // Handles resize the pin. While dragging, the dots wait; when it's let
        // go, Squint snaps the new box and places the bubble beside it.
        this._handles = new Handles(global.window_group, 0, box => {
            this._ringTo(box);
            for (const dot of this._dots)
                dot.hide();
        }, box => {
            if (this.owner)
                emitTo(this.owner, 'Reshaped', '(iiii)', [box.x, box.y, box.width, box.height]);
        });
        this._handles.show(thing);
        this._target = target ?? null;
        this._restack();
        if (target) {
            this._targetIds = [
                target.connect('position-changed', () => this.clearPin()),
                target.connect('size-changed', () => this.clearPin()),
                target.connect('notify::minimized', () => this.clearPin()),
                target.connect('unmanaged', () => this.clearPin()),
            ];
        }
    }

    /** The ring sits just around the thing, its pink line on the thing's edge. */
    _ringTo(box) {
        this._ring.set_position(box.x - 2, box.y - 2);
        this._ring.set_size(box.width + 4, box.height + 4);
    }

    /** Keeps the pin just above the thing's window, the handles on top. */
    _restack() {
        const actor = this._target?.get_compositor_private();
        if (!actor || actor.get_parent() !== global.window_group)
            return;
        // Each one goes right above the window, so the last one ends lowest.
        for (const a of [...(this._handles?.actors ?? []), ...this._actors])
            global.window_group.set_child_above_sibling(a, actor);
    }

    /** Hides the pin while the screen is captured, so it isn't in the picture. */
    hideForCapture(hidden) {
        for (const a of this._actors)
            a.visible = !hidden && !(this._dots.includes(a) && this._handles?.dragging);
        this._handles?.setVisible(!hidden);
    }

    clearPin() {
        if (this._target && this._targetIds) {
            for (const id of this._targetIds)
                this._target.disconnect(id);
        }
        this._targetIds = null;
        this._target = null;
        this._handles?.destroy();
        this._handles = null;
        for (const a of this._actors)
            a.destroy();
        this._actors = [];
        this._ring = null;
        this._dots = [];
    }

    release() {
        this.clearPin();
        this._wanted = null;
        this._moved = false;
        this._window()?.unmake_above();
    }

    destroy() {
        this.clearPin();
        global.display.disconnect(this._createdId);
        global.display.disconnect(this._restackId);
        for (const id of this._grabIds)
            global.display.disconnect(id);
    }
}

/** What Squint needs to know about each window, topmost first. */
function listWindows() {
    const tracker = Shell.WindowTracker.get_default();
    const workspace = global.workspace_manager.get_active_workspace();
    const actors = new Map();
    for (const actor of global.get_window_actors()) {
        if (actor.meta_window)
            actors.set(actor.meta_window, actor);
    }
    const stacked = global.display.sort_windows_by_stacking([...actors.keys()]).reverse();
    return stacked.map(w => {
        const frame = w.get_frame_rect();
        const app = tracker.get_window_app(w);
        const showing = !w.minimized &&
            w.located_on_workspace(workspace) &&
            actors.get(w).visible;
        return {
            'id': new GLib.Variant('t', w.get_id()),
            'pid': new GLib.Variant('i', w.get_pid()),
            'title': new GLib.Variant('s', w.get_title() ?? ''),
            'wm-class': new GLib.Variant('s', w.get_wm_class() ?? ''),
            'app-id': new GLib.Variant('s', app?.get_id() ?? ''),
            'app-name': new GLib.Variant('s', app?.get_name() ?? ''),
            'type': new GLib.Variant('u', w.get_window_type()),
            'frame': rect(frame),
            'buffer': rect(w.get_buffer_rect()),
            'client': rect(w.frame_rect_to_client_rect(frame)),
            'monitor': new GLib.Variant('i', w.get_monitor()),
            'focused': new GLib.Variant('b', w.has_focus()),
            'showing': new GLib.Variant('b', showing),
        };
    });
}

/**
 * Pointing on the live screen: a see-through layer over everything that
 * holds the mouse, Squint's outline and tag, and a label by the pointer.
 */
class Pointing {
    constructor(owner, hint, onEnd) {
        this._owner = owner;
        this._onEnd = onEnd;
        this._press = null;
        this._dragging = false;
        this._outlined = false;

        const {width, height} = global.stage;
        this._layer = new St.Widget({reactive: true, x: 0, y: 0, width, height});
        // A white ring outside the pink line keeps it visible on any colour.
        // (St draws box shadows under the whole box, which would fog it.)
        this._outline = new St.Widget({
            visible: false,
            style: 'border: 2px solid rgba(255, 255, 255, 0.85); border-radius: 8px;',
        });
        this._outline.add_child(new St.Widget({
            x_expand: true,
            y_expand: true,
            style: `border: 3px solid ${PINK}; border-radius: 6px;`,
        }));
        this._outline.layout_manager = new Clutter.BinLayout();
        this._drag = new St.Widget({
            visible: false,
            style: `border: 2px solid ${PINK}; border-radius: 10px;` +
                ' background-color: rgba(255, 79, 154, 0.1);',
        });
        this._tag = new St.BoxLayout({
            visible: false,
            style: `background-color: #ffffff; color: ${INK}; border-radius: 999px;` +
                ' padding: 4px 12px 4px 4px; spacing: 8px; font-size: 13px;' +
                ' box-shadow: 0 8px 20px rgba(36, 31, 69, 0.35);',
        });
        this._tagApp = new St.Label({
            y_align: Clutter.ActorAlign.CENTER,
            style: `background-color: ${PINK}; color: #ffffff; border-radius: 999px;` +
                ' padding: 2px 10px; font-weight: bold;',
        });
        this._tagName = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this._tagSoft = new St.Label({y_align: Clutter.ActorAlign.CENTER, style: `color: ${SOFT};`});
        this._tag.add_child(this._tagApp);
        this._tag.add_child(this._tagName);
        this._tag.add_child(this._tagSoft);
        this._label = new St.Label({
            text: 'Squint',
            style: `background-color: ${PINK}; color: #ffffff; border-radius: 999px;` +
                ' padding: 2px 9px; font-size: 12px; font-weight: bold;' +
                ' box-shadow: 0 4px 12px rgba(36, 31, 69, 0.3);',
        });
        this._hint = new St.Label({
            text: hint,
            style: `background-color: #ffffff; color: ${INK}; border-radius: 999px;` +
                ' padding: 8px 16px; font-size: 13px; font-weight: 500;' +
                ' box-shadow: 0 8px 20px rgba(36, 31, 69, 0.35);',
        });
        for (const actor of [this._outline, this._drag, this._tag, this._hint, this._label])
            this._layer.add_child(actor);
        Main.uiGroup.add_child(this._layer);
    }

    /** Takes the mouse and keyboard. False if the shell is busy with another grab. */
    start() {
        this._grab = Main.pushModal(this._layer, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.get_seat_state() !== Clutter.GrabState.ALL) {
            Main.popModal(this._grab);
            this._grab = null;
            this._layer.destroy();
            return false;
        }
        global.display.set_cursor(Meta.Cursor.CROSSHAIR);
        const [x, y] = global.get_pointer();
        this._placeHint();
        this._follow(x, y);

        this._layer.connect('motion-event', (_a, e) => this._onMotion(e));
        this._layer.connect('button-press-event', (_a, e) => this._onPress(e));
        this._layer.connect('button-release-event', (_a, e) => this._onRelease(e));
        this._layer.connect('scroll-event', (_a, e) => this._onScroll(e));
        this._layer.connect('key-press-event', (_a, e) => this._onKey(e));

        // If Squint goes away mid-point, give the mouse back.
        this._watch = Gio.bus_watch_name_on_connection(
            Gio.DBus.session, this._owner, Gio.BusNameWatcherFlags.NONE,
            null, () => this.stop(true));
        this._limit = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POINTING_LIMIT_S, () => {
            this._limit = 0;
            this.stop(true);
            return GLib.SOURCE_REMOVE;
        });
        this._emit('PointerMoved', '(ii)', [x, y]);
        return true;
    }

    /** Ends pointing; `told` tells Squint it ended without a pick. */
    stop(told = false) {
        if (!this._layer)
            return;
        if (this._limit)
            GLib.source_remove(this._limit);
        if (this._watch)
            Gio.bus_unwatch_name(this._watch);
        if (this._grab)
            Main.popModal(this._grab);
        global.display.set_cursor(Meta.Cursor.DEFAULT);
        this._layer.destroy();
        this._layer = null;
        if (told)
            this._emit('Stopped', null, null);
        this._onEnd();
    }

    show(target) {
        if (!this._layer)
            return;
        const r = target.rect;
        if (!r) {
            this._outline.hide();
            this._tag.hide();
            this._outlined = false;
            return;
        }
        const [x, y, width, height] = r;
        // The ring sits just outside the thing, so the line doesn't cover it.
        const ring = {x: x - 2, y: y - 2, width: width + 4, height: height + 4};
        if (this._outlined) {
            this._outline.ease({
                ...ring,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._outline.set_position(ring.x, ring.y);
            this._outline.set_size(ring.width, ring.height);
            this._outline.show();
            this._outlined = true;
        }
        this._tagApp.text = target.app || 'App';
        this._tagName.text = target.name ?? '';
        this._tagSoft.text = target.soft ?? '';
        this._tagSoft.visible = Boolean(target.soft);
        this._tag.show();
        // Above the outline, else below it, else inside its top.
        const [, tagHeight] = this._tag.get_preferred_height(-1);
        const [, tagWidth] = this._tag.get_preferred_width(-1);
        const stage = global.stage;
        let top = y - tagHeight - 6;
        if (top < 8)
            top = y + height + 6 + tagHeight <= stage.height - 8 ? y + height + 6 : y + 8;
        const left = Math.max(8, Math.min(x, stage.width - tagWidth - 8));
        this._tag.set_position(left, top);
    }

    _emit(name, type, values) {
        emitTo(this._owner, name, type, values);
    }

    _follow(x, y) {
        this._label.set_position(Math.round(x) + 16, Math.round(y) + 18);
    }

    /** The hint sits at the top of the screen the pointer is on. */
    _placeHint() {
        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        const [, width] = this._hint.get_preferred_width(-1);
        this._hint.set_position(Math.round(area.x + (area.width - width) / 2), area.y + 16);
    }

    _onMotion(event) {
        const [x, y] = event.get_coords();
        this._follow(x, y);
        if (this._press) {
            const [px, py] = this._press;
            if (!this._dragging && Math.hypot(x - px, y - py) >= DRAG_START) {
                this._dragging = true;
                this._outline.hide();
                this._tag.hide();
                this._outlined = false;
                this._drag.show();
            }
            if (this._dragging) {
                this._drag.set_position(Math.min(px, x), Math.min(py, y));
                this._drag.set_size(Math.abs(x - px), Math.abs(y - py));
            }
            return Clutter.EVENT_STOP;
        }
        this._emit('PointerMoved', '(ii)', [Math.round(x), Math.round(y)]);
        return Clutter.EVENT_STOP;
    }

    _onPress(event) {
        const button = event.get_button();
        if (button === Clutter.BUTTON_SECONDARY) {
            this.stop(true);
            return Clutter.EVENT_STOP;
        }
        if (button === Clutter.BUTTON_PRIMARY)
            this._press = event.get_coords();
        return Clutter.EVENT_STOP;
    }

    _onRelease(event) {
        if (event.get_button() !== Clutter.BUTTON_PRIMARY || !this._press)
            return Clutter.EVENT_STOP;
        const [px, py] = this._press;
        const [x, y] = event.get_coords();
        this._press = null;
        if (this._dragging) {
            this._dragging = false;
            this._drag.hide();
            const r = [Math.min(px, x), Math.min(py, y), Math.abs(x - px), Math.abs(y - py)].map(Math.round);
            if (r[2] >= MIN_DRAG && r[3] >= MIN_DRAG)
                this._emit('Dragged', '(iiii)', r);
            else
                this._emit('PointerMoved', '(ii)', [Math.round(x), Math.round(y)]);
        } else {
            this._emit('Clicked', '(ii)', [Math.round(x), Math.round(y)]);
        }
        return Clutter.EVENT_STOP;
    }

    _onScroll(event) {
        // A wheel notch arrives both as a step and as smooth scrolling, and
        // touchpads get steps made from their smooth scrolling, so steps alone
        // count, as in GNOME's own workspace scrolling.
        let steps = 0;
        switch (event.get_scroll_direction()) {
        case Clutter.ScrollDirection.UP:
            steps = 1;
            break;
        case Clutter.ScrollDirection.DOWN:
            steps = -1;
            break;
        }
        if (steps !== 0 && !this._press)
            this._emit('Scrolled', '(i)', [steps]);
        return Clutter.EVENT_STOP;
    }

    _onKey(event) {
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            this.stop(true);
            break;
        case Clutter.KEY_Up:
            this._emit('Scrolled', '(i)', [1]);
            break;
        case Clutter.KEY_Down:
            this._emit('Scrolled', '(i)', [-1]);
            break;
        }
        return Clutter.EVENT_STOP;
    }
}

/**
 * The sign that Squint is watching an area live: a pink outline with a white
 * ring just outside it and a pulsing "Live" badge above it, over every window.
 * Nothing is drawn inside the area, so the frames Squint takes of it don't
 * show it.
 */
class Watching {
    constructor(owner) {
        this.owner = owner;
        this._ring = new St.Widget({
            style: 'border: 2px solid rgba(255, 255, 255, 0.85); border-radius: 9px;',
            layout_manager: new Clutter.BinLayout(),
        });
        this._ring.add_child(new St.Widget({
            x_expand: true, y_expand: true,
            style: `border: 3px solid ${PINK}; border-radius: 7px;`,
        }));
        this._badge = new St.BoxLayout({
            style: `background-color: ${PINK}; color: #ffffff; border-radius: 999px;` +
                ' padding: 2px 10px 2px 8px; spacing: 6px; font-size: 12px; font-weight: bold;' +
                ' box-shadow: 0 4px 12px rgba(36, 31, 69, 0.3);',
        });
        this._dot = new St.Widget({
            y_align: Clutter.ActorAlign.CENTER,
            width: 8, height: 8,
            style: 'background-color: #ffffff; border-radius: 999px;',
        });
        this._badge.add_child(this._dot);
        this._badge.add_child(new St.Label({text: 'Live', y_align: Clutter.ActorAlign.CENTER}));
        Main.uiGroup.add_child(this._ring);
        Main.uiGroup.add_child(this._badge);
        // Handles sit on the ring's outer edge, so they stay out of the
        // frames too. Resizing changes what Squint watches.
        this._handles = new Handles(Main.uiGroup, 7, box => this._draw(box), box => {
            emitTo(this.owner, 'Reshaped', '(iiii)', [box.x, box.y, box.width, box.height]);
        });
        this._pulse = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            this._dot.ease({
                opacity: this._dot.opacity > 128 ? 60 : 255,
                duration: 600,
                mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            });
            return GLib.SOURCE_CONTINUE;
        });
    }

    show([x, y, width, height]) {
        // While a handle is held, the box is the person's, not Squint's.
        if (this._handles.dragging)
            return;
        this._draw({x, y, width, height});
        this._handles.show({x, y, width, height});
    }

    _draw({x, y, width, height}) {
        // The line and ring sit wholly outside the area, rounded corners
        // included, so frames of the area never show them.
        const out = 7;
        this._ring.set_position(x - out, y - out);
        this._ring.set_size(width + out * 2, height + out * 2);
        const [, badgeHeight] = this._badge.get_preferred_height(-1);
        const above = y - out - badgeHeight - 4;
        this._badge.set_position(x - out, above >= 0 ? above : y + height + out + 4);
    }

    destroy() {
        if (this._pulse)
            GLib.source_remove(this._pulse);
        this._pulse = 0;
        this._handles.destroy();
        this._ring.destroy();
        this._badge.destroy();
    }
}

class SquintService {
    constructor() {
        this._pointing = null;
    }

    get Version() {
        return VERSION;
    }

    /** Runs `answer` for Squint's calls and refuses everyone else's. */
    _guard(invocation, answer) {
        callerIsSquint(invocation.get_connection(), invocation.get_sender())
            .then(ok => {
                if (!ok) {
                    invocation.return_dbus_error(
                        'org.freedesktop.DBus.Error.AccessDenied',
                        'Only Squint can ask');
                    return null;
                }
                return answer();
            })
            .catch(e => invocation.return_dbus_error(
                'org.freedesktop.DBus.Error.Failed', String(e)));
    }

    ListWindowsAsync(_params, invocation) {
        this._guard(invocation, () =>
            invocation.return_value(new GLib.Variant('(aa{sv})', [listWindows()])));
    }

    StartPointingAsync([options], invocation) {
        this._guard(invocation, () => {
            this._pointing?.stop(true);
            const hint = options.hint?.deepUnpack() ?? 'Click a thing or drag over an area';
            const pointing = new Pointing(invocation.get_sender(), hint, () => {
                if (this._pointing === pointing)
                    this._pointing = null;
            });
            if (!pointing.start()) {
                invocation.return_dbus_error(
                    'org.freedesktop.DBus.Error.Failed',
                    'GNOME Shell is busy with something else');
                return;
            }
            this._pointing = pointing;
            invocation.return_value(null);
        });
    }

    ShowTargetAsync([target], invocation) {
        this._guard(invocation, () => {
            this._pointing?.show({
                rect: target.rect?.deepUnpack(),
                app: target.app?.deepUnpack(),
                name: target.name?.deepUnpack(),
                soft: target.soft?.deepUnpack(),
            });
            invocation.return_value(null);
        });
    }

    StopPointingAsync(_params, invocation) {
        this._guard(invocation, () => {
            this._pointing?.stop(false);
            invocation.return_value(null);
        });
    }

    PlaceBubbleAsync([options], invocation) {
        this._guard(invocation, async () => {
            const pid = await callerPid(invocation.get_connection(), invocation.get_sender());
            if (this._bubble && this._bubble._pid !== pid) {
                this._bubble.destroy();
                this._bubble = null;
            }
            this._bubble ??= new Bubble(pid);
            this._bubble.owner = invocation.get_sender();
            this._bubble.place({
                rect: options.rect.deepUnpack(),
                size: options.size.deepUnpack(),
                max: options.max?.deepUnpack() ?? 0,
                focus: options.focus?.deepUnpack() ?? false,
                fresh: options.fresh?.deepUnpack() ?? false,
            });
            invocation.return_value(null);
        });
    }

    ReleaseBubbleAsync(_params, invocation) {
        this._guard(invocation, () => {
            this._bubble?.release();
            invocation.return_value(null);
        });
    }

    ShowWatchingAsync([options], invocation) {
        this._guard(invocation, () => {
            this._watching ??= new Watching(invocation.get_sender());
            this._watching.owner = invocation.get_sender();
            this._watching.show(options.rect.deepUnpack());
            if (this._bubble) {
                this._bubble.watching = true;
                this._bubble.clearPin();
            }
            invocation.return_value(null);
        });
    }

    HideWatchingAsync(_params, invocation) {
        this._guard(invocation, () => {
            this._watching?.destroy();
            this._watching = null;
            if (this._bubble)
                this._bubble.watching = false;
            invocation.return_value(null);
        });
    }

    ClearPinAsync(_params, invocation) {
        this._guard(invocation, () => {
            this._bubble?.clearPin();
            invocation.return_value(null);
        });
    }

    CaptureAreaAsync([x, y, width, height], invocation) {
        this._guard(invocation, async () => {
            if (width < 1 || height < 1) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Empty area');
                return;
            }
            // Squint's own outline and pin never go in the picture.
            this._pointing?.stop(false);
            this._bubble?.hideForCapture(true);
            const stream = Gio.MemoryOutputStream.new_resizable();
            try {
                await new Shell.Screenshot().screenshot_area(x, y, width, height, stream);
            } finally {
                this._bubble?.hideForCapture(false);
            }
            stream.close(null);
            const png = stream.steal_as_bytes().toArray();
            invocation.return_value(new GLib.Variant('(ay)', [png]));
        });
    }

    destroy() {
        this._pointing?.stop(true);
        this._bubble?.destroy();
        this._bubble = null;
        this._watching?.destroy();
        this._watching = null;
    }
}

export default class SquintExtension extends Extension {
    enable() {
        this._service = new SquintService();
        this._impl = Gio.DBusExportedObject.wrapJSObject(IFACE, this._service);
        this._impl.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(
            Gio.DBus.session, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        if (this._nameId) {
            Gio.bus_unown_name(this._nameId);
            this._nameId = 0;
        }
        this._service?.destroy();
        this._service = null;
        this._impl?.unexport();
        this._impl = null;
    }
}
