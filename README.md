# PopGlide

A GNOME Shell extension built on the [Pop Shell](https://github.com/pop-os/shell) codebase, reshaped into a Hyprland-like, keyboard-driven workflow. Windows are tiled in columns that scroll sideways, so a workspace never runs out of room.

![GNOME Shell 50](https://img.shields.io/badge/GNOME%20Shell-50-4a86cf)
![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)

```
      on screen                   scroll right →
┌─────────┬─────────┐       ┌─────────┬─────────┐
│         │    2    │       │         │    6    │
│    1    ├────┬────┤       │    5    ├────┬────┤
│         │ 3  │ 4  │       │         │ 7  │ 8  │
└─────────┴────┴────┘       └─────────┴────┴────┘
```

**[Read the user guide](docs/GUIDE.md)** for all shortcuts, settings and troubleshooting.

> PopGlide is an independent project derived from Pop Shell's code, not a fork that tracks upstream changes. It is not affiliated with or supported by System76.

## Why

Tiling extensions usually keep splitting the screen until every window is too small to use. PopGlide shows up to four tiled windows at a time and scrolls to the rest, while you keep the GNOME desktop you already have: its panel, overview, settings and extensions.

## Features

- **Scrolling columns.** The fifth window opens in a new column to the right, in the same workspace, and the view slides to it.
- **Fits your applications.** Tiles respect the smallest size of each application. A window that does not fit beside the others gets the next column.
- **Clean startup.** On GNOME 50, windows have the right size from their first frame. Splash screens are shown in the tile where the application will open.
- **Keyboard first.** Focus, move, resize, swap and stack windows without the mouse.
- **Mouse friendly.** Focus follows the pointer, and dragging one window onto another swaps them.
- **Multiple monitors.** Each monitor scrolls on its own. If one is unplugged, its windows move to the primary monitor.
- **Nine workspaces**, on `Super` + `1` to `9`.
- **Reversible.** `Super` + `Y` switches between scrolling columns and your original desktop, including its settings, shortcuts and built-in tiling.

### Essential shortcuts

| Shortcut | Action |
| --- | --- |
| `Super` + arrows | Move focus, and scroll |
| `Super` + `Enter` | Move and resize with the keyboard |
| `Super` + `Q` | Close the window |
| `Super` + `M` | Maximize |
| `Super` + `G` | Float or tile |
| `Super` + `W` | Stack windows as tabs |
| `Super` + `1` to `9` | Go to a workspace |
| `Super` + `Shift` + `1` to `9` | Move the window to a workspace |
| `Super` + `Y` | Turn tiling on or off |

## Compatibility

Developed and tested on **GNOME Shell 50** with Wayland, on Ubuntu 26.04. The extension metadata also allows GNOME 45 to 49, as in Pop Shell, but PopGlide has not been tested on them.

## Installation

You need `git`, GNU Make and TypeScript (`npm install -g typescript`).

```sh
git clone https://github.com/ArmanMoradi001/PopGlide.git
cd PopGlide
make all
make install
```

Log out and back in so that GNOME finds the extension, and then enable it:

```sh
gnome-extensions enable pop-shell@system76.com
```

Press `Super` + `Y` to turn tiling on.

- PopGlide keeps the `pop-shell@system76.com` extension ID, so it replaces an existing installation of Pop Shell for your user.
- Ubuntu's Tiling Assistant is paused while tiling is on, and started again when you turn it off. Disable any other tiling extension first.
- Do not use `make local-install` from the original instructions. It permanently changes your GNOME shortcuts, which PopGlide does not need.

### Uninstall

Disable the extension first, so that your settings and the original tiling are restored:

```sh
gnome-extensions disable pop-shell@system76.com
make uninstall
```

## Performance

The extension runs inside GNOME Shell and has no background process of its own. Measured on GNOME 50 as the average of three runs, in a headless session with small test windows:

| GNOME Shell | Without | With | Difference |
| --- | --- | --- | --- |
| Memory, no windows | 100 MB | 103 MB | +3 MB |
| Memory, six windows | 106 MB | 120 MB | +14 MB |
| CPU time to open six windows | 0.32 s | 0.47 s | +0.15 s |
| CPU while idle, six windows | 0.3 % | 0.5 % | +0.2 % |

CPU use is relative to one core.

## What is different from Pop Shell

PopGlide started from Pop Shell's codebase, but its layout, GNOME integration and behavior have changed substantially. The extension ID, settings schema, config directory and log prefix still carry the Pop Shell name from that origin.

| | Pop Shell | PopGlide |
| --- | --- | --- |
| Layout | Splits the focused window | Scrolling columns; the original layout is optional |
| New windows | Tiled after they are shown | Tiled before they are shown, on GNOME 50 |
| GNOME settings | Changed permanently by a script | Changed while tiling is on, then restored |
| With tiling off | Keeps its own shortcuts | Your original desktop and its tiling |
| Workspaces | Up to you | Nine, with direct shortcuts |
| Minimizing | Allowed | Disabled for tiled windows |

It also fixes desktop icons covering other windows and blocking the mouse on Wayland, overlapping tiles, and maximized applications jumping into place.

### Known limitations

- Columns are fixed at half the screen. Windows within a column can be resized, but the divider between columns cannot be moved.
- An application that needs more than half the screen will overlap its neighbor.
- The launcher requires [pop-launcher](https://github.com/pop-os/launcher), which is not included.

## Development

The extension is written in TypeScript.

| Command | Action |
| --- | --- |
| `make all` | Type-check and build into `_build` |
| `make install` | Install the build for the current user |
| `make listen` | Follow the log of GNOME Shell |

On Wayland, log out and back in to load a new build.

| File | Purpose |
| --- | --- |
| `src/strip.ts` | Scrolling columns: order, sizes, scrolling and animation |
| `src/auto_tiler.ts` | Adds, removes and moves tiled windows |
| `src/forest.ts`, `src/fork.ts` | Tile trees |
| `src/window.ts` | A single window: size limits, borders and special cases |
| `src/desktop_mode.ts` | Switches GNOME settings and other tiling extensions |
| `src/extension.ts` | Entry point and GNOME Shell events |

Bug reports are most useful with your GNOME version, the applications involved, and any errors from the log.

## Credits

PopGlide is developed and maintained by [Arman Moradi](https://github.com/ArmanMoradi001) at [github.com/ArmanMoradi001/PopGlide](https://github.com/ArmanMoradi001/PopGlide). It is built on the [Pop Shell](https://github.com/pop-os/shell) codebase by [System76](https://system76.com) and its contributors, and remains licensed under the GPL-3.0. Its scrolling layout and desktop behavior are new work, inspired by [Hyprland](https://hypr.land) and other scrolling window managers.

## License

GNU General Public License, version 3.0. See [LICENSE](LICENSE).

Contributions submitted for inclusion in this project are licensed under the same terms.
