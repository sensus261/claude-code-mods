import type { AgentInfo, On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const PLUGIN = 'working-critter'

const SPINNER = {
  plugin: PLUGIN,
  component: 'Spinner',
  requestId: 'main',
  props: { word: 'Sauteing', message: null, suffix: '…', mode: 'thinking' },
} as const

const BAND = {
  plugin: PLUGIN,
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// One helper slot: a helper's five columns and the gap after it.
const SLOT = 6
// A tick's worth of milliseconds, rounded up.
const TICK = 70
// Long enough for the goodbye after a turn, its walk-off included.
const BYE = 50 * TICK
// Long enough for a finished shell's flash and any leaver's puff.
const GONE = 20 * TICK

// What the engine does beneath the mod: draws its own rows, takes blits,
// lists the agents given (only the fields the mod reads), and starts and ends
// turns.
const engine = (on: On, agents: { id: string; status: string }[] = []) => {
  const clock = mock.clock(on)
  const blits: string[] = []
  const frames = new Map<string, string>() // the last cells blitted, by key

  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>Sauteing…</Text>
  })
  on('ui.blit', (_, e) => {
    if ('cells' in e) {
      blits.push(e.key)
      frames.set(e.key, e.cells)
    }

    return { value: {} }
  })
  on('agent.list', () => ({ value: agents as unknown as AgentInfo[] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return { clock, blits, frames }
}

// The colours a drawing's cells paint, foreground and background.
const colorsOf = (cells: string | undefined): Set<number> => {
  const bytes = Uint8Array.from(atob(cells ?? ''), ch => ch.charCodeAt(0))
  const words = new Uint32Array(bytes.buffer)
  const colors = new Set<number>()

  for (let i = 0; i < words.length; i += 3) {
    colors.add(words[i + 1] ?? 0)
    colors.add(words[i + 2] ?? 0)
  }

  return colors
}

// Colours that only the lead's reactions paint.
const LENS = 0xbfe3ff // the magnifier
const SWEAT = 0x7cc4f0 // a flinch's sweat drop
const ASKING = [0xffd166, 0xfff3c4] // the "?"
const HEART = 0xff6b81
const STARS = [0xffd166, 0xfff3c4] // a dizzy spell's

// A tool call's row in the transcript: drawn while it runs, then again with
// its result.
const runTool = async ($: Engine, rowId: string, tool: string, input: unknown, output: unknown) => {
  const flags = { tool_use_id: rowId, isErrored: false, isInterrupted: false }
  const row = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'ToolUse',
    requestId: rowId,
    props: { tool, input, isRunning: true, ...flags },
  })

  await row.redraw({ tool, input, isRunning: false, ...flags, output })
  await row.unmount()
}

// A tool call's row while it runs; `end` draws it again, resolved.
const openTool = async ($: Engine, rowId: string, tool: string, input: unknown) => {
  const flags = { tool_use_id: rowId, isInterrupted: false }
  const row = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'ToolUse',
    requestId: rowId,
    props: { tool, input, isRunning: true, isErrored: false, ...flags },
  })

  return {
    end: async (output: unknown, isErrored = false) => {
      await row.redraw({ tool, input, isRunning: false, isErrored, ...flags, output })
      await row.unmount()
    },
  }
}

// The turn's closing line ("Baked for 3s").
const closing = ($: Engine, requestId: string) =>
  $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'TurnDuration',
    requestId,
    props: { word: 'Baked', durationMs: 3000 },
  })

// The main turn ends, answered or stopped.
const endTurn = ($: Engine, reason: 'answer' | 'aborted' = 'answer') =>
  $.turn.complete({
    answer: 'done',
    durationMs: 3000,
    isAborted: reason === 'aborted',
    turnId: 'main-turn',
    reason,
  })

// A background task's notification row.
const notify = async ($: Engine, rowId: string, id: string, status?: string) => {
  const row = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'UserMessage',
    requestId: rowId,
    props: {
      text: 'notification',
      origin: { kind: 'task-notification' },
      isExpanded: false,
      task: status === undefined ? { id } : { id, status },
    },
  })

  await row.unmount()
}

