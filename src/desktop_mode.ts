import * as log from './log.js';
import * as settings from './settings.js';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { PACKAGE_VERSION } from 'resource:///org/gnome/shell/misc/config.js';

const SHELL_VERSION = Number.parseInt(PACKAGE_VERSION);

/** Number of fixed workspaces, one for each number key. */
export const WORKSPACES = 9;

const SAVED = 'saved-desktop-settings';

const WM_KEYS = 'org.gnome.desktop.wm.keybindings';
const WM_PREFS = 'org.gnome.desktop.wm.preferences';
const MUTTER = 'org.gnome.mutter';
const MUTTER_KEYS = 'org.gnome.mutter.keybindings';
const SHELL_KEYS = 'org.gnome.shell.keybindings';
const MEDIA_KEYS = 'org.gnome.settings-daemon.plugins.media-keys';
// Also used by Ubuntu Dock
const DOCK = 'org.gnome.shell.extensions.dash-to-dock';
const POP_SHELL = 'org.gnome.shell.extensions.pop-shell';

const PAUSED = 'paused-extensions';

/** Extensions which also tile windows, and use the same shortcuts and settings */
const RIVALS = ['tiling-assistant@ubuntu.com', 'tiling-assistant@leleat-on-github'];

/** Values of `ExtensionState` in GNOME Shell */
const ACTIVE = 1;
const TRANSITIONAL = [7, 8];

const DISABLED = 'disabled-extensions';

/** Time given to GNOME Shell for starting or stopping an extension, before checking on it */
const SETTLE_MS = 150;

const MAX_ATTEMPTS = 30;

/** Desktop settings which apply for as long as tiling is turned on: schema, key, GVariant text */
const OVERRIDES: Array<[string, string, string]> = [
    // Windows are tiled, so they are neither minimized nor opened maximized
    [WM_PREFS, 'button-layout', "':close'"],
    [WM_KEYS, 'minimize', '@as []'],
    [MUTTER, 'auto-maximize', 'false'],
    [MUTTER, 'edge-tiling', 'false'],

    // Focus follows the mouse, and is visible
    [WM_PREFS, 'focus-mode', "'sloppy'"],
    [POP_SHELL, 'active-hint', 'true'],

    // Fixed workspaces which span displays
    [MUTTER, 'dynamic-workspaces', 'false'],
    [MUTTER, 'workspaces-only-on-primary', 'false'],
    [WM_PREFS, 'num-workspaces', `${WORKSPACES}`],

    // Super + number selects a workspace
    [DOCK, 'hot-keys', 'false'],
    ...Array.from({ length: 9 }, (_, i): [string, string, string] => [
        SHELL_KEYS,
        `switch-to-application-${i + 1}`,
        '@as []',
    ]),

    [WM_KEYS, 'close', "['<Super>q', '<Alt>F4']"],
    [DOCK, 'shortcut', '@as []'],
    [WM_KEYS, 'toggle-maximized', "['<Super>m', '<Alt>F10']"],
    [SHELL_KEYS, 'toggle-message-tray', "['<Super>v']"],
    [MEDIA_KEYS, 'home', "['<Super>e']"],

    // Free the arrow keys, and Super + O
    [WM_KEYS, 'maximize', '@as []'],
    [WM_KEYS, 'unmaximize', '@as []'],
    [MUTTER_KEYS, 'toggle-tiled-left', '@as []'],
    [MUTTER_KEYS, 'toggle-tiled-right', '@as []'],
    [WM_KEYS, 'move-to-monitor-left', '@as []'],
    [WM_KEYS, 'move-to-monitor-right', '@as []'],
    [WM_KEYS, 'move-to-monitor-up', '@as []'],
    [WM_KEYS, 'move-to-monitor-down', '@as []'],
    [MEDIA_KEYS, 'rotate-video-lock-static', "['XF86RotationLockToggle']"],
];

/** Previous value of each overridden key. A null means that it was at its default. */
type Saved = { [id: string]: string | null };

function open(ext: any, schema_id: string, key: string): any | null {
    if (schema_id === POP_SHELL) return ext;

    // Looked up first, because creating Gio.Settings with a missing schema aborts the process
    const schema = (Gio as any).SettingsSchemaSource.get_default()?.lookup(schema_id, true);
    return schema?.has_key(key) ? new (Gio as any).Settings({ settings_schema: schema }) : null;
}

function load(ext: any): Saved {
    try {
        return JSON.parse(ext.get_string(SAVED) || '{}');
    } catch (why) {
        log.error(`failed to parse saved desktop settings: ${why}`);
        return {};
    }
}

function parse(text: string, like: any): any {
    return (GLib as any).Variant.parse(like.get_type(), text, null, null);
}

/** Records the current desktop settings, and then overrides them.
 *
 * Values that were already saved are kept, as that means tiling was not turned off
 * before the last session ended, and so the current values are our own.
 */
function apply(ext_settings: settings.ExtensionSettings) {
    const ext: any = ext_settings.ext;
    const saved = load(ext);
    const pending: Array<() => void> = [];

    for (const [schema, key, value] of OVERRIDES) {
        try {
            const target = open(ext, schema, key);
            if (!target) continue;

            const id = `${schema} ${key}`;
            if (!(id in saved)) {
                const current = target.get_user_value(key);
                saved[id] = current ? current.print(true) : null;
            }

            const wanted = parse(value, target.get_value(key));
            pending.push(() => {
                if (!target.get_value(key).equal(wanted)) target.set_value(key, wanted);
            });
        } catch (why) {
            log.error(`failed to override ${schema} ${key}: ${why}`);
        }
    }

    // The originals must be stored before anything is changed
    ext.set_string(SAVED, JSON.stringify(saved));
    for (const change of pending) change();
}

