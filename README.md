# Focus Curtain

A Claude Code mod for **Windows** that tells you what Claude is doing without you watching the chat.

- **Working:** after 10 seconds with no mouse or keyboard input, every monitor shows only the chat's title on a plain dark screen.
- **Needs your input:** the screen shows the title and Claude's question over a background picture, with an attention chime.
- **Done:** a success chime.
- Moving the mouse or typing clears the screen. It returns after the same quiet time.
- A compact band above the prompt box shows whether it is on (green) or off (pink), with the logo, a settings button (gear) and an On | Off switch. `/curtain on` and `/curtain off` do the same as the switch.

## Settings

Press the gear, or type `/curtain settings`, to open the side panel:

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

The mod starts `scripts/overlay.ps1` with Windows PowerShell to draw the full-screen windows and play the two sounds in `sounds/`. The script reads how long the computer has been idle, and reads the chat's history file on your computer to find the chat's name. If you choose your own background, it opens that picture. It uses no network.

If your PowerShell execution policy blocks local scripts, the screen and sounds will not work.
