// Renders the README's animated working-critter images from the mod's own
// drawing code, so they show exactly what the terminal draws:
//
//   bun docs/images/render-critter.ts
//
// The mod keeps its drawing to itself, so this loads a copy of it with the
// pieces it needs exported, sets the crew up scene by scene, and writes each
// frame as SVG paths, shown one after another by a CSS animation.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')
const OUT = join(ROOT, 'docs', 'images')

const source = readFileSync(join(ROOT, 'plugins/working-critter/hooks/register.tsx'), 'utf8')
const dir = mkdtempSync(join(tmpdir(), 'critter-'))
const copy = join(dir, 'mod.tsx')
writeFileSync(copy, `${source}\nexport const __svg = { scene, lead, s, NONE, H, LEAD_W, LANE, HELPER_W, GAP }\n`)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod: any = (await import(copy)).__svg
rmSync(dir, { recursive: true })

const { scene, lead, s, NONE, H, LEAD_W, LANE, HELPER_W, GAP } = mod

const PX = 9 // one pixel: a column wide, half a row tall
const ROW = 18 // a terminal row
const FRAMES = 75
const TICKS_PER_FRAME = 2 // the mod ticks every 66 ms
const SECONDS = (FRAMES * TICKS_PER_FRAME * 66) / 1000
const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', monospace"
const TEXT = '#e4e4e7'
const CLAUDE = '#d77757'

const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// One drawing as paths, a path per colour, runs of a row merged.
const paths = (canvas: { px: Int32Array; w: number }, x0: number, y0: number, byColor: Map<number, string[]>) => {
  for (let y = 0; y < H; y += 1) {
    let x = 0

    while (x < canvas.w) {
      const color = canvas.px[y * canvas.w + x] ?? NONE

      if (color === NONE) {
        x += 1
        continue
      }

      let end = x + 1

      while (end < canvas.w && canvas.px[y * canvas.w + end] === color) {
        end += 1
      }

      const runs = byColor.get(color) ?? []
      runs.push(`M${x0 + x * PX} ${y0 + y * PX}h${(end - x) * PX}v${PX}h-${(end - x) * PX}z`)
      byColor.set(color, runs)
      x = end
    }
  }
}

const frameGroup = (i: number, byColor: Map<number, string[]>) => {
  const delay = ((i * SECONDS) / FRAMES).toFixed(3)
  const body = [...byColor].map(([color, d]) => `<path fill="${hex(color)}" d="${d.join('')}"/>`).join('')

  return `<g class="f" style="animation-delay:${delay}s">${body}</g>`
}

// A line of transcript text: [text, dim?, colour?] parts from x.
type Part = { text: string; x: number; isDim?: boolean; color?: string; isBold?: boolean }

const line = (y: number, parts: Part[]) =>
  parts
    .map(
      p =>
        `<text x="${p.x}" y="${y}" fill="${p.color ?? TEXT}"${p.isDim === true ? ' opacity=".55"' : ''}${
          p.isBold === true ? ' font-weight="700"' : ''
        } font-size="14.5" xml:space="preserve">${esc(p.text)}</text>`,
    )
    .join('')

// Frames shown one after another, each for 1/FRAMES of the loop.
const STYLE = `.f{opacity:0;animation:p ${SECONDS.toFixed(2)}s steps(1,end) infinite}@keyframes p{0%{opacity:1}${(100 / FRAMES).toFixed(3)}%{opacity:0}}`

