import * as lib from './lib.js';
import * as log from './log.js';
import * as once_cell from './once_cell.js';
import * as Rect from './rectangle.js';
import * as Tags from './tags.js';
import * as utils from './utils.js';
import * as xprop from './xprop.js';
import type { Entity } from './ecs.js';
import type { Ext } from './extension.js';
import type { Rectangle } from './rectangle.js';
import * as scheduler from './scheduler.js';
import * as strip from './strip.js';
import * as focus from './focus.js';

import Gdk from 'gi://Gdk';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const { OnceCell } = once_cell;

export var window_tracker = Shell.WindowTracker.get_default();

/** Contains SourceID of a restack operation. Used to prevent multiple restacks. */
let SCHEDULED_RESTACK: number | null = null;

/** Contains SourceID of an active hint operation. */
let ACTIVE_HINT_SHOW_ID: number | null = null;

const WM_TITLE_BLACKLIST: Array<string> = [
    'Firefox',
    'Nightly', // Firefox Nightly
    'Tor Browser',
];

enum RESTACK_STATE {
    RAISED,
    WORKSPACE_CHANGED,
    NORMAL,
}

enum RESTACK_SPEED {
    RAISED = 430,
    WORKSPACE_CHANGED = 300,
    NORMAL = 200,
}

interface X11Info {
    normal_hints: once_cell.OnceCell<lib.SizeHint | null>;
    wm_role_: once_cell.OnceCell<string | null>;
    xid_: once_cell.OnceCell<string | null>;
}

/** Smallest known sizes by window class, for windows which have yet to be shown */
const MIN_SIZES: Map<string, [number, number]> = new Map();

export class ShellWindow {
    entity: Entity;
    meta: Meta.Window;
    ext: Ext;
    stack: number | null = null;
    known_workspace: number;
    grab: boolean = false;
    activate_after_move: boolean = false;
    ignore_detach: boolean = false;
    was_attached_to?: [Entity, boolean | number];
    destroying: boolean = false;

    // Awaiting reassignment after a display update
    reassignment: boolean = false;

    // True if this window is currently smart-gapped
    smart_gapped: boolean = false;

    border: null | St.Bin = new St.Bin({
        style_class: 'pop-shell-active-hint pop-shell-border-normal',
    });

    prev_rect: null | Rectangular = null;

    /** The area assigned to this window by the auto-tiler */
    tile_rect: null | Rectangle = null;

    /** The area which was last requested from the window */
    requested_rect: null | Rectangle = null;

    /** A size below which the window has not shrunk when asked to */
    private refused_size: [number, number] = [0, 0];

    private fit_check: SignalID | null = null;

    /** Area and time at which the window was last released from its tile */
    private left_tile: null | [Rectangle, number] = null;

    /** False if this window is on a column which has been scrolled out of view */
    in_view: boolean = true;

    private sliding: boolean = false;
    private slide_id: number = 0;

    /** True while the window has been assigned a tile, but has yet to be shown */
    awaiting_first_frame: boolean = false;

    /** Tile and window areas from the last time that the window did not fit its tile */
    private misfit: string = '';

    window_app: any;

    private was_hidden: boolean = false;

    private was_max_screen: boolean = false;

    private extra: X11Info = {
        normal_hints: new OnceCell(),
        wm_role_: new OnceCell(),
        xid_: new OnceCell(),
    };

    private border_size = 0;

    constructor(entity: Entity, window: Meta.Window, window_app: any, ext: Ext) {
        this.window_app = window_app;

        this.entity = entity;
        this.meta = window;
        this.ext = ext;

        this.known_workspace = this.workspace_id();

        // Float fullscreen windows by default, such as Kodi.
        if (this.meta.is_fullscreen()) {
            ext.add_tag(entity, Tags.Floating);
        }

        if (this.may_decorate()) {
            if (!this.is_client_decorated()) {
                if (ext.settings.show_title()) {
                    this.decoration_show(ext);
                } else {
                    this.decoration_hide(ext);
                }
            }
        }

        this.bind_window_events();
        this.bind_hint_events();

        if (this.border) global.window_group.add_child(this.border);

        this.hide_border();
        this.restack();
        this.update_border_layout();

        if (this.meta.get_compositor_private()?.get_stage()) this.on_style_changed();
    }

    activate(move_mouse: boolean = true): void {
        activate(this.ext, move_mouse, this.meta);
    }

