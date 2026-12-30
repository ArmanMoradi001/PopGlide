import * as Lib from './lib.js';
import * as Node from './node.js';
import * as Rect from './rectangle.js';
import { TAB_HEIGHT } from './stack.js';

import type { AutoTiler } from './auto_tiler.js';
import type { Entity } from './ecs.js';
import type { Ext } from './extension.js';
import type { Fork } from './fork.js';
import type { ShellWindow } from './window.js';

import Clutter from 'gi://Clutter';

/** Number of columns which fit on a display */
const VISIBLE = 2;

const SLIDE_MS = 200;

type Id = [number, number];

/** A row of columns on one monitor + workspace, of which two are in view at a time.
 *
 * Each column is a toplevel fork. Even columns have one tile, and odd columns have up to three:
 *
 *     +-------+-------+ +-------+-------+
 *     |       |   1   | |       |   5   |
 *     |   0   +---+---+ |   4   +---+---+
 *     |       | 2 | 3 | |       | 6 | 7 |
 *     +-------+---+---+ +-------+---+---+
 *
 * If windows require more space than a column has, the last of them begin the next column instead.
 *
 * The forks are the only record of which tiles exist, and in which order.
 */
interface Strip {
    id: Id;
    columns: Array<Entity>;
    /** Index of the first column in view */
    scroll: number;
}

export class Strips {
    private tiler: AutoTiler;
    private strips: Map<string, Strip> = new Map();

    constructor(tiler: AutoTiler) {
        this.tiler = tiler;
    }

    /** Finds the strip that a tiled window is on */
    find(window: Entity): Strip | null {
        const fork = this.tiler.get_parent_fork(window);
        return fork ? this.find_by_fork(fork) : null;
    }

    find_by_fork(fork: Fork): Strip | null {
        return this.strips.get(`${[fork.monitor, fork.workspace]}`) ?? null;
    }

    /** Adds a window behind another tile, or to the end of the strip */
    insert(ext: Ext, win: ShellWindow, id: Id, after: Entity | null = null) {
        let strip = this.strips.get(`${id}`);
        if (!strip) {
            strip = { id: [id[0], id[1]], columns: [], scroll: 0 };
            this.strips.set(`${id}`, strip);
        }

        const tiles = this.tiles(strip);
        const tile = Node.Node.window(win.entity);
        const placeholder = after ? -1 : tiles.findIndex((tile) => this.is_placeholder(ext, tile, win));

        if (placeholder === -1) {
            const position = after ? this.position(tiles, after) : -1;
            tiles.splice(position === -1 ? tiles.length : position + 1, 0, tile);
        } else {
            // A splash screen stays where it is until it closes, and others move out of the way
            const splash = this.window_of(ext, tiles[placeholder]);
            tiles.splice(placeholder, splash?.is_splash() ? 1 : 0, tile);
            if (splash?.is_splash()) {
                this.tiler.attached.remove(splash.entity);
                splash.tile_rect = null;
            }
        }

        this.rebuild(ext, strip, tiles);
        this.scroll_to(strip, win.entity);
        this.layout(ext, strip);
    }

    /** Whether a tile belongs to a window which is about to be succeeded by a new window */
    private is_placeholder(ext: Ext, tile: Node.Node, win: ShellWindow): boolean {
        if (tile.inner.kind !== 2 || !win.awaiting_first_frame) return false;

        const other = ext.windows.get(tile.inner.entity);
        if (!other || other === win) return false;

        return other.is_splash() || (other.is_profile_chooser() && other.meta.get_wm_class() === win.meta.get_wm_class());
    }

    /** Removes a window. The tiles after it move forward to fill the gap. */
    remove(ext: Ext, window: Entity) {
        const strip = this.find(window);
        if (!strip) return;

        const forest = this.tiler.forest;
        const tiles = this.tiles(strip);
        const position = this.position(tiles, window);

        if (position !== -1) {
            const inner = tiles[position].inner;
            if (inner.kind === 3 && inner.entities.length > 1) {
                Node.stack_remove(forest, inner, window);
            } else {
                if (inner.kind === 3) forest.stacks.remove(inner.idx)?.destroy();
                tiles.splice(position, 1);
            }
        }

        this.tiler.attached.remove(window);

        const win = ext.windows.get(window);
        if (win) {
            win.stack = null;
            this.set_in_view(win, true);
        }

        forest.on_detach(window);

        this.rebuild(ext, strip, tiles);

        if (tiles.length === 0) {
            this.strips.delete(`${strip.id}`);
        } else {
            // It may have moved to another column
            const focused = ext.focus_window();
            if (focused) this.scroll_to(strip, focused.entity);
            this.layout(ext, strip);
        }
    }

