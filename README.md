# Focus Curtain

A Claude Code mod for **Windows** that tells you what Claude is doing without you watching the chat.

- **Working:** after 10 seconds with no mouse or keyboard input, every monitor shows only the project title on a dark screen.
- **Needs your input:** the screen shows the project title and Claude's question, with an attention chime.
- **Done:** a success chime.
- Moving the mouse or typing clears the screen. It returns after 10 quiet seconds.
- A compact band above the prompt box shows whether it is on (green) or off (pink), with an ON/OFF button. `/curtain on` and `/curtain off` do the same.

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

The mod starts `scripts/overlay.ps1` with Windows PowerShell to draw the full-screen windows and play the two sounds in `sounds/`. The script reads how long the computer has been idle. It uses no network.

If your PowerShell execution policy blocks local scripts, the screen and sounds will not work.
