# User Guide

How to use PopGlide with the scrolling layout. For installation, see the [README](../README.md#installation).

PopGlide is built on the Pop Shell codebase, but works very differently. Its extension ID and settings schema still carry the Pop Shell name.

- [First steps](#first-steps)
- [Turning it on and off](#turning-it-on-and-off)
- [Shortcuts](#shortcuts)
- [Mouse](#mouse)
- [How windows are arranged](#how-windows-are-arranged)
- [Floating windows](#floating-windows)
- [Settings](#settings)
- [What changes on your desktop](#what-changes-on-your-desktop)
- [Troubleshooting](#troubleshooting)

## First steps

1. Press `Super` + `Y` to turn tiling on. It stays on after you log out. Press it again to return to your normal desktop.
2. Open a few applications. Each one gets its own tile.
3. Move between them with `Super` + the arrow keys. With five or more windows, the view scrolls sideways to follow you.

`Super` is the Windows key on most keyboards.

## Turning it on and off

Press `Super` + `Y`, or use the **Tile Windows** switch in the PopGlide menu in the top bar.

While tiling is off, you have your original desktop back: your own GNOME settings and shortcuts, and the tiling that comes with your system, such as dragging a window to the edge of the screen or `Super` + `←` `→`. PopGlide only keeps `Super` + `Y` and the launcher shortcut.

On Ubuntu, this includes the Tiling Assistant extension. PopGlide pauses it while its own tiling is on, and starts it again when you turn that off. If you disabled Tiling Assistant yourself, it stays disabled.

## Shortcuts

These work while tiling is on.

### Windows

| Shortcut | Action |
| --- | --- |
| `Super` + `←` `→` `↑` `↓` | Focus the window in that direction, scrolling if needed |
| `Super` + `Q` or `Alt` + `F4` | Close the window |
| `Super` + `M` or `Alt` + `F10` | Maximize the window, or return it to its tile |
| `Super` + `G` | Switch the window between floating and tiled |
| `Super` + `W` | Turn the tile into a stack of tabs, or back |
| `Super` + `Tab` | Switch between applications |
| `Super` + `Y` | Turn tiling on or off |

### Workspaces and monitors

| Shortcut | Action |
| --- | --- |
| `Super` + `1` to `9` | Go to a workspace |
| `Super` + `Shift` + `1` to `9` | Move the window to a workspace, and follow it |
| `Super` + `Page Up` / `Page Down` | Go to the previous or next workspace |
| `Super` + `Shift` + `Page Up` / `Page Down` | Move the window to the previous or next workspace |
| `Super` + `Shift` + `←` `→` | Move the window to the monitor on that side |

### Move and resize

Press `Super` + `Enter` to start, use the keys below, and press `Enter` to finish.

| Key | Action |
| --- | --- |
| `←` `→` `↑` `↓` | Move the window |
| `Shift` + arrow | Resize the window |
| `Ctrl` + arrow | Choose a window to swap with; `Enter` swaps them |
| `S` | Turn the tile into a stack of tabs, or back |
| `Esc` | Leave without swapping. Moves and resizes already made are kept |

`H` `J` `K` `L` work in place of the arrow keys here.

### System

| Shortcut | Action |
| --- | --- |
| `Super` + `E` | Open the file manager |
| `Super` + `V` | Open notifications and the calendar |
| `Super` + `/` | Open the launcher; requires [pop-launcher](https://github.com/pop-os/launcher) |

Other GNOME shortcuts, such as `Super` + `L` to lock the screen, are unchanged.

## Mouse

- **Focus:** the window under the pointer is focused. You do not have to click it.
- **Swap:** hold `Super` and drag a window onto another one.
- **Change monitor:** hold `Super` and drag a window to the other monitor.

## How windows are arranged

Every workspace has one row of columns on each monitor. A column is half a screen wide, and two are visible at a time.

```
      on screen                   scroll right →
┌─────────┬─────────┐       ┌─────────┬─────────┐
│         │    2    │       │         │    6    │
│    1    ├────┬────┤       │    5    ├────┬────┤
│         │ 3  │ 4  │       │         │ 7  │ 8  │
└─────────┴────┴────┘       └─────────┴────┴────┘
```

- **One window** fills the screen, and **two** are side by side.
- **The third and fourth** share the bottom right.
- **The fifth and later** open in new columns to the right, and the view slides to them.
- **Closing a window** moves the later ones forward to fill the gap.
- **Focusing a window that is out of view**, for example from the dock, slides to it.
- **If a window does not fit** in the bottom right, it opens in the next column instead.

### Stacks

`Super` + `W` turns a tile into a stack. While it is focused, new windows open as tabs in the same tile. `Super` + `←` `→` moves through the tabs.

## Floating windows

Dialogs and picture-in-picture windows float above the tiles. Press `Super` + `G` to float any other window, and again to tile it.

To always float an application, add it to `~/.config/pop-shell/config.json`:

```json
{
  "float": [
    { "class": "org.gnome.Calculator" },
    { "class": "firefox", "title": "Library" }
  ]
}
```

`class` and `title` are regular expressions, and `title` is optional. To find the class of a window, press `Alt` + `F2`, enter `lg`, and open the **Windows** tab. Log out and back in to apply the change.

You can also pick windows under **Floating Window Exceptions** in the PopGlide menu.

## Settings

The PopGlide icon in the top bar has the common settings: tiling, the border around the focused window, and gaps.

Two more are available from a terminal:

| Setting | Default | Meaning |
| --- | --- | --- |
| `scrolling-layout` | `true` | Use scrolling columns. If `false`, windows are split like in the original Pop Shell |
| `desktop-mode` | `true` | Adjust GNOME settings while tiling is on, as listed below. If `false`, PopGlide keeps its shortcuts while tiling is off, and does not pause Tiling Assistant |

For example, to use the original layout:

```sh
gsettings --schemadir ~/.local/share/gnome-shell/extensions/pop-shell@system76.com/schemas \
  set org.gnome.shell.extensions.pop-shell scrolling-layout false
```

Log out and back in afterwards.

## What changes on your desktop

These GNOME settings are changed while tiling is on. Your own values are saved first, and restored when you turn tiling off or disable the extension.

- Windows only have a close button, and tiled windows cannot be minimized.
- Focus follows the mouse.
- There are nine fixed workspaces, which include every monitor.
- `Super` + number selects a workspace instead of a dock application.
- GNOME's own edge tiling is off, and the Tiling Assistant extension is paused.
- Some GNOME shortcuts are replaced by the ones above.

Empty workspaces disappear when you turn tiling off, because GNOME manages them again.

To also remove the top-bar indicator and its shortcuts, disable the extension:

```sh
gnome-extensions disable pop-shell@system76.com
```

## Troubleshooting

**Windows are not tiled.** Press `Super` + `Y`. If one window is not tiled, focus it and press `Super` + `G`.

**Two extensions seem to compete.** Tiling Assistant is paused automatically. Disable any other tiling extension yourself.

**The original tiling did not come back after uninstalling.** Tiling has to be turned off before PopGlide is removed. To start Tiling Assistant by hand:

```sh
gnome-extensions enable tiling-assistant@ubuntu.com
```

**An update has no effect.** On Wayland, GNOME only loads new extension code after you log out and back in.

**Windows overlap.** Columns are fixed at half the screen, so an application which needs more than that will overlap its neighbor. Maximize it with `Super` + `M`, or float it with `Super` + `G`.

**`Super` + `O` does nothing.** It changes the direction of a split, which is fixed in the scrolling layout.

**Something else is wrong.** Look for errors in the log:

```sh
journalctl --user -b -o cat _COMM=gnome-shell | grep -iE "pop-shell|JS ERROR"
```