    /** Moves a window out of its stack, to the tile before or after it */
    unstack(ext: Ext, win: ShellWindow, before: boolean) {
        const strip = this.find(win.entity);
        if (!strip) return;

        const tiles = this.tiles(strip);
        const position = this.position(tiles, win.entity);
        const inner = tiles[position]?.inner;
        if (inner?.kind !== 3 || inner.entities.length < 2) return;

        Node.stack_remove(this.tiler.forest, inner, win.entity);
        win.stack = null;
        tiles.splice(before ? position : position + 1, 0, Node.Node.window(win.entity));

        this.rebuild(ext, strip, tiles);
        this.scroll_to(strip, win.entity);
        this.layout(ext, strip);
    }

    /** Scrolls to a window if it is out of view */
    reveal(ext: Ext, window: Entity) {
        const strip = this.find(window);
        if (strip && this.scroll_to(strip, window)) this.layout(ext, strip);
    }

    /** Finds the window to the left or right, which may be out of view.
     *
     * Returns null at the ends of the strip, or undefined if the window is not on a strip.
     */
    neighbor(ext: Ext, window: Entity, direction: -1 | 1): ShellWindow | null | undefined {
        const strip = this.find(window);
        if (!strip) return undefined;

        const column = this.column_of(strip, window);
        if (column === -1) return undefined;

        const tiles = this.column_tiles(strip.columns[column]);
        const row = this.position(tiles, window);

        // The first tile of a column is above the others, which are beside each other
        let next: Node.Node | undefined = row > 0 && row + direction > 0 ? tiles[row + direction] : undefined;
        if (!next && strip.columns[column + direction]) {
            next = this.column_tiles(strip.columns[column + direction])[0];
        }

        return next ? this.window_of(ext, next) : null;
    }

    layout_all(ext: Ext) {
        for (const strip of this.strips.values()) this.layout(ext, strip);
    }

    /** Moves the windows of monitors which no longer exist to the primary monitor */
    on_monitors_changed(ext: Ext) {
        const monitors = global.display.get_n_monitors();
        const primary = global.display.get_primary_monitor();

        for (const [key, strip] of [...this.strips]) {
            if (strip.id[0] < monitors) continue;

            const id: Id = [primary, strip.id[1]];
            const target = this.strips.get(`${id}`) ?? { id, columns: [], scroll: 0 };
            const tiles = [...this.tiles(target), ...this.tiles(strip)];

            for (const column of strip.columns) this.delete_column(column);
            this.strips.delete(key);

            this.strips.set(`${id}`, target);
            this.rebuild(ext, target, tiles);
        }

        this.layout_all(ext);
    }

    /** Updates workspace indexes after workspaces were added, removed, or moved */
    on_workspaces_changed() {
        const strips = [...this.strips.values()];
        this.strips.clear();

        for (const strip of strips) {
            const fork = strip.columns.length > 0 ? this.tiler.forest.forks.get(strip.columns[0]) : null;
            if (!fork) continue;
            strip.id = [fork.monitor, fork.workspace];
            this.strips.set(`${strip.id}`, strip);
        }
    }

    /** Shows every window that was out of view */
    destroy(ext: Ext) {
        this.strips.clear();
        for (const win of ext.windows.values()) this.set_in_view(win, true);
    }

