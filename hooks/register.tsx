import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Mode, Settings } from '../types'

const isOn = atom({ plugin: 'focus-curtain', key: 'isOn' } as const, true)

const DEFAULTS: Settings = {
  color: '#1e1e1e',
  delay: 10,
  image: 'default',
  speak: true,
}
const settings = atom(
  { plugin: 'focus-curtain', key: 'settings' } as const,
  DEFAULTS,
)

// The band is drawn by one session only; this says whether that is this one.
const hasBand = atom({ plugin: 'focus-curtain', key: 'hasBand' } as const, true)
// A holder silent for this long has closed, and another session takes over.
const BAND_STALE_MS = 40_000

// The side pane's id and its choices.
const PANE = 'curtain-settings'
const COLORS = [
  { value: '#1e1e1e', label: 'Dark grey' },
  { value: '#000000', label: 'Black' },
  { value: '#14213d', label: 'Navy' },
  { value: '#1b3a2f', label: 'Forest' },
  { value: '#2d1b36', label: 'Plum' },
  { value: '#f4efe6', label: 'Cream' },
]
const DELAYS = [5, 10, 15, 30, 60, 120]

// Height of the band, in text rows: one, as compact as it gets.
const ROWS = 1

const NAME = 'Focus Curtain'
// The logo: a pink tile, a dark curtain that has dropped, one bar of light.
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="26" fill="#ffa9ad"/><path d="M28.5 12.5H78Q88 12.5 88 24Q88 40 77 41L70 41Q65.7 41.5 65.7 44.5Q66 48.5 72 49.5Q80 51 80.6 59L80.6 69Q80 80 69 82Q62 82.5 56 80.5Q50 85 44.5 87Q39 87 34.6 83.5Q28 88 22 87.5Q14 86 12.1 81.7L12.1 28Q12.1 12.5 28.5 12.5Z" fill="#1c1a1c"/><path d="M28.5 12.5H78Q87.5 12.5 88 21Q58 23 28.5 21.6Z" fill="#ff7a30"/></svg>`
// The band: dark green while on, dark red while off, with light words.
const BAND_ON = '#0f2a12'
const BAND_OFF = '#3a1212'
const BAND_INK = '#e6e6e6'
const SEG_ON = '#123d16'
const SEG_ON_INK = '#2fb344'
const SEG_OFF = '#5c1f1f'
const SEG_OFF_INK = '#f28b8b'

// What this session is doing now; a reload starts it over.
const now = {
  status: 'idle' as 'busy' | 'waiting' | 'idle',
  // The mode and question on screen, so a new question redraws.
  showing: null as string | null,
  waitingFor: undefined as string | undefined,
  // Tool calls under way, by id: what Claude may be asking about.
  calls: new Map<string, { tool: string; text: string }>(),
  // Raised at every change; a helper whose number is old gets stopped.
  generation: 0,
  hasSucceeded: false,
  // The chat's title, as the app names it; the folder's name until it is known.
  chatTitle: undefined as string | undefined,
  // What the other sessions' screens say about this one, and since when.
  shared: null as 'working' | 'waiting' | 'done' | null,
  // Raised whenever speech should stop; a reading whose number is old ends.
  speaking: 0,
  doneAt: 0,
}

// A finished session keeps its tick on the list for this long.
const DONE_FOR_MS = 60 * 60 * 1000

// Windows runs the PowerShell helper; Linux and macOS-style paths run the
// Python one. Both take the same flags and print the same lines.
const isWindows = ($: EngineInterface) =>
  (globalThis as { process?: { platform?: string } }).process?.platform ===
    'win32' || /^[A-Za-z]:[\\/]|\\/.test(String($.plugin.root))

const helper = ($: EngineInterface, ...args: string[]) =>
  isWindows($)
    ? [
        'powershell.exe',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        `${$.plugin.root}/scripts/overlay.ps1`,
        ...args,
      ]
    : ['python3', `${$.plugin.root}/scripts/overlay.py`, ...args]

const chime = async ($: EngineInterface, name: 'success' | 'attention') => {
  const sound = `${$.plugin.root}/sounds/${name}.wav`

  try {
    await $.process.run(helper($, '-Mode', 'sound', '-Sound', sound))
  } catch (error) {
    $.ui.toast(`Focus Curtain could not play a sound: ${String(error)}`)
  }
}

// What a voice should read: the words, without code, links or markdown marks.
const readable = (text: string) =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*[|:\-\s]+$/gm, ' ')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_#>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000)

// Reads a reply aloud, unless speaking is off. A newer reading replaces it.
const speak = async ($: EngineInterface, answer: string) => {
  await sync($)
  const words = readable(answer)

  if (!isWindows($) || !words || !(await read($, settings)).speak) {
    return
  }

  now.speaking += 1
  const mine = now.speaking

  try {
    const child = $.process.spawn({
      argv: helper($, '-Mode', 'speak'),
      env: { CLAUDE_SS_SPEECH: words },
    })

    // Leaving the loop stops the voice.
    for await (const _ of child) {
      if (mine !== now.speaking) {
        break
      }
    }
  } catch (error) {
    $.ui.toast(`Focus Curtain could not read the reply: ${String(error)}`)
  }
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

// First line: the question. Following lines: its choices.
const describe = (e: { tool: string; [key: string]: unknown }) => {
  if (e.tool === 'AskUserQuestion') {
    const questions = e.questions as {
      question: string
      options: { label: string }[]
    }[]

    return questions
      .map(q =>
        [
          oneLine(q.question),
          '',
          ...q.options.map(o => `• ${oneLine(o.label)}`),
        ].join('\n'),
      )
      .join('\n\n')
  }

  if (e.tool === 'ExitPlanMode') {
    return 'The plan is ready. Approve it?'
  }

  const about = e.description ?? e.command ?? e.file_path

  return typeof about === 'string'
    ? `Allow ${e.tool}?\n\n${oneLine(about)}`
    : `Allow ${e.tool}?`
}

const question = () => {
  const calls = [...now.calls.values()].reverse()
  const asking =
    calls.find(c => c.tool === 'AskUserQuestion' || c.tool === 'ExitPlanMode') ??
    (now.waitingFor === 'permission prompt' ? calls[0] : undefined)

  return (asking?.text ?? 'Claude needs your input').slice(0, 1200)
}

// Every session leaves one small file in the same folder, beside Claude's
// saved chats, so the screen of any of them can list them all.
const place = async ($: EngineInterface) => {
  const { transcriptPath } = await $.session.info()
  const home = transcriptPath.split(/[\\/]projects[\\/]/)[0]!
  const folder = `${home}/focus-curtain/sessions`

  return { folder, file: `${folder}/${await $.session.id()}.json`, transcriptPath }
}

// Writing again with the same status is the sign that the session is alive.
const share = async ($: EngineInterface, status: typeof now.shared) => {
  const changed = status !== now.shared
  now.shared = status

  if (status === null && !changed) {
    return
  }

  try {
    const { file, transcriptPath } = await place($)

    if (status === null) {
      await $.fs.remove(file)

      return
    }

    const root = await $.session.root()
    const folder = root.split(/[\\/]/).filter(Boolean).pop() ?? 'Claude'
    const title =
      now.chatTitle ?? (/^scratch-\d{4}-/.test(folder) ? 'Claude' : folder)
    await $.fs.write(
      file,
      JSON.stringify({ status, title, transcript: transcriptPath }),
    )
  } catch {
    // Without the file this session is only missing from the list.
  }
}

const bandFile = async ($: EngineInterface) =>
  (await place($)).folder.replace(/sessions$/, 'band.json')

const holder = async ($: EngineInterface) => {
  try {
    return JSON.parse(String(await $.fs.read(await bandFile($)))) as {
      id: string
      at: number
    }
  } catch {
    return undefined
  }
}

// Keeps the band if this session holds it, or takes it if nobody alive does.
const elect = async ($: EngineInterface, isTaking = false) => {
  try {
    const id = await $.session.id()
    const at = await $.clock.now()
    const held = await holder($)
    const mine =
      isTaking || !held?.id || held.id === id || at - held.at > BAND_STALE_MS

    if (mine) {
      await $.fs.write(await bandFile($), JSON.stringify({ id, at }))
    }

    await update($, hasBand, () => mine)
  } catch {
    // If the folder cannot be used, the band simply stays where it is.
  }
}

const leaveBand = async ($: EngineInterface) => {
  try {
    if ((await holder($))?.id === (await $.session.id())) {
      await $.fs.write(await bandFile($), '{}')
    }
  } catch {
    // The others take over once this one has been silent long enough.
  }
}

// On/Off and the settings live in one file that every session and every screen
// reads. The mod's own store is not enough: each installed copy has its own.
const switchFile = async ($: EngineInterface) =>
  (await place($)).folder.replace(/sessions$/, 'config.json')

const publish = async ($: EngineInterface) => {
  try {
    await $.fs.write(
      await switchFile($),
      JSON.stringify({
        isOn: await read($, isOn),
        settings: await read($, settings),
      }),
    )
  } catch {
    $.ui.toast('Focus Curtain could not share this with your other sessions')
  }
}

const sync = async ($: EngineInterface) => {
  let shared: { isOn?: unknown; settings?: Partial<Settings> } = {}

  try {
    shared = JSON.parse(String(await $.fs.read(await switchFile($))))
  } catch {
    // Nothing shared yet: what this copy stored still stands.
  }

  const stored =
    typeof shared.isOn === 'boolean' ? shared.isOn : await $.store.get('isOn')
  await update($, isOn, () => stored !== false)
  const saved =
    shared.settings ??
    ((await $.store.get('settings')) as Partial<Settings> | undefined)
  await update($, settings, () => ({ ...DEFAULTS, ...saved }))
}

const beat = async ($: EngineInterface) => {
  const isOld =
    now.shared === 'done' && (await $.clock.now()) - now.doneAt > DONE_FOR_MS
  await share($, isOld ? null : now.shared)
}

// The helper reports four times a second. Leaving the loop kills it,
// which also takes its windows off the screen.
const run = async (
  $: EngineInterface,
  mode: Mode,
  asked: string,
  mine: number,
) => {
  if (mine !== now.generation) {
    return
  }

  try {
    const root = await $.session.root()
    const folder = root.split(/[\\/]/).filter(Boolean).pop() ?? 'Claude'
    // A chat with no project sits in a folder named by date and id.
    const title =
      now.chatTitle ?? (/^scratch-\d{4}-/.test(folder) ? 'Claude' : folder)
    const { transcriptPath, folder: sessions } = await place($)
    const chosen = await read($, settings)
    const child = $.process.spawn({
      argv: helper($, '-IdleSeconds', String(chosen.delay), '-Mode', mode),
      env: {
        CLAUDE_SS_TITLE: title,
        // The helper reads the chat's saved name here, which wins over this.
        CLAUDE_SS_TRANSCRIPT: transcriptPath,
        CLAUDE_SS_QUESTION: asked,
        CLAUDE_SS_COLOR: chosen.color,
        CLAUDE_SS_IMAGE: chosen.image,
        CLAUDE_SS_SESSIONS: sessions,
        CLAUDE_SS_SWITCH: sessions.replace(/sessions$/, 'config.json'),
      },
    })

    // The helper's lines are read only to keep it running.
    for await (const _ of child) {
      if (mine !== now.generation) {
        break
      }
    }
  } catch (error) {
    $.ui.toast(`Focus Curtain could not start: ${String(error)}`)
  }
}

const apply = async ($: EngineInterface) => {
  const wanted: Mode | null = !(await read($, isOn))
    ? null
    : now.status === 'busy'
      ? 'screensaver'
      : now.status === 'waiting'
        ? 'gradient'
        : null

  const asked = wanted === 'gradient' ? question() : ''
  const chosen = JSON.stringify(await read($, settings))
  const showing = wanted === null ? null : `${wanted}\n${chosen}\n${asked}`

  if (showing === now.showing) {
    return
  }

  now.showing = showing
  now.generation += 1
  const mine = now.generation

  if (wanted !== null) {
    $.clock.after(0, () => void run($, wanted, asked, mine))
  }
}

const succeed = async ($: EngineInterface) => {
  now.hasSucceeded = false
  now.doneAt = await $.clock.now()
  await share($, 'done')
  await sync($)

  if (await read($, isOn)) {
    $.clock.after(0, () => void chime($, 'success'))
  }
}

const turnOn = async ($: EngineInterface, value: boolean) => {
  await update($, isOn, () => value)
  await $.store.set('isOn', value)
  await publish($)
  await apply($)
}

const save = async ($: EngineInterface, change: Partial<Settings>) => {
  await update($, settings, old => ({ ...old, ...change }))
  await $.store.set('settings', await read($, settings))
  await publish($)
  await apply($)
}

const saveColor = async ($: EngineInterface, typed: string) => {
  const hex = typed.trim().replace(/^#?/, '#').toLowerCase()

  if (/^#[0-9a-f]{6}$/.test(hex)) {
    await save($, { color: hex })
  } else {
    $.ui.toast('Type a colour as six hex digits, such as #14213d')
  }
}

const saveImagePath = async ($: EngineInterface, typed: string) => {
  // "Copy as path" in Windows wraps the path in quotes; some Linux file
  // managers use single quotes.
  const path = typed.trim().replace(/^["']|["']$/g, '')

  if (path) {
    await save($, { image: path })
  }
}

// Opens the system file dialog; nothing changes if it is closed.
const browse = async ($: EngineInterface) => {
  try {
    const { stdout } = await $.process.run(helper($, '-Mode', 'pick'), {
      timeoutMs: 600_000,
    })
    await saveImagePath($, stdout)
  } catch (error) {
    $.ui.toast(`Focus Curtain could not open the file dialog: ${String(error)}`)
  }
}

const openSettings = async ($: EngineInterface) => {
  const { isPlaced } = await $.ui.open({ id: PANE, title: 'Focus Curtain' })

  if (!isPlaced) {
    $.ui.toast('Focus Curtain settings cannot be shown here')
  }
}

export const register: Register = on => {
  Object.assign(now, {
    status: 'idle',
    showing: null,
    generation: 0,
    hasSucceeded: false,
    waitingFor: undefined,
  })
  now.calls.clear()

  on('session.start', async ($, e, next) => {
    await sync($)
    await $.command.register({
      name: 'curtain',
      description: 'Turn Focus Curtain on or off, or open its settings',
      argumentHint: '[on|off|settings|here]',
      immediate: true,
    })
    await elect($)
    $.clock.every(15_000, () => {
      void beat($)
      void elect($)
      void sync($).then(() => apply($))
    })

    return next(e)
  })

  on('command.run', { command: 'curtain' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()

    if (word === 'here') {
      await elect($, true)

      return { text: 'The Focus Curtain band is now in this session.' }
    }

    if (word === 'settings') {
      await openSettings($)

      return { text: 'Focus Curtain settings opened.' }
    }

    const value =
      word === 'on' ? true : word === 'off' ? false : !(await read($, isOn))
    await turnOn($, value)

    return { text: `Focus Curtain is ${value ? 'on' : 'off'}.` }
  })

  on('session.state', async ($, e, next) => {
    const before = now.status
    // A dialog the person opened themselves is not Claude asking for input.
    now.status = e.waitingFor === 'dialog open' ? 'idle' : e.status
    now.waitingFor = e.waitingFor

    // Shared first, so the screen about to start already lists this session.
    if (now.status !== 'idle') {
      await share($, now.status === 'busy' ? 'working' : 'waiting')
    } else if (before !== 'idle' && !now.hasSucceeded) {
      await share($, null)
    }

    await sync($)
    await apply($)

    if (now.status === 'waiting' && before !== 'waiting') {
      if (await read($, isOn)) {
        $.clock.after(0, () => void chime($, 'attention'))
      }
    }

    if (now.status === 'idle' && now.hasSucceeded) {
      await succeed($)
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const id = String(e.tool_use_id)
    const tool = String(e.tool)
    now.calls.set(id, { tool, text: describe({ ...e, tool }) })

    if (now.status === 'waiting') {
      await apply($)
    }

    try {
      return await next(e)
    } finally {
      now.calls.delete(id)
    }
  })

  // The chat's title rides on these two; it can change as the chat goes on.
  const noteTitle = (title: string | undefined) => {
    const clean = title?.trim()

    if (clean) {
      now.chatTitle = clean
    }
  }

  on('classic.SessionStart', ($, e, next) => {
    noteTitle(e.session_title)

    return next(e)
  })

  // The session the person is typing in is one they can see, so it takes the band.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    noteTitle(e.session_title)
    now.speaking += 1
    await elect($, true)

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      now.hasSucceeded = false
      now.speaking += 1
    }

    return next(e)
  })

  // The success chime waits until the session is idle, so it does not sound
  // while background agents are still working. An interrupt or error is silent.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.reason === 'answer') {
      now.hasSucceeded = true
      $.clock.after(0, () => void speak($, e.answer))

      if (now.status === 'idle') {
        await succeed($)
      }
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await share($, null)
    await leaveBand($)
    now.speaking += 1
    now.status = 'idle'
    now.showing = null
    now.generation += 1

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    // The phone app has no use for a desktop-only curtain's settings.
    if (e.surface === 'mobile') {
      return next(e)
    }

    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const chosen = await read($, settings)
    const curtainOn = await read($, isOn)
    const isOwnColor = !COLORS.some(c => c.value === chosen.color)
    const isOwnImage = chosen.image !== 'default' && chosen.image !== 'none'
    const colors = isOwnColor
      ? [...COLORS, { value: chosen.color, label: chosen.color }]
      : COLORS
    const images = [
      { value: 'default', label: 'Gradient' },
      { value: 'none', label: 'Plain colour' },
      ...(isOwnImage ? [{ value: chosen.image, label: 'My picture' }] : []),
    ]
    // One card per setting: its name, what it changes, then the choices.
    const card = {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: '#3a3a3a',
      paddingX: 1,
      rowGap: 1,
    } as const
    const row = { flexWrap: 'wrap', columnGap: 1, rowGap: 1 } as const

    return (
      <Box flexDirection="column" rowGap={1} paddingX={1}>
        <Box {...card}>
          <Box flexDirection="column">
            <Text weight="semibold">Curtain</Text>
            <Text size="footnote" dimColor>
              The screen that covers your monitors
            </Text>
          </Box>
          <Box {...row}>
            <Button
              key="curtain-on"
              label="Curtain on"
              variant={curtainOn ? 'primary' : 'secondary'}
              onPress={() => turnOn($, true)}
            >
              On
            </Button>
            <Button
              key="curtain-off"
              label="Curtain off"
              variant={curtainOn ? 'secondary' : 'primary'}
              onPress={() => turnOn($, false)}
            >
              Off
            </Button>
          </Box>
        </Box>

        <Box {...card}>
          <Box flexDirection="column">
            <Text weight="semibold">Speak replies</Text>
            <Text size="footnote" dimColor>
              Reads Claude's answers aloud, in your Windows voice
            </Text>
          </Box>
          <Box {...row}>
            <Button
              key="speak-on"
              label="Speak on"
              variant={chosen.speak ? 'primary' : 'secondary'}
              onPress={() => save($, { speak: true })}
            >
              On
            </Button>
            <Button
              key="speak-off"
              label="Speak off"
              variant={chosen.speak ? 'secondary' : 'primary'}
              onPress={() => save($, { speak: false })}
            >
              Off
            </Button>
          </Box>
        </Box>

        <Box {...card}>
          <Box flexDirection="column">
            <Text weight="semibold">Screen colour</Text>
            <Text size="footnote" dimColor>
              Behind the title while Claude works
            </Text>
          </Box>
          <Box {...row}>
            {colors.map(c => (
              <Button
                key={`color-${c.value}`}
                label={c.label}
                variant={c.value === chosen.color ? 'primary' : 'secondary'}
                onPress={() => save($, { color: c.value })}
              >
                <Text backgroundColor={c.value}>{'    '}</Text>
                <Text> {c.label}</Text>
              </Button>
            ))}
          </Box>
          <Input
            key="hex"
            placeholder="Hex, e.g. #14213d"
            onSubmit={value => saveColor($, value)}
          />
        </Box>

        <Box {...card}>
          <Box flexDirection="column">
            <Text weight="semibold">Drop after</Text>
            <Text size="footnote" dimColor>
              Time without mouse or keyboard
            </Text>
          </Box>
          <Box {...row}>
            {DELAYS.map(seconds => (
              <Button
                key={`delay-${seconds}`}
                label={seconds < 60 ? `${seconds}s` : `${seconds / 60}m`}
                variant={seconds === chosen.delay ? 'primary' : 'secondary'}
                onPress={() => save($, { delay: seconds })}
              />
            ))}
          </Box>
        </Box>

        <Box {...card}>
          <Box flexDirection="column">
            <Text weight="semibold">Question background</Text>
            <Text size="footnote" dimColor>
              Behind what Claude asks you
            </Text>
          </Box>
          <Box {...row}>
            {images.map((image, at) => (
              <Button
                key={at === 2 ? 'image-own' : `image-${image.value}`}
                label={image.label}
                variant={image.value === chosen.image ? 'primary' : 'secondary'}
                onPress={() => save($, { image: image.value })}
              />
            ))}
          </Box>
          {isOwnImage && (
            <Text size="footnote" dimColor wrap="truncate-start">
              {chosen.image}
            </Text>
          )}
          <Box {...row}>
            <Button key="browse" onPress={() => browse($)}>
              Choose a picture...
            </Button>
          </Box>
          <Input
            key="path"
            placeholder="Or paste a file path"
            onSubmit={value => saveImagePath($, value)}
          />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !(await read($, hasBand))) {
      return next(e)
    }

    const { Box, Button, Text, Svg } = $.ui.resolve(e)
    const value = await read($, isOn)
    // A still band: mint while on, pink while off. No fill animation.
    const background = value ? BAND_ON : BAND_OFF
    // Two side-by-side choices; the chosen one is tinted and takes its colour.
    const segments = [
      { key: 'on', text: '  On  ', active: value, fill: SEG_ON, ink: SEG_ON_INK, to: true },
      { key: 'off', text: '  Off  ', active: !value, fill: SEG_OFF, ink: SEG_OFF_INK, to: false },
    ]

    // The desktop app pads its card around the band; the colour layer reaches
    // out over that padding so it meets the card's edges.
    const bleed = e.surface === 'desktop' ? { x: -1.5, y: -0.4 } : { x: 0, y: 0 }

    // Two stacked layers over a spacer that sets the height. The colour is
    // drawn first, so the name and button sit on top of it.
    return (
      <Box width="100%">
        <Box width="100%" height={ROWS} />
        <Box
          key="water"
          position="absolute"
          top={bleed.y}
          bottom={bleed.y}
          left={bleed.x}
          right={bleed.x}
          backgroundColor={background}
        />
        <Box
          position="absolute"
          top={0}
          bottom={0}
          left={0}
          right={0}
          paddingX={1}
          justifyContent="space-between"
          alignItems="center"
        >
          <Box flexShrink={1} columnGap={1}>
            {/* The terminal cannot draw vectors, so it keeps a moon. */}
            {e.surface === 'terminal' ? (
              <Text color={BAND_INK}>{'☾'}</Text>
            ) : (
              <Svg source={LOGO} alt="Focus Curtain" width={20} height={20} />
            )}
            <Text weight="semibold" color={BAND_INK} wrap="truncate-end">
              {NAME}
            </Text>
          </Box>
          <Box flexShrink={0} marginLeft={1} columnGap={1}>
            <Button
              key="settings"
              label="Settings"
              onPress={() => openSettings($)}
            >
              <Text color={BAND_INK}>{'⚙'}</Text>
            </Button>
            {/* One control holding both sides, so it draws as one pill. */}
            <Button
              key="toggle"
              label={value ? 'Turn off' : 'Turn on'}
              onPress={() => turnOn($, !value)}
            >
              {segments.map(s => (
                <Text
                  key={s.key}
                  weight={s.active ? 'semibold' : 'regular'}
                  color={s.active ? s.ink : BAND_INK}
                  backgroundColor={s.active ? s.fill : undefined}
                >
                  {s.text}
                </Text>
              ))}
            </Button>
          </Box>
        </Box>
      </Box>
    )
  })
}
