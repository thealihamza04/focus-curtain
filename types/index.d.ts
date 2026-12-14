declare module 'claude-code' {
  interface PluginState {
    'focus-curtain': {
      isOn: boolean
      hasBand: boolean
      settings: { color: string; delay: number; image: string; speak: boolean }
    }
  }
}

export type Mode = 'screensaver' | 'gradient'

// color: the working screen, '#rrggbb'. delay: quiet seconds before the
// curtain drops. image: behind a question; 'default', 'none' or a file path.
// speak: read Claude's replies aloud.
export type Settings = {
  color: string
  delay: number
  image: string
  speak: boolean
}
