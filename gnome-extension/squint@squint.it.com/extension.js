// Squint's GNOME Shell extension. On Wayland only the shell knows where
// windows are, can draw over them and can hold the pointer, so it does those
// things for Squint over D-Bus. It answers no other program.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'dev.squint.app.Shell';
const OBJECT_PATH = '/dev/squint/app/Shell';
const IFACE_NAME = 'dev.squint.app.Shell1';
const VERSION = 2;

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
    <!-- A PNG of part of the screen, without Squint's outline. -->
    <method name="CaptureArea">
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="width"/>
      <arg type="i" direction="in" name="height"/>
      <arg type="ay" direction="out" name="png"/>
    </method>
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
    <property name="Version" type="u" access="read"/>
  </interface>
</node>`;

/** A press that moves less than this is a click. */
const DRAG_START = 5;
/** Smallest drag that counts, in pixels. */
const MIN_DRAG = 12;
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
        const params = type ? new GLib.Variant(type, values) : null;
        Gio.DBus.session.emit_signal(this._owner, OBJECT_PATH, IFACE_NAME, name, params);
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

    CaptureAreaAsync([x, y, width, height], invocation) {
        this._guard(invocation, async () => {
            if (width < 1 || height < 1) {
                invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Empty area');
                return;
            }
            // Squint's own outline never goes in the picture.
            this._pointing?.stop(false);
            const stream = Gio.MemoryOutputStream.new_resizable();
            await new Shell.Screenshot().screenshot_area(x, y, width, height, stream);
            stream.close(null);
            const png = stream.steal_as_bytes().toArray();
            invocation.return_value(new GLib.Variant('(ay)', [png]));
        });
    }

    destroy() {
        this._pointing?.stop(true);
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
