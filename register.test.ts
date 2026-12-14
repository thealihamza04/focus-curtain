import { expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'focus-curtain',
  component: 'AbovePrompt',
  requestId: 'focus-curtain',
  props: { hasSurvey: false, bodyColumns: 80 },
} as const

// Stands for the engine: records which helper runs the mod asks for.
const world = (on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const started: string[] = []
  const sounds: string[] = []
  const asked: string[] = []
  const runs: string[] = []
  const spoken: string[] = []
  const clock = mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'curtain' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: 'C:\\work\\my-project' }))
  on('session.info', () => ({ value: { transcriptPath: 'chat.jsonl' } }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('session.id', () => ({ value: 'one' }))
  const shared: string[] = []
  on('fs.write', (_, e) => {
    if (e.path.includes('sessions')) {
      shared.push(JSON.parse(e.text).status)
    }

    return { value: undefined }
  })
  on('fs.remove', () => {
    shared.push('gone')

    return { value: undefined }
  })
  on('turn.complete', () => ({ text: '' }))
  on('process.run', (_, e) => {
    sounds.push(e.argv[e.argv.length - 1]!.split('/').pop()!)

    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('process.spawn', async function* (_, e) {
    started.push(`${e.argv[e.argv.length - 1]} ${e.env?.CLAUDE_SS_TITLE}`)
    asked.push(e.env?.CLAUDE_SS_QUESTION ?? '')

    if (e.env?.CLAUDE_SS_SPEECH) {
      spoken.push(e.env.CLAUDE_SS_SPEECH)
    }

    runs.push(
      `${e.argv.at(-3)} ${e.env?.CLAUDE_SS_COLOR} ${e.env?.CLAUDE_SS_IMAGE}`,
    )
    yield { stream: 'stdout' as const, text: 'p 40\r\n' }

    return { value: { code: 0, signal: null } }
  })

  return { started, sounds, asked, runs, shared, spoken, clock }
}

const finished = {
  reason: 'answer',
  answer: 'done',
  turnId: 't1',
  durationMs: 1,
} as const

test('busy shows the screensaver, waiting the gradient', async ($, on) => {
  const { started, sounds, clock } = world(on)

  await $.session.state({ status: 'busy' })
  await clock.settle()
  await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.settle()

  expect(started).toEqual(['screensaver my-project', 'gradient my-project'])
  expect(sounds).toEqual(['attention.wav'])
})

test('settings reach the screen and are remembered', async ($, on) => {
  const { runs, clock } = world(on)

  const pane = await $.ui.mount({
    plugin: 'focus-curtain',
    component: 'Pane',
    requestId: 'curtain-settings',
    surface: 'desktop',
    props: {},
  })
  await pane.press({ key: 'delay-30' })
  await pane.press({ key: 'color-#14213d' })
  await pane.press({ key: 'image-none' })
  await pane.unmount()

  await $.session.state({ status: 'busy' })
  await clock.settle()

  expect(runs).toEqual(['30 #14213d none'])
})

test('the screen shows the chat title once it is known', async ($, on) => {
  const { started, clock } = world(on)
  on('classic.UserPromptSubmit', () => ({}))

  await $.classic.UserPromptSubmit({
    prompt: 'hi',
    session_title: 'Claude mod with screensaver UI',
  })
  await $.session.state({ status: 'busy' })
  await clock.settle()

  expect(started).toEqual(['screensaver Claude mod with screensaver UI'])
})

test('the gradient carries the question Claude asked', async ($, on) => {
  const { asked, clock } = world(on)
  // The call stays open while the person is deciding.
  on('tool.call', async () => {
    await $.session.state({ status: 'waiting', waitingFor: 'input needed' })
    await clock.settle()

    return { result: {} }
  })

  await $.tool.call({
    tool: 'AskUserQuestion',
    questions: [
      {
        question: 'Tea or coffee?',
        header: 'Drink',
        multiSelect: false,
        options: [
          { label: 'Tea', description: '' },
          { label: 'Coffee', description: '' },
        ],
      },
    ],
  })

  expect(asked).toEqual(['Tea or coffee?\n\n• Tea\n• Coffee'])
})

test('the other screens hear working, then done', async ($, on) => {
  const { shared, clock } = world(on)

  await $.session.state({ status: 'busy' })
  await $.turn.complete(finished)
  await $.session.state({ status: 'idle' })
  await clock.settle()

  expect(shared).toEqual(['working', 'done'])
})

test('a finished task chimes once the session is idle', async ($, on) => {
  const { sounds, clock } = world(on)

  await $.session.state({ status: 'busy' })
  await $.turn.complete(finished)
  await clock.settle()
  expect(sounds).toEqual([])

  await $.session.state({ status: 'idle' })
  await clock.settle()
  expect(sounds).toEqual(['success.wav'])
})

test('an interrupted task is silent', async ($, on) => {
  const { sounds, clock } = world(on)

  await $.session.state({ status: 'busy' })
  await $.turn.complete({ ...finished, reason: 'aborted' })
  await $.session.state({ status: 'idle' })
  await clock.settle()

  expect(sounds).toEqual([])
})

test('the band stays still while the curtain is on its way', async ($, on) => {
  const { clock } = world(on)

  await $.session.state({ status: 'busy' })
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'fill' })).toBeUndefined()
    expect(await ui.find({ key: 'toggle' })).toBeDefined()
    await ui.unmount()
  }
})

