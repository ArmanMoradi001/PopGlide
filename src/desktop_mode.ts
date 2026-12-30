import * as log from './log.js';
import * as settings from './settings.js';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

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

/** Desktop settings which apply for as long as the extension is enabled: schema, key, GVariant text */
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
 * Values that were already saved are kept, as that means the extension was not disabled
 * before the last session ended, and so the current values are our own.
 */
export function apply(ext_settings: settings.ExtensionSettings) {
    const ext: any = ext_settings.ext;
    if (!ext_settings.desktop_mode()) return;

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
export function restore(ext_settings: settings.ExtensionSettings) {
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