test('the terminal keeps the engine label and hangs the critter beside it', async ($, on) => {
  const { clock, blits } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()
  expect(await ui.find({ key: 'critter' })).toBeDefined()

  await clock.advance(300)

  expect(blits.length).toBeGreaterThan(3)
  expect(new Set(blits)).toEqual(new Set(['critter']))
  await ui.unmount()
})

test('the other surfaces keep the engine label alone', async ($, on) => {
  engine(on)

  for (const surface of ['desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...SPINNER, surface })

    expect(await ui.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()
    expect(await ui.find({ key: 'critter' })).toBeUndefined()
    await ui.unmount()
  }
})

test('each running subagent joins the crew, and leaves when its turn ends', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const columns = async () => (await ui.find({ key: 'critter' }))?.props.columns
  const alone = await columns()

  expect(typeof alone).toBe('number')

  await $.turn.start({ text: 'look around', turnId: 't1', agentId: 'agent-1' })
  await $.turn.start({ text: 'look elsewhere', turnId: 't2', agentId: 'agent-2' })
  await clock.advance(3 * TICK)

  expect(await columns()).toBe(Number(alone) + 2 * SLOT)

  await $.turn.complete({
    answer: 'done',
    durationMs: 10,
    isAborted: false,
    turnId: 't1',
    agentId: 'agent-1',
    reason: 'answer',
  })
  await clock.advance(GONE)

  expect(await columns()).toBe(Number(alone) + SLOT)

  await $.turn.complete({
    answer: 'done',
    durationMs: 10,
    isAborted: false,
    turnId: 't2',
    agentId: 'agent-2',
    reason: 'answer',
  })
  await clock.advance(GONE)

  expect(await columns()).toBe(alone)
  await ui.unmount()
})

test('a subagent waiting on its own background work stays until the list says it ended', async ($, on) => {
  const agents = [{ id: 'agent-3', status: 'running' }]
  const { clock } = engine(on, agents)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const columns = async () => (await ui.find({ key: 'critter' }))?.props.columns
  const alone = Number(await columns())

  await $.turn.start({ text: 'sleep in the background', turnId: 't3', agentId: 'agent-3' })
  await clock.advance(3 * TICK)

  // Its turn ends and a "completed" notification comes, but it only waits.
  agents[0] = { id: 'agent-3', status: 'waiting' }
  await $.turn.complete({
    answer: '',
    durationMs: 10,
    isAborted: false,
    turnId: 't3',
    agentId: 'agent-3',
    reason: 'answer',
  })
  await notify($, 'row-3', 'agent-3', 'completed')
  await clock.advance(GONE)

  expect(await columns()).toBe(alone + SLOT)

  // The list's next check finds it ended.
  agents[0] = { id: 'agent-3', status: 'completed' }
  await clock.advance(45 * TICK)

  expect(await columns()).toBe(alone)
  await ui.unmount()
})

test('a background shell joins the crew until its notification says it ended', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const columns = async () => (await ui.find({ key: 'critter' }))?.props.columns
  const alone = await columns()

  // A command that finished in the foreground brings nobody.
  await runTool($, 'tu-0', 'Bash', { command: 'ls' }, { stdout: '', stderr: '', interrupted: false })
  await runTool(
    $,
    'tu-1',
    'Bash',
    { command: 'npm run dev', run_in_background: true },
    { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'shell-1' },
  )
  await clock.advance(3 * TICK)

  expect(await columns()).toBe(Number(alone) + SLOT)

  await notify($, 'row-1', 'shell-1', 'completed')
  await clock.advance(GONE)

  expect(await columns()).toBe(alone)
  await ui.unmount()
})

test('an old row of a resumed transcript brings nobody', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const alone = (await ui.find({ key: 'critter' }))?.props.columns

  // Drawn once, already resolved: the call was never watched running.
  const row = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'ToolUse',
    requestId: 'tu-old',
    props: {
      tool_use_id: 'tu-old',
      tool: 'Bash',
      input: { command: 'npm run dev', run_in_background: true },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      output: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'shell-old' },
    },
  })

  await row.unmount()
  await clock.advance(3 * TICK)

  expect((await ui.find({ key: 'critter' }))?.props.columns).toBe(alone)
  await ui.unmount()
})