    actor_exists(): boolean {
        return !this.destroying && this.meta.get_compositor_private() !== null;
    }

    private bind_window_events() {
        // GNOME Shell shows every window of a workspace when switching to it
        const actor: any = this.meta.get_compositor_private();
        actor?.connect('show', () => {
            if (!this.in_view && !this.sliding) actor.hide();
        });

        this.ext.window_signals
            .get_or(this.entity, () => new Array())
            .push(
                this.meta.connect('size-changed', () => {
                    this.window_changed();
                }),
                this.meta.connect('position-changed', () => {
                    this.window_changed();
                }),
                this.meta.connect('workspace-changed', () => {
                    this.workspace_changed();
                }),
                this.meta.connect('notify::wm-class', () => {
                    this.wm_class_changed();
                }),
                this.meta.connect('raised', () => {
                    this.window_raised();
                }),
            );
    }

    private bind_hint_events() {
        if (!this.border) return;

        let settings = this.ext.settings;
        let change_id = settings.ext.connect('changed', (_, key) => {
            if (this.border) {
                if (key === 'hint-color-rgba') {
                    this.update_hint_colors();
                }
            }
            return false;
        });

        this.border.connect('destroy', () => {
            settings.ext.disconnect(change_id);
        });
        this.border.connect('style-changed', () => {
            this.on_style_changed();
        });

        this.update_hint_colors();
    }

    /**
     * Adjust the colors for:
     * - border hint
     * - overlay
     */
    private update_hint_colors() {
        let settings = this.ext.settings;
        const color_value = settings.hint_color_rgba();

        if (this.ext.overlay) {
            const gdk = new Gdk.RGBA();
            // TODO Probably move overlay color/opacity to prefs.js in future,
            // For now mimic the hint color with lower opacity
            const overlay_alpha = 0.3;
            const orig_overlay = 'rgba(53, 132, 228, 0.3)';
            gdk.parse(color_value);

            if (utils.is_dark(gdk.to_string())) {
                // too dark, use the blue overlay
                gdk.parse(orig_overlay);
            }

            gdk.alpha = overlay_alpha;
            this.ext.overlay.set_style(`background: ${gdk.to_string()}`);
        }

        this.update_border_style();
    }

    cmdline(): string | null {
        let pid = this.meta.get_pid(),
            out = null;
        if (-1 === pid) return out;

        const path = '/proc/' + pid + '/cmdline';
        if (!utils.exists(path)) return out;

        const result = utils.read_to_string(path);
        if (result.kind == 1) {
            out = result.value.trim();
        } else {
            log.error(`failed to fetch cmdline: ${result.value.format()}`);
        }

        return out;
    }

    private decoration(_ext: Ext, callback: (xid: string) => void): void {
        if (this.may_decorate()) {
            const xid = this.xid();
            if (xid) callback(xid);
        }
    }

    decoration_hide(ext: Ext): void {
        if (this.ignore_decoration()) return;

        this.was_hidden = true;

        this.decoration(ext, (xid) => xprop.set_hint(xid, xprop.MOTIF_HINTS, xprop.HIDE_FLAGS));
    }

    decoration_show(ext: Ext): void {
        if (!this.was_hidden) return;

        this.decoration(ext, (xid) => xprop.set_hint(xid, xprop.MOTIF_HINTS, xprop.SHOW_FLAGS));
    }

    icon(_ext: Ext, size: number): any {
        let icon = this.window_app.create_icon_texture(size);

        if (!icon) {
            icon = new St.Icon({
                icon_name: 'applications-other',
                icon_type: St.IconType.FULLCOLOR,
                icon_size: size,
            });
        }

        return icon;
    }

    ignore_decoration(): boolean {
        const name = this.meta.get_wm_class();
        if (name === null) return true;
        return WM_TITLE_BLACKLIST.findIndex((n) => name.startsWith(n)) !== -1;
    }

    is_client_decorated(): boolean {
        // look I guess I'll hack something together in here if at all possible
        // Because Meta.Window.is_client_decorated() was removed in Meta 15, using it breaks the extension in gnome 47 or higher
        //return this.meta.window_type == Meta.WindowType.META_WINDOW_OVERRIDE_OTHER;
        const xid = this.xid();
        const extents = xid ? xprop.get_frame_extents(xid) : false;
        if (!extents) return false;
        return true;
    }

