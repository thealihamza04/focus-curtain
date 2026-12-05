import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Mode } from '../types'

const isOn = atom({ plugin: 'focus-curtain', key: 'isOn' } as const, true)
// 0 to 100 while the curtain is on its way down; null when it is not.
const fill = atom(
  { plugin: 'focus-curtain', key: 'fill' } as const,
  null,
)

// Height of the band, in text rows: enough for the button.
const ROWS = 2

const NAME = 'Focus Curtain'
// The colours of the band's design.
const INK = '#1e1e1e'
const MINT = '#96f2d7'
const GREEN = '#69db7c'
const PINK = '#fcc2d7'
const RED = '#fa5252'
const YELLOW = '#ffd43b'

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
}

const helper = ($: EngineInterface, ...args: string[]) => [
  'powershell.exe',
  '-NoProfile',
  '-NonInteractive',
  '-File',
  `${$.plugin.root}/scripts/overlay.ps1`,
  ...args,
]

const chime = async ($: EngineInterface, name: 'success' | 'attention') => {
  const sound = `${$.plugin.root}/sounds/${name}.wav`

  try {
    await $.process.run(helper($, '-Mode', 'sound', '-Sound', sound))
  } catch (error) {
    $.ui.toast(`Focus Curtain could not play a sound: ${String(error)}`)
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
    const title = root.split(/[\\/]/).filter(Boolean).pop() ?? 'Claude'
    const child = $.process.spawn({
      argv: helper($, '-Mode', mode),
      env: { CLAUDE_SS_TITLE: title, CLAUDE_SS_QUESTION: asked },
    })

    for await (const { text } of child) {
      if (mine !== now.generation) {
        break
      }

      const percent = [...text.matchAll(/^p (\d+)/gm)].pop()?.[1]

      if (percent !== undefined && Number(percent) !== (await read($, fill))) {
        await update($, fill, () => Number(percent))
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
  const showing = wanted === null ? null : `${wanted}\n${asked}`

  if (showing === now.showing) {
    return
  }

  now.showing = showing
  await update($, fill, () => null)
  now.generation += 1
  const mine = now.generation

  if (wanted !== null) {
    $.clock.after(0, () => void run($, wanted, asked, mine))
  }
}

const succeed = async ($: EngineInterface) => {
  now.hasSucceeded = false

  if (await read($, isOn)) {
    $.clock.after(0, () => void chime($, 'success'))
  }
}

const turnOn = async ($: EngineInterface, value: boolean) => {
  await update($, isOn, () => value)
  await $.store.set('isOn', value)
  await apply($)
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
    const stored = await $.store.get('isOn')
    await update($, isOn, () => stored !== false)
    await $.command.register({
      name: 'curtain',
      description: 'Turn Focus Curtain and its sounds on or off',
      argumentHint: '[on|off]',
      immediate: true,
    })

    return next(e)
  })

  on('command.run', { command: 'curtain' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()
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

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) {
      now.hasSucceeded = false
    }

    return next(e)
  })

  // The success chime waits until the session is idle, so it does not sound
  // while background agents are still working. An interrupt or error is silent.
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.reason === 'answer') {
      now.hasSucceeded = true

      if (now.status === 'idle') {
        await succeed($)
      }
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    now.status = 'idle'
    now.showing = null
    now.generation += 1

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)
    const value = await read($, isOn)
    const filled = await read($, fill)
    // 0 to 100: the colour runs left to right until the curtain drops.
    const level = value && filled !== null ? filled : 0
    // Off is pink, ready is mint, and on the way down it is plain with yellow.
    const isFilling = value && filled !== null
    const background = !value ? PINK : isFilling ? undefined : MINT
    const chip = !value ? RED : isFilling ? undefined : GREEN

    // The desktop app pads its card around the band; the colour layer reaches
    // out over that padding so it meets the card's edges.
    const isDesktop = e.surface === 'desktop'
    const bleed = isDesktop ? { x: -1.5, y: -0.6 } : { x: 0, y: 0 }

    // The colour layer's height in rows. The animated fill is told it outright:
    // a percentage of it comes to nothing inside a Client.
    const height = ROWS - 2 * bleed.y

    // The terminal and desktop app animate the fill between reports, and draw
    // the name with it so it stays readable as the yellow passes under it.
    const isAnimated = e.surface === 'terminal' || e.surface === 'desktop'
    let water = <Box width={`${level}%`} height="100%" backgroundColor={YELLOW} />

    if (e.surface === 'terminal' || e.surface === 'desktop') {
      const { Client } = $.ui.resolve(e)
      water = (
        <Client
          key="fill"
          module="./water.tsx"
          props={{
            level,
            name: NAME,
            textLeft: 1 - bleed.x,
            // A proportional face runs a little narrower than a cell a letter.
            charWidth: isDesktop ? 0.95 : 1,
            height,
            isRounded: isDesktop,
          }}
          width="100%"
          height={height}
        />
      )
    }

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
        >
          {isFilling && water}
        </Box>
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
          <Box flexShrink={1}>
            {!(isFilling && isAnimated) && (
              <Text
                weight="semibold"
                color={isFilling ? undefined : INK}
                wrap="truncate-end"
              >
                {NAME}
              </Text>
            )}
          </Box>
          <Box flexShrink={0} marginLeft={1}>
            <Button key="toggle" onPress={() => turnOn($, !value)}>
              <Text
                weight="semibold"
                color={chip === undefined ? undefined : INK}
                backgroundColor={chip}
              >
                {value ? '  ON  ' : '  OFF  '}
              </Text>
            </Button>
          </Box>
        </Box>
      </Box>
    )
  })
}