test('between turns, a running monitor shows the crew above the prompt', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await ui.find({ key: 'crew' })).toBeUndefined()

  await runTool(
    $,
    'tu-2',
    'Monitor',
    { description: 'CI', timeout_ms: 300000, command: 'watch-ci' },
    { taskId: 'monitor-1', timeoutMs: 300000 },
  )
  await clock.advance(3 * TICK)

  expect(await ui.find({ key: 'crew' })).toBeDefined()

  // An event it saw is no ending.
  await notify($, 'row-2', 'monitor-1')
  await clock.advance(GONE)

  expect(await ui.find({ key: 'crew' })).toBeDefined()

  // Its ending lets it go, and the band empties.
  await notify($, 'row-4', 'monitor-1', 'completed')
  await clock.advance(GONE)

  expect(await ui.find({ key: 'crew' })).toBeUndefined()
  await ui.unmount()
})

test('while Claude works, the band leaves the crew to the working row', async ($, on) => {
  const { clock } = engine(on)

  await runTool(
    $,
    'tu-3',
    'Monitor',
    { description: 'CI', timeout_ms: 300000, command: 'watch-ci' },
    { taskId: 'monitor-2', timeoutMs: 300000 },
  )
  await clock.advance(3 * TICK)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, isWorking: true } })

  expect(await ui.find({ key: 'crew' })).toBeUndefined()
  await ui.unmount()

  await runTool(
    $,
    'tu-4',
    'TaskStop',
    { task_id: 'monitor-2' },
    { message: 'stopped', task_id: 'monitor-2', task_type: 'monitor' },
  )
  await clock.advance(GONE)
})

// The session the mod keeps its choice under, and its store in memory.
const SESSION = 'session-1'

// It starts (or reloads), takes the mod's command, and names itself.
const session = (on: On, id: string, entries?: Record<string, unknown>) => {
  const commands: string[] = []

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => {
    commands.push(e.name)

    return { value: { command: e.name } }
  })
  on('session.id', () => ({ value: id }))
  mock.store(on, entries)

  return { commands }
}

const START = { cwd: '/repo', surface: 'terminal', isInteractive: true } as const

// The person typing `/critter <args>` at the prompt.
const critter = ($: Engine, args: string) =>
  $.command.run({
    command: 'critter',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

test('/critter off hides the crew and keeps the label; /critter brings it back', async ($, on) => {
  const { clock } = engine(on)
  const { commands } = session(on, SESSION)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })

  expect(commands).toEqual(['critter'])
  expect(await ui.find({ key: 'critter' })).toBeDefined()

  const off = await critter($, 'off')
  await clock.advance(TICK)

  expect(off.text).toMatch(/hidden/)
  expect(await ui.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()
  expect(await ui.find({ key: 'critter' })).toBeUndefined()

  // A reload reads the choice back from the store.
  await $.session.start(START)
  await clock.advance(TICK)

  expect(await ui.find({ key: 'critter' })).toBeUndefined()

  const back = await critter($, '')
  await clock.advance(TICK)

  expect(back.text).toMatch(/shown/)
  expect(await ui.find({ key: 'critter' })).toBeDefined()
  await ui.unmount()
})

test('/critter with a word it does not know says how to use it and changes nothing', async ($, on) => {
  engine(on)
  session(on, SESSION)
  await $.session.start(START)

  const answer = await critter($, 'dance')
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })

  expect(answer.text).toMatch(/Usage/)
  expect(await ui.find({ key: 'critter' })).toBeDefined()
  await ui.unmount()
})

test('a hidden crew stays out of the band between turns too', async ($, on) => {
  const { clock } = engine(on)
  session(on, SESSION)
  await $.session.start(START)
  await runTool(
    $,
    'tu-5',
    'Monitor',
    { description: 'CI', timeout_ms: 300000, command: 'watch-ci' },
    { taskId: 'monitor-3', timeoutMs: 300000 },
  )
  await clock.advance(3 * TICK)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await ui.find({ key: 'crew' })).toBeDefined()

  await critter($, 'off')
  await clock.advance(TICK)

  expect(await ui.find({ key: 'crew' })).toBeUndefined()

  await critter($, 'on')
  await notify($, 'row-5', 'monitor-3', 'completed')
  await clock.advance(GONE)
  await ui.unmount()
})