const window = (width: number, height: number, title: string, body: string, style = STYLE) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${FONT}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<defs><style>${style}</style></defs>
<rect width="${width}" height="${height}" rx="11" fill="#1b1c20"/>
<path d="M0 11a11 11 0 0 1 11-11h${width - 22}a11 11 0 0 1 11 11v23H0z" fill="#2a2c32"/>
<circle cx="20" cy="17" r="5.5" fill="#ff5f57"/><circle cx="40" cy="17" r="5.5" fill="#febc2e"/><circle cx="60" cy="17" r="5.5" fill="#28c840"/>
<text x="${width / 2}" y="21.5" fill="#9a9ca6" font-size="12.5" text-anchor="middle">${esc(title)}</text>
${body}
</svg>
`

// ----------------------------------------------------------------- crew ---

type Kind = 'agent' | 'shell' | 'monitor'

const member = (id: string, kind: Kind, hue: number, act: string, bornAt = -100) => ({
  id,
  kind,
  label: undefined,
  hue,
  offset: id.length * 3,
  bornAt,
  leftAt: undefined as number | undefined,
  outcome: undefined as string | undefined,
  isWaiting: false,
  isDone: false,
  alertAt: -Infinity,
  act,
  actAt: 0,
  actUntil: Infinity,
  blinkAt: 1000,
})

const reset = () => {
  s.crew.clear()
  s.tools.clear()
  s.held = undefined
  s.asking.clear()
  s.oopsAt = -Infinity
  s.goodbye = undefined
  s.petAt = -Infinity
  s.pets = []
  s.mode = 'responding'
  lead.hasIdea = false
  lead.isResting = false
  lead.blinkAt = 1000
}

// The drawing for a site with these helpers, left to right, as the mod lays it out.
const mount = (site: string, ids: string[]) => {
  let x = LANE
  const slots = ids.map(id => {
    const slot = { id, x }
    x += HELPER_W + GAP

    return slot
  })

  return { site, key: 'x', slots, more: 0, width: x + LEAD_W, denied: 0 }
}

const setLead = (act: string, actAt: number) => {
  lead.act = act
  lead.actAt = actAt
}

// ------------------------------------------------------------ while working ---

const working = () => {
  const width = 960
  const right = width - 36 // the transcript's right edge, inside the padding
  const spinnerTop = 198 // the working row's top, inside the transcript
  const frames: string[] = []

  for (let i = 0; i < FRAMES; i += 1) {
    const T = i * TICKS_PER_FRAME
    reset()

    // The crew: a monitor that sees an event, a test shell that finishes, an
    // agent carrying a box, and a second agent dropping in.
    const monitor = member('monitor-1', 'monitor', 0, 'scan')
    monitor.alertAt = 20
    const shell = member('shell-1', 'shell', 0, 'walk')
    shell.leftAt = 64
    shell.outcome = 'ok'
    const audit = member('agent-audit', 'agent', 0x4fb8a8, 'carry')
    const docs = member('agent-docs', 'agent', 0x9b7fd9, 'walk', 100)

    const ids = ['monitor-1']

    if (T < 64 + 18) {
      ids.push('shell-1')
    }

    ids.push('agent-audit')

    if (T >= 100) {
      ids.push('agent-docs')
    }

    for (const m of [monitor, shell, audit, docs]) {
      s.crew.set(m.id, m)
    }

    // The lead: thinking, a Grep (a magnifier), a hop, a look back at the
    // newcomer, then on its way.
    if (T < 36) {
      s.mode = 'thinking'
      setLead('run', 0)
    } else if (T < 76) {
      s.mode = 'tool-use'
      s.tools.set('tu-grep', { tool: 'Grep', kind: 'search' })
      setLead('tool', 36)
    } else if (T < 96) {
      setLead('hop', 76)
    } else if (T < 124) {
      setLead('turn', 96)
    } else {
      setLead('dash', 124)
    }

    lead.blinkAt = 56

    const m = mount('spinner', ids)
    const byColor = new Map<number, string[]>()
    paths(scene(T, m), right - m.width * PX, spinnerTop - 4 * ROW, byColor)
    frames.push(frameGroup(i, byColor))
  }

  const body = `<g transform="translate(18 48)">
${line(31, [{ text: '> ', x: 0, isDim: true }, { text: 'migrate billing to the new queue client', x: 18 }])}
${line(67, [{ text: '● ', x: 0 }, { text: 'Fanning out: an audit agent, the tests, and a log watcher.', x: 18 }])}
${line(103, [{ text: '● ', x: 0 }, { text: 'Task', x: 18, isBold: true }, { text: '(Audit queue client call sites)', x: 54, isDim: true }])}
${line(121, [{ text: '⎿  Running in the background…', x: 18, isDim: true }])}
${line(157, [{ text: '● ', x: 0 }, { text: 'Bash', x: 18, isBold: true }, { text: '(npm test --watch)', x: 54, isDim: true }])}
${line(175, [{ text: '⎿  Running in the background…', x: 18, isDim: true }])}
${line(211, [{ text: '✻ ', x: 0, color: CLAUDE }, { text: 'Cogitating… ', x: 18, color: CLAUDE }, { text: '(1m 12s · ↓ 3.1k tokens · esc to interrupt)', x: 126, isDim: true }])}
<rect x="4.5" y="243" width="${width - 45}" height="36" rx="7" fill="none" stroke="#4a4d57" stroke-width="1.3"/>
${line(265, [{ text: '> ', x: 18, isDim: true }])}
${line(301, [{ text: '? for shortcuts', x: 18, isDim: true }])}
${frames.join('\n')}
</g>`

  return window(width, 404, 'working-critter · while Claude works', body)
}

// ----------------------------------------------------------- between turns ---

const between = () => {
  const width = 864
  const right = width - 36
  const bandTop = 54
  const frames: string[] = []

  for (let i = 0; i < FRAMES; i += 1) {
    const T = i * TICKS_PER_FRAME
    reset()
    lead.isResting = true

    const shell = member('shell-1', 'shell', 0, 'walk')
    const logs = member('monitor-1', 'monitor', 0, 'scan')
    logs.alertAt = 40

    for (const m of [logs, shell]) {
      s.crew.set(m.id, m)
    }

    // Asleep, a peek at the crew, a stretch, asleep again, and a pet.
    if (T < 50) {
      setLead('sleep', 0)
    } else if (T < 80) {
      setLead('peek', 50)
    } else if (T < 94) {
      setLead('stretch', 80)
    } else {
      setLead('sleep', 94)
    }

    if (T >= 122 && T < 142) {
      s.petAt = 122
      s.pets = [122]
    }

    lead.blinkAt = 66

    const m = mount('band', ['monitor-1', 'shell-1'])
    const byColor = new Map<number, string[]>()
    paths(scene(T, m), right - m.width * PX, bandTop, byColor)
    frames.push(frameGroup(i, byColor))
  }

  const promptTop = bandTop + 5 * ROW + 9
  const body = `<g transform="translate(18 48)">
