declare module 'claude-code' {
  interface PluginState {
    'focus-curtain': { isOn: boolean }
  }
}

export type Mode = 'screensaver' | 'gradient'