test('a session already hidden in the store starts hidden', async ($, on) => {
  engine(on)
  session(on, SESSION, { hiddenSessions: ['session-0', SESSION] })
  await $.session.start(START)
  const same = await $.ui.mount({ ...SPINNER, surface: 'terminal' })

  expect(await same.find({ key: 'critter' })).toBeUndefined()
  expect(await same.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()
  await same.unmount()
})

test('a new session is not hidden by the choice of another', async ($, on) => {
  engine(on)
  session(on, 'session-2', { hiddenSessions: [SESSION] })
  await $.session.start(START)
  const fresh = await $.ui.mount({ ...SPINNER, surface: 'terminal' })

  expect(await fresh.find({ key: 'critter' })).toBeDefined()
  await fresh.unmount()
})

test('while Grep runs the lead holds a magnifier, and puts it down after', async ($, on) => {
  const { clock, frames } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const grep = await openTool($, 'tu-g', 'Grep', { pattern: 'queue' })
  await clock.advance(3 * TICK)

  expect(colorsOf(frames.get('critter')).has(LENS)).toBe(true)

  // Kept in hand a moment, so a quick search still shows.
  await grep.end({ filenames: [], numFiles: 0 })
  await clock.advance(3 * TICK)

  expect(colorsOf(frames.get('critter')).has(LENS)).toBe(true)

  await clock.advance(20 * TICK)

  expect(colorsOf(frames.get('critter')).has(LENS)).toBe(false)
  await ui.unmount()
})

test('a failed tool call makes the lead flinch for a moment', async ($, on) => {
  const { clock, frames } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const bash = await openTool($, 'tu-e', 'Bash', { command: 'npm test' })
  await bash.end({ stdout: '', stderr: 'failed', interrupted: false }, true)
  await clock.advance(3 * TICK)

  expect(colorsOf(frames.get('critter')).has(SWEAT)).toBe(true)

  await clock.advance(30 * TICK)

  expect(colorsOf(frames.get('critter')).has(SWEAT)).toBe(false)
  await ui.unmount()
})

test('a call waiting on the person brings up a "?" until it resolves', async ($, on) => {
  const { clock, frames } = engine(on)
  on('tool.check', () => ({ decision: 'ask' }))
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const isAsking = () => ASKING.some(color => colorsOf(frames.get('critter')).has(color))

  await clock.advance(3 * TICK)

  expect(isAsking()).toBe(false)

  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'tu-q' })
  await clock.advance(3 * TICK)

  expect(isAsking()).toBe(true)

  const bash = await openTool($, 'tu-q', 'Bash', { command: 'rm -rf build' })
  await bash.end({ stdout: '', stderr: '', interrupted: false })
  await clock.advance(3 * TICK)

  expect(isAsking()).toBe(false)
  await ui.unmount()
})

test('when the turn ends the lead says goodbye on its closing line, then leaves it bare', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await clock.advance(3 * TICK)
  await ui.unmount()

  await endTurn($)
  const line = await closing($, 'line-1')

  expect(await line.find({ key: 'goodbye' })).toBeDefined()
  expect(await line.find({ type: 'Text', text: /Sauteing/ })).toBeDefined()

  await clock.advance(BYE)

  expect(await line.find({ key: 'goodbye' })).toBeUndefined()
  await line.unmount()
})

test('an old closing line brings no goodbye; the band above the prompt plays it', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  const old = await closing($, 'line-old')
  await clock.advance(20 * TICK)
  await ui.unmount()

  await endTurn($, 'aborted')
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await clock.advance(2 * TICK)

  expect(await old.find({ key: 'goodbye' })).toBeUndefined()
  expect(await band.find({ key: 'crew' })).toBeUndefined()

  await clock.advance(10 * TICK)

  expect(await band.find({ key: 'crew' })).toBeDefined()

  await clock.advance(BYE)

  expect(await band.find({ key: 'crew' })).toBeUndefined()
  await band.unmount()
  await old.unmount()
})