${line(13, [{ text: '> ', x: 0, isDim: true }, { text: 'migrate billing to the new queue client', x: 18 }])}
${line(49, [{ text: '● ', x: 0 }, { text: 'Call sites swapped. Waiting on the tests and the log watcher.', x: 18 }])}
<rect x="4.5" y="${promptTop}" width="${width - 45}" height="36" rx="7" fill="none" stroke="#4a4d57" stroke-width="1.3"/>
${line(promptTop + 22, [{ text: '> ', x: 18, isDim: true }])}
${line(promptTop + 58, [{ text: '? for shortcuts', x: 18, isDim: true }])}
${frames.join('\n')}
</g>`

  return window(width, promptTop + 48 + 66, 'working-critter · between turns, background work still running', body)
}

// --------------------------------------------------------------- reactions ---

type Tile = { label: string; ticks: number; set: (T: number) => { site: string } }

// Each tile loops one reaction on its own clock, `ticks` long.
const TILES: Tile[] = [
  { label: 'Grep, Glob, Read', ticks: 20, set: () => (holding('Grep', 'search'), { site: 'spinner' }) },
  { label: 'Edit, Write', ticks: 36, set: () => (holding('Edit', 'edit'), { site: 'spinner' }) },
  { label: 'WebFetch, WebSearch', ticks: 12, set: () => (holding('WebFetch', 'web'), { site: 'spinner' }) },
  { label: 'Bash', ticks: 20, set: () => (holding('Bash', 'shell'), { site: 'spinner' }) },
  {
    label: 'waiting on you',
    ticks: 12,
    set: () => {
      s.asking.set('tu-ask', 0)
      s.askAt = 0

      return { site: 'spinner' }
    },
  },
  {
    label: 'a tool call failed',
    ticks: 24, // a flinch
    set: () => {
      s.oopsAt = 0

      return { site: 'spinner' }
    },
  },
  { label: 'turn done', ticks: 30, set: () => goodbye('cheer') },
  { label: 'Esc pressed', ticks: 30, set: () => goodbye('dizzy') },
  { label: 'a turn that failed', ticks: 30, set: () => goodbye('slump') },
  {
    label: 'petted',
    ticks: 20, // a pet
    set: () => {
      s.petAt = 0
      s.pets = [s.petAt]

      return { site: 'spinner' }
    },
  },
]

const holding = (tool: string, kind: string) => {
  s.mode = 'tool-use'
  s.tools.set('tu', { tool, kind })
  setLead('tool', 0)
}

// A goodbye, looped before it walks off.
const goodbye = (kind: string) => {
  s.goodbye = { kind, at: 0, requestId: 'line' }

  return { site: 'goodbye' }
}

const reactions = () => {
  const columns = 5
  const tileW = 168
  const tileH = H * PX + 34
  const width = columns * tileW + 36
  const rows = Math.ceil(TILES.length / columns)
  const groups: string[] = []
  const styles: string[] = []

  TILES.forEach((tile, k) => {
    const count = tile.ticks / TICKS_PER_FRAME
    const seconds = (tile.ticks * 66) / 1000
    const x = (k % columns) * tileW + (tileW - LEAD_W * PX) / 2
    const y = Math.floor(k / columns) * tileH

    styles.push(
      `.t${k}{opacity:0;animation:p${k} ${seconds.toFixed(3)}s steps(1,end) infinite}` +
        `@keyframes p${k}{0%{opacity:1}${(100 / count).toFixed(3)}%{opacity:0}}`,
    )

    for (let i = 0; i < count; i += 1) {
      const T = i * TICKS_PER_FRAME
      reset()
      lead.blinkAt = 1000
      const { site } = tile.set(T)
      const m = { site, key: 'x', slots: [], more: 0, width: LEAD_W, denied: 0 }
      const byColor = new Map<number, string[]>()
      paths(scene(T, m), x, y, byColor)

      const delay = ((i * seconds) / count).toFixed(3)
      const body = [...byColor].map(([color, d]) => `<path fill="${hex(color)}" d="${d.join('')}"/>`).join('')
      groups.push(`<g class="t${k}" style="animation-delay:${delay}s">${body}</g>`)
    }
  })

  const labels = TILES.map((tile, k) => {
    const x = (k % columns) * tileW + tileW / 2
    const y = Math.floor(k / columns) * tileH + H * PX + 20

    return `<text x="${x}" y="${y}" fill="${TEXT}" opacity=".7" font-size="13" text-anchor="middle">${esc(tile.label)}</text>`
  }).join('\n')

  const body = `<g transform="translate(18 48)">
${labels}
${groups.join('\n')}
</g>`

  return window(width, 48 + rows * tileH + 12, "working-critter · the main critter's reactions", body, styles.join(''))
}

writeFileSync(join(OUT, 'working-critter.svg'), working())
writeFileSync(join(OUT, 'working-critter-band.svg'), between())
writeFileSync(join(OUT, 'working-critter-reactions.svg'), reactions())