test('the On/Off pill flips it, on every surface', async ($, on) => {
  const { started, sounds, clock } = world(on)

  // Three presses: off, on, off. It ends off.
  for (const surface of ['terminal', 'desktop', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'toggle' })
    await ui.unmount()
  }

  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.settle()

  expect(started).toEqual([])
  expect(sounds).toEqual([])
})

test('only the session holding the band draws it', async ($, on) => {
  world(on)
  on('fs.read', () => ({
    value: JSON.stringify({ id: 'another', at: Number.MAX_SAFE_INTEGER }),
  }))

  await $.session.start({ cwd: 'C:/work/my-project' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'toggle' })).toBeUndefined()
  await ui.unmount()
})

test('Off chosen in another session silences this one', async ($, on) => {
  const { started, sounds, clock } = world(on)
  on('fs.read', () => ({ value: JSON.stringify({ isOn: false }) }))

  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.settle()

  expect(started).toEqual([])
  expect(sounds).toEqual([])
})

test('typing in a session brings the band to it', async ($, on) => {
  world(on)
  on('classic.UserPromptSubmit', () => ({}))
  on('fs.read', () => ({
    value: JSON.stringify({ id: 'another', at: Number.MAX_SAFE_INTEGER }),
  }))

  await $.session.start({ cwd: 'C:/work/my-project' })
  await $.classic.UserPromptSubmit({ prompt: 'hi' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'toggle' })).toBeDefined()
  await ui.unmount()
})

test('a reply is read aloud without its code and links', async ($, on) => {
  const { spoken, clock } = world(on)

  await $.turn.complete({
    ...finished,
    answer: 'It works. **Run** `npm test`:\n```\nnpm test\n```\nSee https://example.com/x for more.',
  })
  await clock.settle()

  expect(spoken).toEqual(['It works. Run npm test: See for more.'])
})

test('Speak off keeps replies quiet', async ($, on) => {
  const { spoken, clock } = world(on)

  const pane = await $.ui.mount({
    plugin: 'focus-curtain',
    component: 'Pane',
    requestId: 'curtain-settings',
    surface: 'desktop',
    props: {},
  })
  await pane.press({ key: 'speak-off' })
  await pane.unmount()

  await $.turn.complete(finished)
  await clock.settle()

  expect(spoken).toEqual([])
})

test('the settings pane turns the curtain off', async ($, on) => {
  const { started, clock } = world(on)

  const pane = await $.ui.mount({
    plugin: 'focus-curtain',
    component: 'Pane',
    requestId: 'curtain-settings',
    surface: 'desktop',
    props: {},
  })
  await pane.press({ key: 'curtain-off' })
  await pane.unmount()

  await $.session.state({ status: 'busy' })
  await clock.settle()

  expect(started).toEqual([])
})