test('a hidden crew says no goodbye', async ($, on) => {
  const { clock } = engine(on)
  session(on, SESSION)
  await $.session.start(START)
  await critter($, 'off')
  await endTurn($)
  const line = await closing($, 'line-h')
  await clock.advance(2 * TICK)

  expect(await line.find({ key: 'goodbye' })).toBeUndefined()

  await critter($, 'on')
  await line.unmount()
})

test('the hover card says what the crew is on, and offers a pet', async ($, on) => {
  const { clock } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await runTool(
    $,
    'tu-6',
    'Bash',
    { command: 'npm run dev', run_in_background: true },
    { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'shell-6' },
  )
  await clock.advance(3 * TICK)

  expect(await ui.find({ type: 'Text', text: /Claude is thinking/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 background shell: npm run dev/ })).toBeDefined()
  expect(await ui.find({ key: 'pet' })).toBeDefined()

  await notify($, 'row-6', 'shell-6', 'completed')
  await clock.advance(GONE)
  await ui.unmount()
})

test('a pet makes the lead wiggle with hearts; too many make it dizzy', async ($, on) => {
  const { clock, frames } = engine(on)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await clock.advance(3 * TICK)
  await $.ui.press({ plugin: PLUGIN, key: 'pet' })
  await clock.advance(3 * TICK)

  expect(colorsOf(frames.get('critter')).has(HEART)).toBe(true)

  for (let i = 0; i < 4; i += 1) {
    await $.ui.press({ plugin: PLUGIN, key: 'pet' })
  }

  await clock.advance(3 * TICK)
  const colors = colorsOf(frames.get('critter'))

  expect(colors.has(HEART)).toBe(false)
  expect(STARS.some(color => colors.has(color))).toBe(true)
  await clock.advance(60 * TICK)
  await ui.unmount()
})

test('/critter pet between turns brings the lead out in the band for a moment', async ($, on) => {
  const { clock } = engine(on)
  session(on, SESSION)
  await $.session.start(START)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })

  expect(await band.find({ key: 'crew' })).toBeUndefined()

  const answer = await critter($, 'pet')
  await clock.advance(2 * TICK)

  expect(answer.text).toBe('♥')
  expect(await band.find({ key: 'crew' })).toBeDefined()

  await clock.advance(30 * TICK)

  expect(await band.find({ key: 'crew' })).toBeUndefined()
  await band.unmount()
})

// The clips the mod plays, by asset.
const speaker = (on: On) => {
  const played: string[] = []

  on('audio.play', (_, e) => {
    if ('asset' in e.clip && e.clip.asset !== undefined) {
      played.push(e.clip.asset)
    }

    return { value: undefined }
  })

  return { played }
}

test('sounds stay off until /critter sound on, then a pet chirps', async ($, on) => {
  const { clock } = engine(on)
  session(on, SESSION)
  const { played } = speaker(on)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...SPINNER, surface: 'terminal' })
  await $.ui.press({ plugin: PLUGIN, key: 'pet' })
  await clock.advance(3 * TICK)

  expect(played).toEqual([])

  const answer = await critter($, 'sound on')

  expect(answer.text).toMatch(/sounds on/)
  expect(played).toEqual(['sounds/pet.wav']) // a sample

  await clock.advance(40 * TICK)
  await $.ui.press({ plugin: PLUGIN, key: 'pet' })

  expect(played).toEqual(['sounds/pet.wav', 'sounds/pet.wav'])

  await critter($, 'sound off')
  await clock.advance(40 * TICK)
  await $.ui.press({ plugin: PLUGIN, key: 'pet' })

  expect(played).toHaveLength(2)
  await clock.advance(30 * TICK)
  await ui.unmount()
})

test('sounds turned on hold in the next session, and a turn ends with a cheer', async ($, on) => {
  engine(on)
  session(on, 'session-3', { sound: true })
  const { played } = speaker(on)
  await $.session.start(START)
  await endTurn($)

  expect(played).toEqual(['sounds/cheer.wav'])
})

test('/critter sound with a word it does not know says how to use it', async ($, on) => {
  engine(on)
  session(on, SESSION)
  const { played } = speaker(on)
  await $.session.start(START)
  const answer = await critter($, 'sound loud')

  expect(answer.text).toMatch(/Usage/)
  expect(played).toEqual([])
})
