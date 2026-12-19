// Squint's GNOME Shell extension. On Wayland only the shell knows where
// windows are, so it answers Squint's questions about them over D-Bus. It
// answers no other program.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BUS_NAME = 'dev.squint.app.Shell';
const OBJECT_PATH = '/dev/squint/app/Shell';
const VERSION = 1;

const IFACE = `
<node>
  <interface name="dev.squint.app.Shell1">
    <!-- Every window, topmost first. -->
    <method name="ListWindows">
      <arg type="aa{sv}" direction="out" name="windows"/>
    </method>
    <property name="Version" type="u" access="read"/>
  </interface>
</node>`;

Gio._promisify(Gio.DBusConnection.prototype, 'call');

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

class SquintService {
    get Version() {
        return VERSION;
    }

    ListWindowsAsync(_params, invocation) {
        callerIsSquint(invocation.get_connection(), invocation.get_sender())
            .then(ok => {
                if (!ok) {
                    invocation.return_dbus_error(
                        'org.freedesktop.DBus.Error.AccessDenied',
                        'Only Squint can ask about windows');
                    return;
                }
                invocation.return_value(new GLib.Variant('(aa{sv})', [listWindows()]));
            })
            .catch(e => invocation.return_dbus_error(
                'org.freedesktop.DBus.Error.Failed', String(e)));
    }
}

export default class SquintExtension extends Extension {
    enable() {
        this._service = Gio.DBusExportedObject.wrapJSObject(IFACE, new SquintService());
        this._service.export(Gio.DBus.session, OBJECT_PATH);
        this._nameId = Gio.bus_own_name_on_connection(
            Gio.DBus.session, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        if (this._nameId) {
            Gio.bus_unown_name(this._nameId);
            this._nameId = 0;
        }
        this._service?.unexport();
        this._service = null;
    }
}