    is_maximized(): boolean {
        return this.meta.maximized_horizontally || this.meta.maximized_vertically;
    }

    /**
     * Window is maximized, 0 gapped or smart gapped
     */
    is_max_screen(): boolean {
        // log.debug(`title: ${this.meta.get_title()}`);
        // log.debug(`max: ${this.is_maximized()}, 0-gap: ${this.ext.settings.gap_inner() === 0}, smart: ${this.smart_gapped}`);
        return this.is_maximized() || this.ext.settings.gap_inner() === 0 || this.smart_gapped;
    }

    is_single_max_screen(): boolean {
        const display = this.meta.get_display();

        if (display) {
            let monitor_count = display.get_n_monitors();
            return (this.is_maximized() || this.smart_gapped) && monitor_count == 1;
        }

        return false;
    }

    is_snap_edge(): boolean {
        return this.meta.maximized_vertically && !this.meta.maximized_horizontally;
    }

    is_tilable(ext: Ext): boolean {
        let tile_checks = () => {
            let wm_class = this.meta.get_wm_class();

            if (wm_class !== null && wm_class.trim().length === 0) {
                wm_class = this.name(ext);
            }

            if (this.is_desktop()) return false;

            if (this.is_splash()) return ext.auto_tiler?.strips != null;

            const role = this.meta.get_role();

            // Quake-style terminals such as Tilix's quake mode.
            if (role === 'quake') return false;

            // Steam loading window is less than 400px wide and 200px tall
            if (this.meta.get_title() === 'Steam') {
                const rect = this.rect();

                const is_dialog = rect.width < 400 && rect.height < 200;
                const is_first_login = rect.width === 432 && rect.height === 438;

                if (is_dialog || is_first_login) return false;
            }

            // Blacklist any windows that happen to leak through our filter
            // Windows that are tagged ForceTile are considered tilable despite exemption
            if (wm_class !== null && ext.conf.window_shall_float(wm_class, this.title())) {
                return ext.contains_tag(this.entity, Tags.ForceTile);
            }

            // Only normal windows will be considered for tiling
            return (
                this.meta.window_type == Meta.WindowType.NORMAL &&
                // Transient windows are most likely dialogs
                !this.is_transient() &&
                // If a window lacks a class, it's probably a web browser dialog
                wm_class !== null
            );
        };

        return !ext.contains_tag(this.entity, Tags.Floating) && tile_checks();
    }

    is_transient(): boolean {
        return this.meta.get_transient_for() !== null;
    }

    may_decorate(): boolean {
        const xid = this.xid();
        return xid ? xprop.may_decorate(xid) : false;
    }

    /** Desktop icons are a maximized window which must remain below all others.
     *
     * It is a normal window on Wayland until the extension it belongs to has recognized it.
     */
    is_desktop(): boolean {
        return (
            this.meta.window_type === Meta.WindowType.DESKTOP ||
            this.meta.get_wm_class()?.startsWith('com.rastersoft.ding') === true
        );
    }