    /** Assigns the area of each column, and then moves, shows, and hides windows accordingly */
    layout(ext: Ext, strip: Strip) {
        // Windows of a disconnected display are moved shortly after
        if (strip.columns.length === 0 || strip.id[0] >= global.display.get_n_monitors()) return;

        this.repack(ext, strip);

        const forest = this.tiler.forest;
        const count = strip.columns.length;

        strip.scroll = Math.max(0, Math.min(strip.scroll, count - VISIBLE));

        const only = forest.forks.get(strip.columns[0]);
        const smart_gapped = ext.settings.smart_gaps() && count === 1 && only?.right === null;

        const [area, width] = this.dimensions(ext, strip.id[0], !smart_gapped);
        const left = new Rect.Rectangle([area.x, area.y, width, area.height]);
        const right = new Rect.Rectangle([area.x + area.width - width, area.y, width, area.height]);

        // Columns that are out of view keep their size, so that they do not have to be resized to be shown.
        // They are not moved off the display, because there may be another one beside it.
        for (const [i, entity] of strip.columns.entries()) {
            const fork = forest.forks.get(entity);
            if (!fork) continue;

            const slot = count === 1 ? area : i <= strip.scroll ? left : right;
            fork.smart_gapped = smart_gapped;
            fork.set_area(slot.clone());
            fork.length_left = Math.round(fork.prev_ratio * fork.length());
            this.set_min_lengths(ext, fork);
            forest.measure(ext, fork, fork.area);
        }

        const before = new Map<ShellWindow, [number, boolean]>();
        for (const win of this.windows(ext, strip)) {
            win.smart_gapped = smart_gapped;
            before.set(win, [win.rect().x, win.in_view]);
        }

        // A window which keeps its size can be moved immediately, without waiting for its application
        for (const [entity, { rect }] of forest.requested) {
            const win = ext.windows.get(entity);
            if (!win || win.awaiting_first_frame || win.is_maximized() || win.meta.is_fullscreen()) continue;

            const { width, height } = win.rect();
            if (!win.actor_exists() || width !== rect.width || height !== rect.height) continue;

            win.tile_rect = Rect.Rectangle.from_meta(rect);
            win.requested_rect = Rect.Rectangle.from_meta(rect);
            win.meta.move_frame(true, rect.x, rect.y);
        }

        forest.arrange(ext, strip.id[1]);

        this.update_view(ext, strip, before, right.x - left.x);
    }

    /** Rebuilds the columns if the sizes that windows require have changed since */
    private repack(ext: Ext, strip: Strip) {
        const tiles = this.tiles(strip);
        const columns = this.pack(ext, strip, tiles);
        const unchanged =
            columns.length === strip.columns.length &&
            columns.every((column, i) => column.length === this.column_tiles(strip.columns[i]).length);
        if (unchanged) return;

        this.rebuild(ext, strip, tiles);

        const focused = ext.focus_window();
        if (focused) this.scroll_to(strip, focused.entity);
    }

    /** Shows the columns which are in view, and hides the others */
    private update_view(ext: Ext, strip: Strip, before: Map<ShellWindow, [number, boolean]>, step: number) {
        const visible_changed = [...before].some(([win, [, in_view]]) => {
            const column = this.column_of(strip, win.entity);
            return in_view !== this.column_in_view(strip, column);
        });

        // Direction in which the contents move, judged by a window that has been moved from one side to the other
        let direction = 0;
        if (visible_changed && !ext.arranging) {
            for (const [win, [x, in_view]] of before) {
                const column = this.column_of(strip, win.entity);
                const now = this.column_in_view(strip, column);
                if (in_view && !now) direction = column < strip.scroll ? -1 : 1;
                else if (!in_view && now && direction === 0) direction = win.rect().x > x ? 1 : -1;
                if (in_view && !now) break;
            }
        }

        for (const [win, [x, was_in_view]] of before) {
            const now = this.column_in_view(strip, this.column_of(strip, win.entity));
            const slides = direction !== 0 && win.same_workspace() && !win.awaiting_first_frame && !win.is_maximized();

            if (now) {
                this.set_in_view(win, true);
                if (slides) win.slide(was_in_view ? x - win.rect().x : -direction * step, 0, SLIDE_MS);
            } else if (was_in_view) {
                if (slides) {
                    win.in_view = false;
                    win.slide(0, direction * step, SLIDE_MS);
                } else {
                    this.set_in_view(win, false);
                }
            }
        }

        for (const tile of this.tiles(strip)) {
            if (tile.inner.kind === 3) this.tiler.forest.stacks.get(tile.inner.idx)?.restack();
        }
    }

