# Focus Curtain

A Claude Code mod for **Windows and Linux** that tells you what Claude is doing without you watching the chat.

- **Working:** after 10 seconds with no mouse or keyboard input, every monitor shows a plain dark screen listing your sessions: a clock while one works, a tick once it has finished (on Linux, only this chat's title).
- **Needs your input:** the screen shows the title and Claude's question over a background picture, with an attention chime.
- **Done:** a success chime.
- **Speak replies (Windows):** each finished answer is read aloud in your default Windows voice, without code or links. Turn it on or off in the settings. A new message stops it.
- Moving the mouse or typing clears the screen. It returns after the same quiet time.
- A compact band above the prompt box shows whether it is on (dark green) or off (dark red), with the logo, a settings button (gear) and an On | Off switch. `/curtain on` and `/curtain off` do the same as the switch. With several sessions open, only one shows the band; it follows the session you last typed in, and `/curtain here` moves it, and On/Off and settings apply to all of them.

## Settings

Press the gear, or type `/curtain settings`, to open the side panel:

- **Curtain** and **Speak replies:** switch each on or off.
- **Screen colour:** the colour behind the title while Claude works. Pick a swatch or type a hex value.
- **Drop after:** 5 seconds to 2 minutes without mouse or keyboard input.
- **Question background:** the included gradient, a plain colour, or your own picture (chosen in a file dialog, or paste its path).

## Install

At the prompt of a terminal Claude Code session:

```
/plugin install focus-curtain --marketplace thealihamza04/focus-curtain
```

Answer `y` to add the marketplace, then choose a scope.

From a shell:

```
claude plugin install focus-curtain --marketplace thealihamza04/focus-curtain
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `thealihamza04/focus-curtain`, then **Add plugin**.

## What it runs

**Windows:** the mod starts `scripts/overlay.ps1` with Windows PowerShell to draw the full-screen windows and play the two sounds in `sounds/`. If your PowerShell execution policy blocks local scripts, the screen and sounds will not work.

**Linux:** the mod starts `scripts/overlay.py` with `python3`. It needs:

- `python3` with PyGObject and GTK 3 (Debian/Ubuntu: `python3-gi gir1.2-gtk-3.0`; Fedora: `python3-gobject gtk3`; Arch: `python-gobject gtk3`). These come with most GNOME desktops.
- A sound player: one of `paplay`, `pw-play`, `aplay`, `ffplay`, `mpv` or `play`.
- Idle time, from one of: GNOME (Wayland or X11, no extra package), an X11 session with `libXss`, or the `xprintidle` command. With none of these the working screen never drops, but the question screen and the sounds still work.
- Optional: `zenity` or `kdialog` for the "Choose a picture" dialog (a GTK dialog is the fallback).

Both helpers read how long the computer has been idle, and read the chat's history file on your computer to find the chat's name. If you choose your own background, they open that picture. To list your sessions on Windows, each one also writes its name and state to a small file under `.claude/focus-curtain`. They use no network.
