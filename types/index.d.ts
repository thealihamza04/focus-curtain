declare module 'claude-code' {
  interface PluginState {
    'focus-curtain': { isOn: boolean; fill: number | null }
  }
}

export type Mode = 'screensaver' | 'gradient'