    /** Does not draw a new window until it has the area of its tile */
    conceal_until_placed() {
        const actor: any = this.meta.get_compositor_private();
        if (!actor) return;

        // The opacity is already being animated by GNOME Shell
        actor.set_clip(0, 0, 0, 0);

        let timeout: SignalID | null = null;
        const reveal = () => {
            for (const signal of signals.splice(0)) this.meta.disconnect(signal);
            if (timeout !== null) GLib.source_remove(timeout);
            timeout = null;
            if (this.actor_exists()) actor.remove_clip();
        };

        const check = () => {
            if (this.tile_rect === null || this.rect().eq(this.tile_rect)) reveal();
        };

        const signals: Array<SignalID> = [
            this.meta.connect('size-changed', check),
            this.meta.connect('position-changed', check),
            this.meta.connect('unmanaging', reveal),
        ];

        // It may be unable to have that area
        const frame = actor.connect('first-frame', () => {
            actor.disconnect(frame);
            if (signals.length === 0) return;
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                timeout = null;
                reveal();
                return false;
            });
        });
    }

    /** Records that the window is about to have its own area again */
    leave_tile(rect: Rectangular) {
        this.left_tile = [Rect.Rectangle.from_meta(rect), GLib.get_monotonic_time()];
    }

    /** The area that the window has on its own, even if it has yet to return to it */
    untiled_rect(): Rectangle {
        if (this.left_tile) {
            const [rect, time] = this.left_tile;
            if (GLib.get_monotonic_time() - time < 1000000) return rect.clone();
        }

        return this.rect();
    }

    /** An image of a fixed size, which is shown while an application is loading */
    is_splash(): boolean {
        return this.meta.window_type === Meta.WindowType.SPLASHSCREEN;
    }

    /** Firefox opens this before its actual window */
    is_profile_chooser(): boolean {
        const wm_class = this.meta.get_wm_class();
        return wm_class !== null && /^firefox/i.test(wm_class) && !this.title().includes('Mozilla Firefox');
    }

    /** The smallest size that the window can have */
    min_size(): [number, number] {
        // This is centered on its tile instead
        if (this.is_splash()) return [0, 0];

        const meta: any = this.meta;
        // The profile chooser is smaller than other windows of its class
        const wm_class = this.is_profile_chooser() ? null : this.meta.get_wm_class();
        let [width, height] = [0, 0];

        const [known, min_width, min_height] = meta.get_min_size?.() ?? [false, 0, 0];
        if (known && min_width > 1) {
            [width, height] = [min_width, min_height];

            // Mutter includes the shadows of Wayland windows, although they are not a part of the frame
            if (meta.get_client_type?.() === 0) {
                const [buffer, frame] = [meta.get_buffer_rect(), meta.get_frame_rect()];
                width -= Math.max(0, buffer.width - frame.width);
                height -= Math.max(0, buffer.height - frame.height);
            }

            if (wm_class && !this.awaiting_first_frame) MIN_SIZES.set(wm_class, [width, height]);
        } else if (wm_class && this.awaiting_first_frame) {
            // It has yet to tell, but is likely the same as before
            [width, height] = MIN_SIZES.get(wm_class) ?? [0, 0];
        }

        return [Math.max(width, this.refused_size[0]), Math.max(height, this.refused_size[1])];
    }

    /** Detects a window which stays larger than its tile, without having told its smallest size */
    check_fit() {
        if (this.fit_check !== null) GLib.source_remove(this.fit_check);

        // Applications may be slow to resize
        this.fit_check = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            this.fit_check = null;

            const tile = this.tile_rect;
            if (!tile || !this.actor_exists() || this.is_splash() || this.is_maximized()) return false;
            if (this.meta.is_fullscreen() || this.ext.grab_op !== null) return false;

            const { width, height } = this.rect();
            const [min_width, min_height] = this.min_size();
            const refused: [number, number] = [
                width > tile.width ? width : this.refused_size[0],
                height > tile.height ? height : this.refused_size[1],
            ];

            if (refused[0] > min_width || refused[1] > min_height) {
                this.refused_size = refused;
                this.ext.auto_tiler?.reflow(this.ext, this.entity);
            }

            return false;
        });
    }

    /** Slides the window from one horizontal offset to another */
    slide(from: number, to: number, duration: number) {
        const id = ++this.slide_id;
        this.sliding = true;
        this.ext.hide_all_borders();
        // Replacing a slide stops the previous one, which must not end this one
        strip.slide(this, from, to, duration, () => {
            if (id === this.slide_id) this.finish_slide();
        });
    }

    finish_slide() {
        const actor: any = this.meta.get_compositor_private();
        if (!actor) return;

        if (this.sliding) {
            this.sliding = false;
            actor.remove_transition('translation-x');
            actor.translation_x = 0;
            actor.remove_clip();
            if (this.meta.appears_focused) this.ext.show_border_on_focused();
        }

        if (!this.in_view) {
            actor.hide();
            // Kept below the windows that are in view, for animations and overviews that show hidden windows
            if (this.same_workspace()) (this.meta as any).lower();
        }
    }

    /** Whether the window has a different area than its tile, and has not already refused that tile. */
    needs_reflow(): boolean {
        if (this.tile_rect === null) return true;

        const rect = this.rect();
        if (rect.eq(this.tile_rect)) return false;

        const misfit = `${this.tile_rect.fmt()} ${rect.fmt()}`;
        if (misfit === this.misfit) return false;

        this.misfit = misfit;
        return true;
    }

    move(ext: Ext, rect: Rectangular, on_complete?: () => void) {
        // The tile will be applied when the window is shown
        if (this.awaiting_first_frame) {
            if (on_complete) ext.register_fn(on_complete);
            return;
        }

        if (!this.same_workspace() && this.is_maximized()) {
            return;
        }

        const max_width = ext.settings.max_window_width();
        if (max_width > 0 && rect.width > max_width) {
            rect.x += (rect.width - max_width) / 2;
            rect.width = max_width;
        }

        const clone = Rect.Rectangle.from_meta(rect);
        if (this.is_splash()) {
            const { width, height } = this.rect();
            clone.x += Math.round((clone.width - width) / 2);
            clone.y += Math.round((clone.height - height) / 2);
            clone.width = width;
            clone.height = height;
        }

        const meta = this.meta;
        const actor = meta.get_compositor_private();

        if (actor) {
            // Already there, and not on its way to somewhere else
            if (!this.is_maximized() && this.requested_rect?.eq(clone) && this.rect().eq(clone)) {
                ext.movements.remove(this.entity);
                if (on_complete) ext.register_fn(on_complete);
                return;
            }

            this.hide_border();

            if (this.is_maximized()) {
                meta.unmaximize(Meta.MaximizeFlags.BOTH);
            }
            actor.remove_all_transitions();

            ext.movements.insert(this.entity, clone);

            ext.register({ tag: 2, window: this, kind: { tag: 1 } });
            if (on_complete) ext.register_fn(on_complete);
            if (meta.appears_focused) {
                this.update_border_layout();
                ext.show_border_on_focused();
            }
        }
    }

    name(ext: Ext): string {
        return ext.names.get_or(this.entity, () => 'unknown');
    }

    private on_style_changed() {
        if (!this.border) return;
        this.border_size = this.border.get_theme_node().get_border_width(St.Side.TOP);
    }

    rect(): Rectangle {
        return Rect.Rectangle.from_meta(this.meta.get_frame_rect());
    }

    size_hint(): lib.SizeHint | null {
        return this.extra.normal_hints.get_or_init(() => {
            const xid = this.xid();
            return xid ? xprop.get_size_hints(xid) : null;
        });
    }

    swap(ext: Ext, other: ShellWindow): void {
        let ar = this.rect().clone();
        let br = other.rect().clone();

        other.move(ext, ar);
        this.move(ext, br, () => place_pointer_on(this.ext, this.meta));
    }

    title(): string {
        const title = this.meta.get_title();
        return title ? title : this.name(this.ext);
    }

    wm_role(): string | null {
        return this.extra.wm_role_.get_or_init(() => {
            const xid = this.xid();
            return xid ? xprop.get_window_role(xid) : null;
        });
    }

    workspace_id(): number {
        const workspace = this.meta.get_workspace();
        if (workspace) {
            return workspace.index();
        } else {
            this.meta.change_workspace_by_index(0, false);
            return 0;
        }
    }

    xid(): string | null {
        return this.extra.xid_.get_or_init(() => {
            if (utils.is_wayland()) return null;
            return xprop.get_xid(this.meta);
        });
    }

    show_border() {
        if (!this.border || !this.ext.settings.active_hint()) return;

        this.restack();
        this.update_border_style();
        if (this.ext.settings.active_hint()) {
            let border = this.border;

            const permitted = () => {
                return (
                    this.actor_exists() &&
                    this.ext.focus_window() == this &&
                    this.in_view &&
                    !this.sliding &&
                    !this.is_splash() &&
                    !this.meta.is_fullscreen() &&
                    (!this.is_single_max_screen() || this.is_snap_edge()) &&
                    !this.meta.minimized
                );
            };

            if (permitted()) {
                if (this.meta.appears_focused) {
                    border.show();

                    // Focus will be re-applied to fix windows moving across workspaces
                    let applications = 0;

                    // Ensure that the border is shown
                    if (ACTIVE_HINT_SHOW_ID !== null) GLib.source_remove(ACTIVE_HINT_SHOW_ID);
                    ACTIVE_HINT_SHOW_ID = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
                        if (applications > 4 || !permitted()) {
                            ACTIVE_HINT_SHOW_ID = null;
                            return GLib.SOURCE_REMOVE;
                        }

                        applications += 1;
                        border.show();
                        return GLib.SOURCE_CONTINUE;
                    });
                }
            }
        }
    }

    same_workspace() {
        const workspace = this.meta.get_workspace();
        if (workspace) {
            let workspace_id = workspace.index();
            return workspace_id === global.workspace_manager.get_active_workspace_index();
        }
        return false;
    }

    same_monitor() {
        return this.meta.get_monitor() === global.display.get_current_monitor();
    }

    /**
     * Sort the window group/always top group with each window border
     * @param updateState NORMAL, RAISED, WORKSPACE_CHANGED
     */
    restack(updateState: RESTACK_STATE = RESTACK_STATE.NORMAL) {
        // Only borders are restacked
        if (!this.ext.settings.active_hint()) {
            this.hide_border();
            return;
        }

        this.update_border_layout();
        if (this.meta.is_fullscreen() || (this.is_single_max_screen() && !this.is_snap_edge()) || this.meta.minimized) {
            this.hide_border();
        }

        let restackSpeed = RESTACK_SPEED.NORMAL;

        switch (updateState) {
            case RESTACK_STATE.NORMAL:
                restackSpeed = RESTACK_SPEED.NORMAL;
                break;
            case RESTACK_STATE.RAISED:
                restackSpeed = RESTACK_SPEED.RAISED;
                break;
            case RESTACK_STATE.WORKSPACE_CHANGED:
                restackSpeed = RESTACK_SPEED.WORKSPACE_CHANGED;
                break;
        }

        let restacks = 0;

        const action = () => {
            const count = restacks;
            restacks += 1;

            if (!this.actor_exists && count === 0) return true;

            if (count === 3) {
                if (SCHEDULED_RESTACK !== null) GLib.source_remove(SCHEDULED_RESTACK);
                SCHEDULED_RESTACK = null;
            }

            const border = this.border;
            const actor = this.meta.get_compositor_private();
            const win_group = global.window_group;

            if (actor && border && win_group) {
                this.update_border_layout();
                // move the border above the window group first
                win_group.set_child_above_sibling(border, null);

                if (this.always_top_windows.length > 0) {
                    // honor the always-top windows
                    for (const above_actor of this.always_top_windows) {
                        if (actor != above_actor) {
                            if (border.get_parent() === above_actor.get_parent()) {
                                win_group.set_child_below_sibling(border, above_actor);
                            }
                        }
                    }

                    // Move the border above the current window actor
                    if (border.get_parent() === actor.get_parent()) {
                        win_group.set_child_above_sibling(border, actor);
                    }
                }

                // Honor transient windows
                for (const window of this.ext.windows.values()) {
                    const parent = window.meta.get_transient_for();
                    const window_actor = window.meta.get_compositor_private();
                    if (!parent || !window_actor) continue;
                    const parent_actor = parent.get_compositor_private();
                    if (!parent_actor && parent_actor !== actor) continue;
                    win_group.set_child_below_sibling(border, window_actor);
                }
            }

            return true;
        };

        if (SCHEDULED_RESTACK !== null) GLib.source_remove(SCHEDULED_RESTACK);
        SCHEDULED_RESTACK = GLib.timeout_add(GLib.PRIORITY_LOW, restackSpeed, action);
    }

    get always_top_windows(): Clutter.Actor[] {
        let above_windows: Clutter.Actor[] = new Array();

        for (const actor of global.get_window_actors()) {
            if (actor && actor.get_meta_window() && actor.get_meta_window().is_above()) above_windows.push(actor);
        }

        return above_windows;
    }

    hide_border() {
        let b = this.border;
        if (b) b.hide();
    }

    update_border_layout() {
        let { x, y, width, height } = this.meta.get_frame_rect();

        const border = this.border;
        let borderSize = this.border_size;

        if (border) {
            if (!(this.is_max_screen() || this.is_snap_edge())) {
                border.remove_style_class_name('pop-shell-border-maximize');
            } else {
                borderSize = 0;
                border.add_style_class_name('pop-shell-border-maximize');
            }

            const stack_number = this.stack;
            let dimensions = null;

            if (stack_number !== null) {
                const stack = this.ext.auto_tiler?.forest.stacks.get(stack_number);
                if (stack) {
                    let stack_tab_height = stack.tabs_height;

                    if (borderSize === 0 || this.grab) {
                        // not in max screen state
                        stack_tab_height = 0;
                    }

                    dimensions = [
                        x - borderSize,
                        y - stack_tab_height - borderSize,
                        width + 2 * borderSize,
                        height + stack_tab_height + 2 * borderSize,
                    ];
                }
            } else {
                dimensions = [x - borderSize, y - borderSize, width + 2 * borderSize, height + 2 * borderSize];
            }

            if (dimensions) {
                [x, y, width, height] = dimensions;

                const workspace = this.meta.get_workspace();

                if (workspace === null) return;

                const screen = workspace.get_work_area_for_monitor(this.meta.get_monitor());

                if (screen) {
                    width = Math.min(width, screen.x + screen.width);
                    height = Math.min(height, screen.y + screen.height);
                }

                border.set_position(x, y);
                border.set_size(width, height);
            }
        }
    }

    update_border_style() {
        const { settings } = this.ext;
        const color_value = settings.hint_color_rgba();
        const radius_value = settings.active_hint_border_radius();
        if (this.border) {
            this.border.set_style(`border-color: ${color_value}; border-radius: ${radius_value}px;`);
        }
    }

    private wm_class_changed() {
        if (this.is_tilable(this.ext)) {
            if (!this.ext.size_signals.contains(this.entity)) this.ext.connect_window(this);

            // Tiling it again would only rearrange the windows around it
            if (this.ext.auto_tiler?.attached.contains(this.entity)) return;

            // Will be tiled by its initial configuration
            if (this.ext.awaiting_configure.has(this.meta)) return;

            if (!this.meta.minimized) {
                this.ext.auto_tiler?.auto_tile(this.ext, this, this.ext.init);
            }
        }
    }

    private window_changed() {
        if (!this.ext.settings.active_hint()) return;

        this.update_border_layout();

        // The size changes many times during a resize, but that alone does not affect which border is shown
        const max_screen = this.is_max_screen() || this.meta.is_fullscreen();
        const border_missing = this.meta.appears_focused && !this.border?.visible;
        if (max_screen === this.was_max_screen && !border_missing) return;

        this.was_max_screen = max_screen;
        this.ext.show_border_on_focused();
    }

    private window_raised() {
        this.restack(RESTACK_STATE.RAISED);
        this.ext.show_border_on_focused();
    }

    private workspace_changed() {
        this.restack(RESTACK_STATE.WORKSPACE_CHANGED);
    }
}