    private set_in_view(win: ShellWindow, in_view: boolean) {
        const changed = win.in_view !== in_view;
        win.in_view = in_view;
        if (!in_view) {
            win.finish_slide();
        } else if (changed && win.stack === null && win.same_workspace() && !win.meta.minimized) {
            win.finish_slide();
            win.meta.get_compositor_private()?.show();
        }
    }

    /** Applies the sizes that windows require to the forks of a column */
    private set_min_lengths(ext: Ext, column: Fork) {
        const [top, ...row] = this.column_tiles(column.entity).map((tile) => this.min_size(ext, tile));

        column.min_lengths = row.length > 0 ? [top[1], Math.max(...row.map(([, height]) => height))] : [0, 0];

        const inner = column.right?.inner;
        const fork = inner?.kind === 1 ? this.tiler.forest.forks.get(inner.entity) : null;
        if (fork) fork.min_lengths = [row[0][0], row[1][0]];
    }

    /** The smallest size of a tile beside another one, including its half of the gap between them */
    private min_size(ext: Ext, tile: Node.Node): [number, number] {
        const is_stack = tile.inner.kind === 3;
        const entities = tile.inner.kind === 3 ? tile.inner.entities : [tile.inner.entity];

        let [width, height] = [0, 0];
        for (const entity of entities) {
            const min = ext.windows.get(entity)?.min_size();
            if (min) [width, height] = [Math.max(width, min[0]), Math.max(height, min[1])];
        }

        if (is_stack) height += TAB_HEIGHT * ext.dpi;
        return [width + ext.gap_inner_half, height + ext.gap_inner_half];
    }

    /** Area that columns are placed in, and the width of one column */
    private dimensions(ext: Ext, monitor: number, gaps: boolean): [Rect.Rectangle, number] {
        const area = ext.monitor_work_area(monitor);
        if (gaps) {
            area.x += ext.gap_outer;
            area.y += ext.gap_outer;
            area.width -= ext.gap_outer * 2;
            area.height -= ext.gap_outer * 2;
        }

        return [area, Math.floor(area.width / 2) - ext.gap_inner_half];
    }

    /** Divides tiles into columns. A tile which does not fit beside the others begins the next column. */
    private pack(ext: Ext, strip: Strip, tiles: Array<Node.Node>): Array<Array<Node.Node>> {
        const [area, width] = this.dimensions(ext, strip.id[0], true);
        const columns: Array<Array<Node.Node>> = [];

        for (let i = 0; i < tiles.length; ) {
            const column = [tiles[i]];

            if (columns.length % 2 === 1) {
                const [top, second, third] = tiles.slice(i, i + 3).map((tile) => this.min_size(ext, tile));
                if (second && top[1] + second[1] <= area.height) {
                    column.push(tiles[i + 1]);
                    if (third && top[1] + third[1] <= area.height && second[0] + third[0] <= width) {
                        column.push(tiles[i + 2]);
                    }
                }
            }

            i += column.length;
            columns.push(column);
        }

        return columns;
    }

    /** Divides tiles into columns, and replaces the forks with new ones */
    private rebuild(ext: Ext, strip: Strip, tiles: Array<Node.Node>) {
        const forest = this.tiler.forest;

        // Sizes that were chosen by the user are kept
        const ratios = strip.columns.map((entity): [number, number] => {
            const fork = forest.forks.get(entity);
            const row = fork?.right?.inner.kind === 1 ? forest.forks.get(fork.right.inner.entity) : null;
            return [fork?.right ? fork.prev_ratio : 0.5, row ? row.length_left / row.length() : 0.5];
        });

        for (const column of strip.columns.splice(0)) this.delete_column(column);

        const [monitor, workspace] = strip.id;
        // Only the proportions matter until the area is assigned
        const area = () => new Rect.Rectangle([0, 0, 1000, 1000]);

        for (const [index, column] of this.pack(ext, strip, tiles).entries()) {
            const [ratio, row_ratio] = ratios[index] ?? [0.5, 0.5];

            const [entity, fork] = forest.create_fork(column[0], null, area(), workspace, monitor);
            fork.orientation = Lib.Orientation.VERTICAL;
            fork.prev_ratio = ratio;
            forest.string_reps.with(entity, (sid) => {
                fork.set_toplevel(forest, entity, sid, [monitor, workspace]);
            });

            if (column.length === 2) {
                fork.right = column[1];
            } else if (column.length === 3) {
                const [row_entity, row] = forest.create_fork(column[1], column[2], area(), workspace, monitor);
                row.orientation = Lib.Orientation.HORIZONTAL;
                row.length_left = row_ratio * row.length();
                fork.right = Node.Node.fork(row_entity);
                forest.parents.insert(row_entity, entity);
                this.attach(row_entity, column[1]);
                this.attach(row_entity, column[2]);
            }

            this.attach(entity, column[0]);
            if (column.length === 2) this.attach(entity, column[1]);

            strip.columns.push(entity);
        }
    }