/** Restores the desktop settings to what they were before `apply` */
function restore(ext_settings: settings.ExtensionSettings) {
    const ext: any = ext_settings.ext;
    const saved = load(ext);

    for (const id of Object.keys(saved)) {
        const [schema, key] = id.split(' ');
        try {
            const target = open(ext, schema, key);
            if (!target) continue;

            const previous = saved[id];
            if (previous === null) {
                target.reset(key);
            } else {
                target.set_value(key, parse(previous, target.get_value(key)));
            }
        } catch (why) {
            log.error(`failed to restore ${id}: ${why}`);
        }
    }

    ext.reset(SAVED);
}

function extension_state(uuid: string): number | null {
    return (Main as any).extensionManager.lookup(uuid)?.state ?? null;
}

/** Whether an extension is only disabled for a moment, because one that was enabled before it is being disabled */
export function is_restarting(uuid: string): boolean {
    // Older versions of GNOME Shell have no state for an extension that is being disabled
    return SHELL_VERSION >= 46 && extension_state(uuid) === ACTIVE;
}

/** Rivals which are paused, and whether GNOME Shell has stopped them since */
const paused: Map<string, { stopped: boolean }> = new Map();

/** Stops another extension, without GNOME Shell being involved.
 *
 * When the extension manager disables an extension, it also restarts each one that was enabled after it. That
 * includes docks, and Ubuntu Dock does not survive this when Dash to Dock is enabled too.
 *
 * The extension manager may still stop or start the extension while it is paused, such as for the lock screen.
 * This has no effect until it is resumed.
 */
function pause(uuid: string) {
    const target = (Main as any).extensionManager.lookup(uuid)?.stateObj;
    if (!target || paused.has(uuid)) return;

    try {
        target.disable();
    } catch (why) {
        log.error(`failed to pause ${uuid}: ${why}`);
    }

    const status = { stopped: false };
    paused.set(uuid, status);

    // These shadow the methods of its class
    target.enable = () => {
        status.stopped = false;
    };
    target.disable = () => {
        status.stopped = true;
    };
}

/** Starts an extension that was paused. If GNOME Shell has stopped it since, then starting it is left to GNOME Shell. */
async function resume(uuid: string) {
    const stopped = paused.get(uuid)?.stopped;
    paused.delete(uuid);

    const target = (Main as any).extensionManager.lookup(uuid)?.stateObj;
    if (!target) return;

    delete target.enable;
    delete target.disable;

    try {
        if (!stopped) await target.enable();
    } catch (why) {
        log.error(`failed to resume ${uuid}: ${why}`);
    }
}

/** Switches between the desktop settings for tiling, and those of the user.
 *
 * Other tiling extensions override some of the same settings. They have to be stopped before the settings are
 * saved, and may only start after the settings were restored. As extensions start asynchronously, the latest
 * request is applied once that has completed.
 */
export class DesktopMode {
    private settings: settings.ExtensionSettings;

    /** Whether tiling is turned on */
    private active: boolean = false;

    private source: number | null = null;

    /** Remaining attempts at waiting for GNOME Shell to start or stop a rival */
    private attempts: number = 0;

    /** Whether paused extensions are being started again */
    private resuming: boolean = false;

    constructor(ext_settings: settings.ExtensionSettings) {
        this.settings = ext_settings;
    }

    set_active(active: boolean) {
        this.active = active;
        this.attempts = MAX_ATTEMPTS;
        this.update();
    }

    private wants_tiling(): boolean {
        return this.active && this.settings.desktop_mode();
    }

    private schedule(delay: number) {
        this.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this.source = null;
            this.update();
            return false;
        });
    }

    private update() {
        // Called again once they have started
        if (this.resuming) return;

        if (this.source !== null) {
            GLib.source_remove(this.source);
            this.source = null;
        }

        this.unblock();

        if (!this.wants_tiling()) {
            restore(this.settings);
            if (paused.size > 0) this.resume_rivals();
            return;
        }

        if (this.attempts > 0 && RIVALS.some((uuid) => TRANSITIONAL.includes(extension_state(uuid) ?? 0))) {
            this.attempts -= 1;
            this.schedule(SETTLE_MS);
            return;
        }

        RIVALS.filter((uuid) => extension_state(uuid) === ACTIVE).forEach(pause);
        apply(this.settings);
    }

    private resume_rivals() {
        this.resuming = true;
        Promise.all([...paused.keys()].map(resume)).then(() => {
            this.resuming = false;
            if (this.wants_tiling()) this.update();
        });
    }

    /** Earlier versions paused extensions by adding them to the disabled extensions, which is undone here */
    private unblock() {
        const ext: any = this.settings.ext;
        const blocked: Array<string> = ext.get_strv(PAUSED);
        if (blocked.length === 0) return;

        ext.reset(PAUSED);

        const shell: any = (global as any).settings;
        const disabled: Array<string> = shell.get_strv(DISABLED);
        shell.set_strv(
            DISABLED,
            disabled.filter((uuid) => !blocked.includes(uuid)),
        );
    }
}