/// Activates a window, and moves the mouse point.
export function activate(ext: Ext, move_mouse: boolean, win: Meta.Window) {
    try {
        // Return if window was destroyed.
        if (!win.get_compositor_private()) return;

        // Return if window is being destroyed.
        if (ext.get_window(win)?.destroying) return;

        // Return if window has override-redirect set.
        if (win.is_override_redirect()) return;

        const workspace = win.get_workspace();
        if (!workspace) return;

        scheduler.setForeground(win);

        win.unminimize();
        workspace.activate_with_focus(win, global.get_current_time());
        win.raise();

        const pointer_placement_permitted =
            move_mouse &&
            Main.modalCount === 0 &&
            ext.settings.mouse_cursor_follows_active_window() &&
            !pointer_already_on_window(win) &&
            pointer_in_work_area();

        if (pointer_placement_permitted) {
            place_pointer_on(ext, win);
        }
    } catch (error) {
        log.error(`failed to activate window: ${error}`);
    }
}

function pointer_in_work_area(): boolean {
    const cursor = lib.cursor_rect();
    const indice = global.display.get_current_monitor();
    const mon = global.display.get_workspace_manager().get_active_workspace().get_work_area_for_monitor(indice);

    return mon ? cursor.intersects(mon) : false;
}

function place_pointer_on(ext: Ext, win: Meta.Window) {
    const rect = win.get_frame_rect();
    let x = rect.x;
    let y = rect.y;

    let key = Object.keys(focus.FocusPosition)[ext.settings.mouse_cursor_focus_location()];
    let pointer_position_ = focus.FocusPosition[key as keyof typeof focus.FocusPosition];

    switch (pointer_position_) {
        case focus.FocusPosition.TopLeft:
            x += 8;
            y += 8;
            break;
        case focus.FocusPosition.BottomLeft:
            x += 8;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.TopRight:
            x += rect.width - 16;
            y += 8;
            break;
        case focus.FocusPosition.BottomRight:
            x += rect.width - 16;
            y += rect.height - 16;
            break;
        case focus.FocusPosition.Center:
            x += rect.width / 2 + 8;
            y += rect.height / 2 + 8;
            break;
        default:
            x += 8;
            y += 8;
    }

    global.stage.get_context().get_backend().get_default_seat().warp_pointer(x, y);
}

function pointer_already_on_window(meta: Meta.Window): boolean {
    const cursor = lib.cursor_rect();

    return cursor.intersects(meta.get_frame_rect());
}