    private attach(fork: Entity, tile: Node.Node) {
        const entities = tile.inner.kind === 3 ? tile.inner.entities : [tile.inner.entity];
        for (const entity of entities) this.tiler.forest.on_attach(fork, entity);
    }

    private delete_column(entity: Entity) {
        const forest = this.tiler.forest;
        const fork = forest.forks.get(entity);
        if (fork?.right?.inner.kind === 1) forest.delete_entity(fork.right.inner.entity);
        forest.delete_entity(entity);
    }

    /** Changes the scroll position so that a window will be in view, and returns true if it changed */
    private scroll_to(strip: Strip, window: Entity): boolean {
        const column = this.column_of(strip, window);
        if (column === -1 || this.column_in_view(strip, column)) return false;

        strip.scroll = column < strip.scroll ? column : column - VISIBLE + 1;
        return true;
    }

    private column_in_view(strip: Strip, column: number): boolean {
        return column >= strip.scroll && column < strip.scroll + VISIBLE;
    }

    private column_of(strip: Strip, window: Entity): number {
        return strip.columns.findIndex((column) => this.position(this.column_tiles(column), window) !== -1);
    }

    private position(tiles: Array<Node.Node>, window: Entity): number {
        return tiles.findIndex((tile) => tile.is_window(window) || tile.is_in_stack(window));
    }

    private tiles(strip: Strip): Array<Node.Node> {
        return strip.columns.flatMap((column) => this.column_tiles(column));
    }

    private column_tiles(entity: Entity): Array<Node.Node> {
        const fork = this.tiler.forest.forks.get(entity);
        if (!fork) return [];

        const branch = (tile: Node.Node | null): Array<Node.Node> =>
            tile === null ? [] : tile.inner.kind === 1 ? this.column_tiles(tile.inner.entity) : [tile];

        return [...branch(fork.left), ...branch(fork.right)];
    }

    private window_of(ext: Ext, tile: Node.Node): ShellWindow | null {
        const inner = tile.inner;
        if (inner.kind !== 3) return ext.windows.get(inner.entity);

        const stack = this.tiler.forest.stacks.get(inner.idx);
        return ext.windows.get(stack ? stack.active : inner.entities[0]);
    }

    private *windows(ext: Ext, strip: Strip): IterableIterator<ShellWindow> {
        for (const { inner } of this.tiles(strip)) {
            for (const entity of inner.kind === 3 ? inner.entities : [inner.entity]) {
                const win = ext.windows.get(entity);
                if (win && win.actor_exists()) yield win;
            }
        }
    }
}

/** Slides the contents of a window horizontally, without drawing on the displays beside its own */
export function slide(win: ShellWindow, from: number, to: number, duration: number, on_done: () => void) {
    const actor: any = win.meta.get_compositor_private();
    const monitor = global.display.get_monitor_geometry(win.meta.get_monitor());
    if (!actor || !monitor) return on_done();

    actor.remove_transition('translation-x');

    const clip = () => {
        const x = actor.x + actor.translation_x;
        const start = Math.max(0, monitor.x - x);
        const end = Math.min(actor.width, monitor.x + monitor.width - x);
        actor.set_clip(start, 0, Math.max(0, end - start), actor.height);
    };

    actor.translation_x = from;
    clip();
    actor.ease({
        translation_x: to,
        duration,
        mode: (Clutter as any).AnimationMode.EASE_OUT_QUAD,
        onStopped: on_done,
    });
    // The offset is updated by the default handler of this signal
    actor.get_transition('translation-x')?.connect_after('new-frame', clip);
}
