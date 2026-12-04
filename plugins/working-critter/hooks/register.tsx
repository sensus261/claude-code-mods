import type {
  BoxProps,
  ButtonProps,
  ElementConstructor,
  EngineInterface,
  RasterProps,
  Register,
  TextProps,
} from 'claude-code'

// ---------------------------------------------------------------------------
// working-critter: a tiny pixel crew trots at the right end of the row that
// carries Claude's own "working" label, just above the prompt. The main
// critter leads; every running subagent follows as a smaller critter, every
// background shell as a little terminal on legs, every monitor as a watchful
// eye-bot.
//
// The lead reacts to the turn: it holds a prop while a tool runs, holds up a
// "?" while a call waits on the person, flinches at a failed call, and says
// goodbye when the turn ends (a cheer, a dizzy spell after Esc, a slump after
// an error) standing on the turn's closing line. While Claude rests but
// background work goes on, the crew shows in the band above the prompt, the
// lead asleep beside it. `/critter` hides it all for a session.
//
// The crew hangs absolutely positioned over the rows above its own, so it
// takes no room there. Terminal only (Rasters of half blocks, two pixels per
// cell, repainted with $.ui.blit).
// ---------------------------------------------------------------------------

const ROWS = 5 // terminal rows: the lead's 4, and 1 above it for hops and pop-ups
const H = ROWS * 2 // pixel rows
const GROUND = H - 1 // the pixel row the feet stand on
const TICK_MS = 66 // ~15 fps
const NONE = -1
const DEFAULT = 0x01000000 // the terminal's own color
const GRACE_TICKS = 8 // blits denied in a row before a drawing is forgotten
const IDLE_TICKS = 20 // ticks with nothing drawn before the timer stops
const SYNC_TICKS = 30 // ~2 s between checks of the agent list
const AGENT_GRACE_TICKS = 45 // an agent the list does not name yet stays this long
const ARRIVE_TICKS = 6 // a newcomer drops in from above
const LEAVE_TICKS = 12 // a leaver goes up in a puff
const FLASH_TICKS = 6 // a finished shell flashes its result before the puff
const ALERT_TICKS = 30 // a monitor's antenna flashes this long on an event
const OOPS_TICKS = 24 // the lead's flinch at a failed tool call
const GOODBYE_TICKS = 46 // the lead's goodbye after a turn, ~3 s, its walk-off included
const CLAIM_TICKS = 8 // how long the turn's closing line has to show up for the goodbye
const HOLD_TICKS = 15 // a prop stays in hand this long after its tool is done, so a quick one shows
const PET_TICKS = 20 // a pet's happy wiggle
const FUSS_PETS = 5 // this many pets in FUSS_TICKS make it dizzy
const FUSS_TICKS = 45
const CARD_W = 34 // the hover card's width, in columns
const MAX_HELPERS = 8

// Widths, in pixels (= terminal columns).
const LANE = 3 // speed lines run here, behind the crew
const SPRITE_W = 9 // the lead itself
const LEAD_W = 14 // the lead, and 5 columns in front of it for what it holds or says
const HELPER_W = 5
const GAP = 1
const MORE_W = 4 // the "..." standing in for helpers past the cap

const C = {
  body: 0xd97757,
  light: 0xf0a283,
  shade: 0xb35a3d,
  eye: 0x2a1a15,
  shine: 0xfff6ee,
  ear: 0xf5b3c0, // the pink inside an ear
  mouth: 0x5a2418,
  tongue: 0xc4505e,
  blush: 0xea8e84,
  glow: 0xf7a1a8, // the blush when it is happy
  sweat: 0x7cc4f0,
  rim: 0xa8adb6, // a magnifier's
  lens: 0xbfe3ff,
  wood: 0x8a6a4a,
  pencil: 0xffd166,
  ink: 0x6c7280,
  ocean: 0x5c9ded,
  land: 0x7cc46a,
  key: 0x8b9099,
  keyLit: 0xc6f6c4,
  heart: 0xff6b81,
  cloud: 0x9a9ca6,
  trail: [0xd97757, 0x9a5640, 0x5e3c30],
  dust: 0x8a7a70,
  puff: [0xe6e1dc, 0xb8b2ac, 0x7d7873],
  thought: 0xc9ced6,
  spark: [0xffd166, 0xf4a259, 0xfff3c4],
  bulb: 0xffe066,
  zz: [0x9fc2ee, 0x6f8fbf, 0x4a5f80],
  box: 0xc8a06e,
  more: [0x9a948e, 0x5e5a56],
} as const

const AGENT_HUES = [0x4fb8a8, 0x9b7fd9, 0x5c9ded, 0x7cc46a, 0xe0b84a, 0xe07fa8] as const

const SHELL = {
  frame: 0x8b9099,
  leg: 0x5c6068,
  screen: 0x1d2126,
  text: 0x4fc06a,
  dim: 0x2f6e3d,
  cursor: 0xc6f6c4,
  ok: 0x6ee07a,
  fail: 0xe5534b,
} as const

const MONITOR = {
  shell: 0x7f8cc4,
  leg: 0x58639a,
  white: 0xeef0f6,
  pupil: 0x1b1d2e,
  led: 0xe5534b,
  off: 0x58639a,
  alert: 0xffd166,
} as const

// ----------------------------------------------------------------- dice ---

// A small seeded generator (mulberry32): acts are picked with it.
let seed = 0x2f6b9d1

const rand = (): number => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t

  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const between = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1))

const chance = (p: number): boolean => rand() < p

const pick = <T,>(options: ReadonlyArray<readonly [T, number]>, fallback: T): T => {
  let total = 0

  for (const [, weight] of options) {
    total += weight
  }

  let roll = rand() * total

  for (const [value, weight] of options) {
    roll -= weight

    if (weight > 0 && roll < 0) {
      return value
    }
  }

  return fallback
}

const hash = (text: string): number => {
  let n = 2166136261

  for (let i = 0; i < text.length; i += 1) {
    n ^= text.charCodeAt(i)
    n = Math.imul(n, 16777619)
  }

  return n >>> 0
}

// Noise that is a pure function of the frame, so every drawing of one frame
// agrees: sparks, flickering output.
const noise = (frame: number, salt: number): number => hash(`${frame}:${salt}`) / 4294967296

const mix = (a: number, b: number, t: number): number => {
  const ch = (shift: number) =>
    Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t)

  return (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

// ---------------------------------------------------------------- pixels ---

type Canvas = { px: Int32Array; w: number }

const canvas = (w: number): Canvas => ({ px: new Int32Array(w * H).fill(NONE), w })

const plot = (c: Canvas, x: number, y: number, color: number) => {
  const cx = Math.round(x)
  const cy = Math.round(y)

  if (cx < 0 || cy < 0 || cx >= c.w || cy >= H) {
    return
  }

  c.px[cy * c.w + cx] = color
}

// Rows of letters, `.` transparent, each letter's color from `colors`.
const sprite = (
  c: Canvas,
  rows: readonly string[],
  x: number,
  y: number,
  colors: Readonly<Record<string, number>>,
  isFlipped = false,
) => {
  rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx += 1) {
      const ch = row[isFlipped ? row.length - 1 - rx : rx]
      const color = ch === undefined ? undefined : colors[ch]

      if (color !== undefined) {
        plot(c, x + rx, y + ry, color)
      }
    }
  })
}

// --------------------------------------------------------------- the crew ---

type Kind = 'agent' | 'shell' | 'monitor'
type Outcome = 'ok' | 'fail' | 'stop'
type HelperAct = 'walk' | 'hop' | 'cheer' | 'carry' | 'rest' | 'scan' | 'stare' | 'shuffle'
type LeadAct = 'run' | 'dash' | 'hop' | 'look' | 'turn' | 'wave' | 'sleep' | 'peek' | 'stretch' | 'tool'
type ToolKind = 'search' | 'edit' | 'web' | 'shell' // what the lead holds while a tool runs
type Goodbye = 'cheer' | 'dizzy' | 'slump' // a turn answered, stopped with Esc, or failed
type Mode = 'requesting' | 'responding' | 'thinking' | 'tool-input' | 'tool-use'
type Site = 'spinner' | 'band' | 'goodbye'

type Member = {
  id: string
  kind: Kind
  label: string | undefined // what it is on, for the hover card
  hue: number
  offset: number // desyncs its steps from the others'
  bornAt: number
  leftAt: number | undefined
  outcome: Outcome | undefined
  isWaiting: boolean
  // A subagent whose turn ended: the agent list says whether it is gone or
  // only waiting on background work of its own.
  isDone: boolean
  alertAt: number
  act: HelperAct
  actAt: number
  actUntil: number
  blinkAt: number
}

type Slot = { id: string; x: number }

// What one drawing shows: the crew as it stood when the drawing was made, so
// its width matches every blit until the next drawing.
type Mount = {
  site: Site
  key: string
  slots: Slot[]
  more: number
  width: number
  denied: number
}

// Animation state lives at module level on purpose: a blit never goes through
// $.state, and a reload starting it over costs one frame (subagents come back
// at the next agent-list check; shells and monitors already running do not).
const s = {
  timer: null as { cancel: () => void } | null,
  isBusy: false,
  isSyncing: false,
  isDirty: false,
  isHidden: false, // `/critter off`: the crew stays out of sight this session
  mounted: new Map<string, Mount>(),
  crew: new Map<string, Member>(),
  mode: 'requesting' as Mode,
  frame: 0,
  idle: 0,
  // Tool rows seen running, by row id (the call's id), with the prop the
  // lead holds for each, if any.
  tools: new Map<string, { tool: string; kind: ToolKind | undefined }>(),
  held: undefined as { kind: ToolKind; until: number } | undefined, // the last prop, still in hand
  // Calls waiting on the person (a permission prompt, a question), by id.
  asking: new Map<string, number>(),
  askAt: 0,
  oopsAt: -Infinity,
  petAt: -Infinity,
  isSoundOn: false, // `/critter sound on`, kept between sessions
  soundAt: -Infinity,
  pets: [] as number[], // the ticks of the latest pets
  // The goodbye after a turn, and the closing line it plays on once found.
  goodbye: undefined as { kind: Goodbye; at: number; requestId: string | undefined } | undefined,
}

const lead = {
  act: 'run' as LeadAct,
  actAt: 0,
  actUntil: 0,
  blinkAt: 30,
  isResting: false,
  hasIdea: false,
}

const isBlinking = (frame: number, blinkAt: number): boolean =>
  frame >= blinkAt && frame < blinkAt + 2

const nextBlink = (frame: number): number =>
  frame + (chance(0.2) ? 5 : between(40, 110))

// ------------------------------------------------------------------ acts ---

const chooseLead = (frame: number, isResting: boolean) => {
  const helpers = s.crew.size
  const previous = lead.act
  let act: LeadAct

  if (isResting) {
    act = pick<LeadAct>(
      [
        ['sleep', 6],
        ['peek', helpers > 0 ? 2 : 0],
        ['stretch', 1],
      ],
      'sleep',
    )
  } else {
    act = pick<LeadAct>(
      [
        ['run', 40],
        ['dash', s.mode === 'responding' ? 18 : 8],
        ['hop', 12],
        ['look', s.mode === 'thinking' ? 16 : 8],
        ['wave', 6],
        ['turn', helpers > 0 ? 10 : 0],
        ['tool', currentTool() !== undefined ? 60 : 0],
      ],
      'run',
    )

    // Nothing but running twice in a row: a show-off is a nuisance.
    if (act === previous && act !== 'run' && act !== 'tool') {
      act = 'run'
    }
  }

  const span: Record<LeadAct, () => number> = {
    run: () => between(30, 80),
    dash: () => between(20, 40),
    hop: () => LEAP.length * between(1, 2),
    look: () => between(18, 32),
    turn: () => between(16, 28),
    wave: () => between(15, 24),
    sleep: () => between(60, 140),
    peek: () => between(20, 36),
    stretch: () => between(10, 14),
    tool: () => between(30, 70),
  }

  lead.act = act
  lead.actAt = frame
  lead.actUntil = frame + span[act]()
  lead.isResting = isResting
  lead.hasIdea = act === 'look' && s.mode === 'thinking' && chance(0.4)
}

const chooseHelper = (m: Member, frame: number) => {
  let act: HelperAct

  if (m.kind === 'agent') {
    act = m.isWaiting
      ? 'rest'
      : pick<HelperAct>(
          [
            ['walk', 10],
            ['hop', 2],
            ['cheer', 1],
            ['carry', 2],
          ],
          'walk',
        )
  } else if (m.kind === 'shell') {
    act = pick<HelperAct>(
      [
        ['walk', 6],
        ['hop', 1],
        ['rest', 3],
      ],
      'walk',
    )
  } else {
    act = pick<HelperAct>(
      [
        ['scan', 6],
        ['stare', 2],
        ['shuffle', 2],
      ],
      'scan',
    )
  }

  const span: Record<HelperAct, () => number> = {
    walk: () => between(25, 70),
    hop: () => SMALL_HOP.length * between(1, 2),
    cheer: () => between(10, 16),
    carry: () => between(30, 60),
    rest: () => between(20, 50),
    scan: () => between(40, 90),
    stare: () => between(15, 30),
    shuffle: () => between(15, 30),
  }

  m.act = act
  m.actAt = frame
  m.actUntil = frame + span[act]()
}

// One tick of everybody's decisions, whatever is drawn.
const advance = (frame: number) => {
  let isResting = true

  for (const mount of s.mounted.values()) {
    if (mount.site === 'spinner') {
      isResting = false
    }
  }

  // The tool it held is done: on to something else.
  if (lead.act === 'tool' && currentTool() === undefined) {
    lead.actUntil = frame
  }

  if (isResting !== lead.isResting || frame >= lead.actUntil) {
    chooseLead(frame, isResting)
  }

  if (frame >= lead.blinkAt + 2) {
    lead.blinkAt = nextBlink(frame)
  }

  for (const m of s.crew.values()) {
    if (frame >= m.actUntil) {
      chooseHelper(m, frame)
    }

    if (frame >= m.blinkAt + 2) {
      m.blinkAt = nextBlink(frame)
    }
  }
}

// ----------------------------------------------------------------- scene ---

const SMALL_HOP = [0, -1, -2, -1, 0, 0] as const

// The lead's hop, frame by frame: it crouches, stretches on the way up, and
// squashes where it lands.
const LEAP = [
  { dy: 0, sq: 1 },
  { dy: 0, sq: -1 },
  { dy: -1, sq: -1 },
  { dy: -2, sq: 0 },
  { dy: -2, sq: 0 },
  { dy: -1, sq: 0 },
  { dy: 0, sq: 1 },
  { dy: 0, sq: 1 },
  { dy: 0, sq: 0 },
  { dy: 0, sq: 0 },
] as const
const LANDING = 6 // the LEAP frame its feet touch down on

// The lead, 9 x 8 facing right: B body, I the pink inside an ear. Its ear
// tips, face, arm, feet and tail are drawn apart, so each can move on its own.
const LEAD = ['.........', '.BI...IB.', '.BBBBBBB.', '.BBBBBBB.', '.BBBBBBB.', '..BBBBB..', '..BBBBB..']
const LEAD_TOP = GROUND - 7 // the pixel row its ear tips stand on
const EARS = [1, 7] // the ear tips' columns, on the top row
const EYES = [2, 5] // each 2 x 2 eye's left column, on rows 3 and 4
const MOUTH = [4, 5] as const
const CHEEKS = [2, 6] // on row 5
const ARM = { rest: [7, 5], up: [8, 3], high: [8, 2] } as const
const FEET = [3, 5]
const TAIL = [
  [[1, 6], [0, 5], [0, 4]],
  [[1, 6], [0, 6], [0, 5]],
] as const

// A subagent, 5 x 4: e ear tips, b body, k eyes; arms and legs drawn apart.
const MINI = ['e...e', 'bbbbb', 'bkbkb', '.bbb.']
// A background shell, 5 x 3: f frame; its screen is drawn apart.
const BOX = ['fffff', 'f...f', 'fffff']
// A monitor, 5 x 4: a antenna, p shell; its eye is drawn apart.
const BOT = ['..a..', '.ppp.', 'p...p', '.ppp.']

const POOF = [
  [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]],
  [[-1, -1], [1, -1], [-1, 1], [1, 1], [-2, 0], [2, 0], [0, -2]],
  [[-2, -2], [2, -2], [-2, 1], [2, 1], [0, -3]],
] as const

const streaks = (c: Canvas, frame: number, isDashing: boolean) => {
  const lines = isDashing
    ? [
        { y: GROUND - 2, len: 3, speed: 3, off: 0 },
        { y: GROUND - 1, len: 3, speed: 4, off: 2 },
        { y: GROUND - 3, len: 2, speed: 3, off: 4 },
      ]
    : [
        { y: GROUND - 2, len: 3, speed: 2, off: 0 },
        { y: GROUND - 1, len: 2, speed: 3, off: 2 },
      ]

  for (const line of lines) {
    const head = LANE - 1 - ((frame * line.speed + line.off) % (LANE + 3))

    for (let k = 0; k < line.len; k += 1) {
      const fade = Math.min(2, Math.floor((k / line.len) * 3))
      plot(c, head + k, line.y, C.trail[fade] ?? C.trail[2])
    }
  }
}

const poof = (c: Canvas, x: number, age: number) => {
  const step = Math.min(POOF.length - 1, Math.floor(age / 4))
  const rise = age >= 9 ? 1 : 0

  for (const [dx, dy] of POOF[step] ?? []) {
    plot(c, x + 2 + dx, GROUND - 1 + dy - rise, C.puff[step] ?? C.puff[2])
  }
}

const dust = (c: Canvas, left: number, right: number) => {
  plot(c, left, GROUND, C.dust)
  plot(c, right, GROUND, C.dust)
}

type Eyes = 'open' | 'left' | 'right' | 'up' | 'blink' | 'sleep' | 'happy' | 'wide' | 'dizzy' | 'sad'
type Mouth = 'smile' | 'open' | 'o' | 'wavy' | 'none'
type Arm = 'rest' | 'swing' | 'up' | 'high' | 'wave' | 'hold' | 'pen' | 'tap'
type Feet = 'stand' | 'left' | 'right' | 'splay' | 'none'

// What the lead is doing on a frame: one of its own acts, or a reaction that
// takes over (a question for the person, a flinch, a goodbye).
type Act = LeadAct | 'ask' | 'oops' | 'pet' | Goodbye

// How the lead holds itself on one frame of an act.
type Pose = {
  dx: number
  dy: number
  sq: number // 1 squashes the head down onto the body, -1 stretches it up
  lean: number // a dash leans the head forward
  eyes: Eyes
  mouth: Mouth
  arm: Arm
  feet: Feet
  cheeks: number
  isSplayed: boolean // the ears fly out, a beat behind the body
  tailEvery: number // ticks between swishes
  phase: number // the step of a trot
}

const LEAVE_AT = 32 // a goodbye's tick at which the lead walks off

const leadPose = (frame: number, act: Act, t: number): Pose => {
  const p: Pose = {
    dx: 0,
    dy: 0,
    sq: 0,
    lean: 0,
    eyes: 'open',
    mouth: 'smile',
    arm: 'rest',
    feet: 'stand',
    cheeks: C.blush,
    isSplayed: false,
    tailEvery: 5,
    phase: 0,
  }

  // A trot (left, both, right, both): up a pixel on each single foot.
  const trot = (every: number) => {
    const phase = Math.floor(t / every) % 4
    p.phase = phase
    p.feet = phase === 0 ? 'left' : phase === 2 ? 'right' : 'stand'
    p.dy = phase % 2 === 0 ? -1 : 0
    p.isSplayed = phase % 2 === 1
    p.arm = 'swing'
    p.tailEvery = 2
  }

  // A hop: a crouch, a stretch on the way up, a squash where it lands.
  const leap = () => {
    const f = LEAP[t % LEAP.length] ?? LEAP[0]
    p.dy = f.dy
    p.sq = f.sq
    p.feet = f.sq > 0 ? 'splay' : 'stand'
    p.isSplayed = f.dy < 0
    p.arm = f.dy < 0 ? 'up' : 'rest'
    p.mouth = f.dy < 0 ? 'open' : 'smile'
    p.tailEvery = 2
  }

  // The end of a goodbye: off to the right, out of the drawing.
  const walkOff = () => {
    trot(2)
    p.dx = t - LEAVE_AT
  }

  if (act === 'run') {
    trot(3)
  } else if (act === 'dash') {
    trot(2)
    p.lean = 1
    p.tailEvery = 1
  } else if (act === 'hop') {
    leap()
  } else if (act === 'look') {
    p.eyes = s.mode === 'thinking' ? 'up' : Math.floor(t / 8) % 2 === 0 ? 'left' : 'right'
  } else if (act === 'turn') {
    p.eyes = 'right' // drawn flipped: back at the crew
    p.arm = 'wave'
  } else if (act === 'wave') {
    p.arm = 'wave'
    p.mouth = 'open'
    p.cheeks = C.glow
  } else if (act === 'sleep') {
    p.dy = 1
    p.sq = frame % 32 < 16 ? 0 : 1 // breathing
    p.feet = 'none'
    p.eyes = 'sleep'
    p.mouth = 'none'
    p.tailEvery = 14
  } else if (act === 'peek') {
    p.dy = 1
    p.feet = 'none'
    p.eyes = 'left' // at the crew
  } else if (act === 'stretch') {
    p.sq = -1
    p.arm = 'high'
    p.eyes = 'happy'
    p.mouth = 'open'
    p.cheeks = C.glow
  } else if (act === 'tool') {
    const kind = currentTool()
    p.eyes = kind === 'web' ? 'up' : 'right'
    p.arm = kind === 'edit' ? 'pen' : kind === 'shell' ? 'tap' : kind === 'web' ? 'high' : 'hold'
  } else if (act === 'ask') {
    // Turned to the person, waving: it waits on them.
    p.mouth = 'o'
    p.arm = 'wave'
  } else if (act === 'pet') {
    // A happy wiggle, ears bouncing.
    p.dx = Math.floor(t / 2) % 2
    p.eyes = 'happy'
    p.mouth = 'open'
    p.arm = 'up'
    p.cheeks = C.glow
    p.isSplayed = Math.floor(t / 3) % 2 === 0
    p.tailEvery = 1
  } else if (act === 'oops') {
    if (t < 3) {
      p.dx = -1
      p.sq = 1
      p.feet = 'splay'
    }

    p.eyes = 'wide'
    p.mouth = 'wavy'
    p.arm = t < 6 ? 'up' : 'rest'
    p.cheeks = C.body
  } else if (act === 'cheer') {
    if (t < 20) {
      leap()
      p.arm = p.dy < 0 ? 'high' : 'up'
      p.mouth = 'open'
    } else if (t < LEAVE_AT) {
      p.arm = 'wave'
      p.mouth = 'open'
    } else {
      walkOff()
    }

    p.eyes = t < LEAVE_AT ? 'happy' : 'open'
    p.cheeks = C.glow
  } else if (act === 'dizzy') {
    if (t < 20) {
      p.dx = [0, 1, 0, -1][Math.floor(t / 4) % 4] ?? 0
      p.eyes = 'dizzy'
      p.mouth = 'o'
      p.arm = Math.floor(t / 3) % 2 ? 'up' : 'rest'
    } else if (t < LEAVE_AT) {
      p.arm = 'wave'
    } else {
      walkOff()
    }
  } else if (act === 'slump') {
    if (t < LEAVE_AT) {
      p.dy = 1
      p.feet = 'none'
      p.eyes = 'sad'
      p.mouth = 'wavy'
      p.isSplayed = true // ears down
      p.tailEvery = 20
    } else {
      walkOff()
    }

    p.cheeks = C.body
  }

  const isLooking = p.eyes === 'open' || p.eyes === 'left' || p.eyes === 'right'

  if (isLooking && isBlinking(frame, lead.blinkAt)) {
    p.eyes = 'blink'
  }

  return p
}

// Each 2 x 2 eye, row by row: open with a shine pixel, glancing, shut.
const EYE_CELLS: Record<Exclude<Eyes, 'up' | 'dizzy'>, readonly [number, number, number, number]> = {
  open: [C.shine, C.eye, C.eye, C.eye],
  left: [C.eye, C.shine, C.eye, C.shine],
  right: [C.shine, C.eye, C.shine, C.eye],
  blink: [C.body, C.body, C.eye, C.eye],
  sleep: [C.body, C.body, C.shade, C.shade],
  happy: [C.eye, C.eye, C.body, C.body],
  wide: [C.shine, C.shine, C.shine, C.eye],
  sad: [C.body, C.body, C.eye, C.eye],
}

const drawEyes = (c: Canvas, frame: number, x0: number, y0: number, eyes: Eyes) => {
  EYES.forEach((ex, i) => {
    // Looking up lifts the open eye a pixel.
    const y = y0 + 3 - (eyes === 'up' ? 1 : 0)
    let cells: readonly [number, number, number, number]

    if (eyes === 'dizzy') {
      // Swirling: the pupil goes round.
      cells =
        Math.floor(frame / 2) % 2
          ? [C.eye, C.body, C.body, C.eye]
          : [C.body, C.eye, C.eye, C.body]
    } else {
      cells = EYE_CELLS[eyes === 'up' ? 'open' : eyes]
    }

    const [a, b, d, e] = cells
    plot(c, x0 + ex, y, a)
    plot(c, x0 + ex + 1, y, b)
    plot(c, x0 + ex, y + 1, d)
    plot(c, x0 + ex + 1, y + 1, e)

    // Worried brows, raised in the middle.
    if (eyes === 'sad') {
      plot(c, x0 + ex + (i === 0 ? 1 : 0), y - 1, C.shade)
    }
  })
}

// Glyphs drawn beside the lead, 3 wide: a question and a fright.
const QUESTION = ['###', '..#', '.##', '...', '.#.']
const HEART = [[0, 0], [2, 0], [0, 1], [1, 1], [2, 1], [1, 2]] as const
const ORBIT = [[0, 0], [2, -1], [4, -2], [6, -1], [8, 0], [4, -1]] as const

const glyph = (c: Canvas, rows: readonly string[], x: number, y: number, color: number) => {
  rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx += 1) {
      if (row[rx] === '#') {
        plot(c, x + rx, y + ry, color)
      }
    }
  })
}

// What the lead holds while a tool runs, in the columns in front of it.
const drawProp = (c: Canvas, frame: number, t: number, y0: number, kind: ToolKind) => {
  if (kind === 'search') {
    // A magnifier, swept to and fro, its lens glinting now and then.
    const lx = 10 + ([0, 1, 1, 0][Math.floor(t / 5) % 4] ?? 0)
    const ly = y0 + 1

    for (const [dx, dy] of [[1, 0], [0, 1], [2, 1], [1, 2]] as const) {
      plot(c, lx + dx, ly + dy, C.rim)
    }

    plot(c, lx + 1, ly + 1, t % 10 < 2 ? C.shine : C.lens)
    plot(c, lx, ly + 2, C.wood)
    plot(c, lx - 1, ly + 3, C.wood)
  } else if (kind === 'edit') {
    // A pencil scribbling a line along the ground.
    const w = Math.floor(frame / 2) % 2
    plot(c, 9 + w, y0 + 6, C.eye)
    plot(c, 10 + w, y0 + 5, C.pencil)
    plot(c, 11 + w, y0 + 4, C.pencil)
    plot(c, 12 + w, y0 + 3, C.ear)

    for (let i = 0; i < Math.min(4, Math.floor(t / 3) % 6); i += 1) {
      plot(c, 9 + i, GROUND, C.ink)
    }
  } else if (kind === 'web') {
    // A globe held up, turning.
    const k = Math.floor(frame / 4) % 3

    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]] as const) {
      const isLand = (dy === 1 && dx === k) || (dx === 1 && dy === (k === 0 ? 2 : k === 2 ? 0 : -1))
      plot(c, 9 + dx, y0 + dy, isLand ? C.land : C.ocean)
    }
  } else {
    // A little keyboard on the ground, its keys lighting up as it types.
    const lit = frame % 2 === 0 ? Math.floor(noise(frame, 7) * 4) : -1

    for (let i = 0; i < 4; i += 1) {
      plot(c, 9 + i, GROUND, i === lit ? C.keyLit : C.key)
    }
  }
}

// The lead in a canvas of its own, facing right, so a turn can flip it whole.
const leadSprite = (frame: number, act: Act, t: number, site: Site): Canvas => {
  const c = canvas(LEAD_W)
  const p = leadPose(frame, act, t)
  const x0 = p.dx
  const y0 = LEAD_TOP + p.dy
  const rowY = (r: number) => y0 + r + (r < 3 ? p.sq : 0)
  const rowX = (r: number) => x0 + (r < 3 ? p.lean : 0)

  // The tail, behind the body.
  const tail = TAIL[Math.floor(frame / p.tailEvery) % TAIL.length] ?? TAIL[0]

  tail.forEach(([tx, ty], i) => plot(c, x0 + tx, y0 + ty, i === tail.length - 1 ? C.light : C.shade))

  // The body, bottom up, so a squash lays the head over the chest.
  for (let r = LEAD.length - 1; r >= 0; r -= 1) {
    const row = LEAD[r] ?? ''

    for (let x = 0; x < row.length; x += 1) {
      const color = row[x] === 'B' ? C.body : row[x] === 'I' ? C.ear : undefined

      if (color === undefined) {
        continue
      }

      plot(c, rowX(r) + x, rowY(r), color)

      // A stretch opens a gap under the head: the neck fills it.
      if (p.sq < 0 && r === 2) {
        plot(c, x0 + x, y0 + r, color)
      }
    }
  }

  // A squash spreads the bottom wider; a stretch draws it in.
  if (p.sq > 0) {
    plot(c, x0 + 1, y0 + 6, C.body)
    plot(c, x0 + 7, y0 + 6, C.body)
  } else if (p.sq < 0) {
    plot(c, x0 + 2, y0 + 6, NONE)
    plot(c, x0 + 6, y0 + 6, NONE)
  }

  EARS.forEach((ex, i) => {
    const fling = p.isSplayed ? (i === 0 ? -1 : 1) : 0
    plot(c, rowX(0) + ex + fling, rowY(0), C.body)
  })

  // The face: cheeks, eyes, mouth.
  for (const cx of CHEEKS) {
    plot(c, x0 + cx, y0 + 5, p.cheeks)
  }

  drawEyes(c, frame, x0, y0, p.eyes)

  const [mx, my] = MOUTH

  if (p.mouth === 'smile' || p.mouth === 'open') {
    plot(c, x0 + mx, y0 + my, C.mouth)
  }

  if (p.mouth === 'open') {
    plot(c, x0 + mx, y0 + my + 1, C.tongue)
  } else if (p.mouth === 'o') {
    plot(c, x0 + mx, y0 + my, C.eye)
  } else if (p.mouth === 'wavy') {
    const k = Math.floor(frame / 3) % 2
    plot(c, x0 + mx - 1, y0 + my + k, C.mouth)
    plot(c, x0 + mx, y0 + my + 1 - k, C.mouth)
    plot(c, x0 + mx + 1, y0 + my + k, C.mouth)
  }

  // The arm: swinging, up, waving, holding something, or tapping keys.
  const arm = (point: readonly [number, number], lift = 0) =>
    plot(c, x0 + point[0], y0 + point[1] - lift, C.shade)

  if (p.arm === 'swing') {
    arm(ARM.rest, p.phase < 2 ? 1 : 0)
  } else if (p.arm === 'up' || p.arm === 'hold') {
    arm(ARM.up)
  } else if (p.arm === 'high') {
    arm(ARM.up)
    arm(ARM.high)
  } else if (p.arm === 'wave') {
    arm(ARM.up)

    if (Math.floor(t / 3) % 2 === 0) {
      arm(ARM.high)
    }
  } else if (p.arm === 'pen') {
    arm([8, 4])
  } else if (p.arm === 'tap') {
    arm(frame % 4 < 2 ? [8, 5] : [8, 6])
  } else {
    arm(ARM.rest)
  }

  // Feet: a trot lifts one at a time, a landing spreads them, sitting hides them.
  const feet = y0 + 7
  const [left = 3, right = 5] = FEET

  if (p.feet === 'splay') {
    plot(c, x0 + left - 1, feet, C.shade)
    plot(c, x0 + right + 1, feet, C.shade)
  } else if (p.feet !== 'none') {
    if (p.feet !== 'right') {
      plot(c, x0 + left, feet, C.shade)
    }

    if (p.feet !== 'left') {
      plot(c, x0 + right, feet, C.shade)
    }
  }

  if (p.sq > 0 && p.feet === 'splay' && act !== 'oops') {
    dust(c, x0 + 1, x0 + 7)
  }

  // What is on its mind, in the row over its head and the columns before it.
  if (act === 'tool') {
    const kind = currentTool()

    if (kind !== undefined) {
      drawProp(c, frame, t, y0, kind)
    }
  } else if (act === 'ask') {
    glyph(c, QUESTION, 10, LEAD_TOP - 2, Math.floor(frame / 4) % 3 === 0 ? C.spark[2] : C.spark[0])
  } else if (act === 'pet') {
    // Hearts floating up, one after another.
    const rise = Math.floor((t % 12) / 3)

    for (const [dx, dy] of HEART) {
      plot(c, 10 + dx, LEAD_TOP + 1 - rise + dy, C.heart)
    }
  } else if (act === 'oops') {
    // A sweat drop runs down, and a "!" flashes.
    plot(c, x0 + 8, y0 + (Math.floor(t / 3) % 4), C.sweat)

    if (t % 20 < 12) {
      glyph(c, ['#', '#', '#', '.', '#'], 10, LEAD_TOP - 2, C.spark[0])
    }
  } else if (act === 'cheer' && t < LEAVE_AT) {
    // Confetti, then a heart floating up.
    if (t < 20) {
      for (let i = 0; i < 5; i += 1) {
        const x = (i * 7 + Math.floor(frame / 4) * 3) % LEAD_W
        const y = (Math.floor(frame / 2) + i * 3) % 6

        // Around the lead, never over it.
        if ((c.px[y * LEAD_W + x] ?? NONE) === NONE) {
          plot(c, x, y, C.spark[i % C.spark.length] ?? C.spark[0])
        }
      }
    } else {
      const rise = Math.floor((t - 20) / 3)

      for (const [dx, dy] of HEART) {
        plot(c, 10 + dx, y0 + 1 - rise + dy, C.heart)
      }
    }
  } else if (act === 'dizzy' && t < 20) {
    // Stars going round its head.
    const i = Math.floor(frame / 2) % ORBIT.length
    const a = ORBIT[i] ?? ORBIT[0]
    const b = ORBIT[(i + 3) % ORBIT.length] ?? ORBIT[0]
    plot(c, x0 + a[0], y0 + a[1], C.spark[0])
    plot(c, x0 + b[0], y0 + b[1], C.spark[2])
  } else if (act === 'slump' && t < LEAVE_AT) {
    // A small rain cloud over its head.
    for (let x = 2; x <= 6; x += 1) {
      plot(c, x0 + x, LEAD_TOP - 2, C.cloud)
    }

    const k = Math.floor(frame / 3) % 2
    plot(c, x0 + 3 + k * 2, LEAD_TOP - 1, C.sweat)
  } else if (act === 'sleep') {
    for (const lag of [0, 12]) {
      const age = (t + lag) % 24

      if (age < 18) {
        const rise = Math.floor(age / 6)
        plot(c, 8 + Math.floor(age / 9), y0 - rise, C.zz[rise] ?? C.zz[2])
      }
    }
  } else if (site === 'spinner' && act !== 'hop') {
    if (lead.hasIdea && t > 4) {
      // A bulb lights up between its ears.
      if (t < 10 ? t % 2 === 0 : true) {
        plot(c, 4, y0, C.bulb)
      }
    } else if (s.mode === 'thinking') {
      const k = frame % 18

      if (k < 12) {
        plot(c, 8, LEAD_TOP - 1, C.thought)
      }

      if (k >= 6) {
        plot(c, 9, LEAD_TOP - 2, C.thought)
      }
    } else if (s.mode === 'tool-use' && noise(frame, 1) < 0.4) {
      const spots = [
        [9, LEAD_TOP - 1],
        [8, LEAD_TOP - 2],
        [9, LEAD_TOP - 2],
      ] as const
      const spot = spots[Math.floor(noise(frame, 2) * spots.length)] ?? spots[0]
      const color = C.spark[Math.floor(noise(frame, 3) * C.spark.length)] ?? C.spark[0]
      plot(c, spot[0], spot[1], color)
    }
  }

  return c
}

// What the lead does on this frame, and since when: a goodbye on its own
// site, a nap in the band, a question or a flinch, else its own act.
const leadAct = (frame: number, site: Site): { act: Act; t: number } => {
  const bye = s.goodbye

  if (site === 'goodbye' && bye !== undefined) {
    return { act: bye.kind, t: frame - bye.at }
  }

  // Petted: happy, or dizzy when it is too much.
  if (frame - s.petAt < PET_TICKS) {
    return { act: s.pets.length >= FUSS_PETS ? 'dizzy' : 'pet', t: frame - s.petAt }
  }

  if (site === 'band' && !lead.isResting) {
    return { act: 'sleep', t: frame - lead.actAt }
  }

  if (s.asking.size > 0) {
    return { act: 'ask', t: frame - s.askAt }
  }

  if (frame - s.oopsAt < OOPS_TICKS) {
    return { act: 'oops', t: frame - s.oopsAt }
  }

  return { act: lead.act, t: frame - lead.actAt }
}

const drawLead = (c: Canvas, frame: number, x0: number, site: Site) => {
  const { act, t } = leadAct(frame, site)
  const art = leadSprite(frame, act, t, site)
  const isFlipped = act === 'turn'

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < LEAD_W; x += 1) {
      const color = art.px[y * LEAD_W + x] ?? NONE

      // A turn flips the lead itself, not what stands in front of it.
      if (color !== NONE) {
        plot(c, x0 + (isFlipped && x < SPRITE_W ? SPRITE_W - 1 - x : x), y, color)
      }
    }
  }
}

const drawAgent = (c: Canvas, frame: number, m: Member, x: number, lift: number) => {
  const t = frame - m.actAt
  const act = m.act
  const isWalking = act === 'walk' || act === 'carry'
  const phase = Math.floor((frame + m.offset) / 3) % 4
  const hop = act === 'hop' ? SMALL_HOP[t % SMALL_HOP.length] ?? 0 : 0
  const top = GROUND - 4 + lift + hop
  const light = mix(m.hue, 0xffffff, 0.35)
  const shade = mix(m.hue, 0x000000, 0.3)
  const eye = isBlinking(frame, m.blinkAt) ? m.hue : C.eye

  sprite(c, MINI, x, top, { e: light, b: m.hue, k: eye })

  // Arms: up with a box or a cheer, else swinging.
  if (act === 'carry') {
    for (let dx = 1; dx <= 3; dx += 1) {
      plot(c, x + dx, top - 1, C.box)
    }

    plot(c, x, top + 1, shade)
    plot(c, x + HELPER_W - 1, top + 1, shade)
  } else if (act === 'cheer') {
    const isUp = Math.floor(t / 2) % 2 === 0
    plot(c, x, isUp ? top + 1 : top + 3, shade)
    plot(c, x + HELPER_W - 1, isUp ? top + 3 : top + 1, shade)
  } else if (isWalking) {
    plot(c, x, phase < 2 ? top + 2 : top + 3, shade)
    plot(c, x + HELPER_W - 1, phase < 2 ? top + 3 : top + 2, shade)
  } else {
    plot(c, x, top + 3, shade)
    plot(c, x + HELPER_W - 1, top + 3, shade)
  }

  // Legs.
  if (!isWalking || phase !== 2) {
    plot(c, x + 1, top + 4, shade)
  }

  if (!isWalking || phase !== 0) {
    plot(c, x + 3, top + 4, shade)
  }

  if (act === 'hop' && t % SMALL_HOP.length === 4) {
    dust(c, x, x + HELPER_W - 1)
  }

  // A waiting agent taps its foot.
  if (m.isWaiting && Math.floor(frame / 4) % 2 === 0) {
    plot(c, x + 3, top + 4, NONE)
    plot(c, x + 4, top + 4, shade)
  }
}

const drawShell = (c: Canvas, frame: number, m: Member, x: number, lift: number) => {
  const t = frame - m.actAt
  const act = m.act
  const isWalking = act === 'walk'
  const phase = Math.floor((frame + m.offset) / 3) % 4
  const hop = act === 'hop' ? SMALL_HOP[t % SMALL_HOP.length] ?? 0 : 0
  const top = GROUND - 3 + lift + hop

  sprite(c, BOX, x, top, { f: SHELL.frame })

  // The screen: a line of output typed out, the cursor blinking, a scroll;
  // on its last ticks the result, green or red.
  const leftFor = m.leftAt === undefined ? undefined : frame - m.leftAt

  for (let i = 0; i < 3; i += 1) {
    let color: number = SHELL.screen

    if (leftFor !== undefined && m.outcome !== 'stop') {
      color = leftFor % 2 === 0 ? (m.outcome === 'fail' ? SHELL.fail : SHELL.ok) : SHELL.screen
    } else {
      const pos = Math.floor((frame + m.offset) / 2) % 7

      if (i < pos) {
        color = noise(frame + i, m.offset) < 0.75 ? SHELL.text : SHELL.dim
      } else if (i === pos) {
        color = frame % 6 < 3 ? SHELL.cursor : SHELL.screen
      }
    }

    plot(c, x + 1 + i, top + 1, color)
  }

  // Legs.
  if (!isWalking || phase !== 2) {
    plot(c, x + 1, top + 3, SHELL.leg)
  }

  if (!isWalking || phase !== 0) {
    plot(c, x + 3, top + 3, SHELL.leg)
  }
}

const drawMonitor = (c: Canvas, frame: number, m: Member, x: number, lift: number) => {
  const t = frame - m.actAt
  const sinceAlert = frame - m.alertAt
  const isAlert = sinceAlert >= 0 && sinceAlert < ALERT_TICKS
  const hop = isAlert && sinceAlert < SMALL_HOP.length * 2 ? SMALL_HOP[sinceAlert % SMALL_HOP.length] ?? 0 : 0
  const top = GROUND - 4 + lift + hop

  // The antenna: a slow red light on air, a quick yellow one on an event.
  let antenna: number = MONITOR.off

  if (isAlert) {
    antenna = frame % 2 === 0 ? MONITOR.alert : MONITOR.led
  } else if ((frame + m.offset * 2) % 24 < 4) {
    antenna = MONITOR.led
  }

  sprite(c, BOT, x, top, { a: antenna, p: MONITOR.shell })

  // The eye: scanning side to side, staring, or wide open on an event.
  const SCAN = [0, 1, 2, 1] as const
  let pupil = 1

  if (!isAlert && m.act === 'scan') {
    pupil = SCAN[Math.floor((frame + m.offset) / 6) % SCAN.length] ?? 1
  }

  const isShut = !isAlert && isBlinking(frame, m.blinkAt)

  for (let i = 0; i < 3; i += 1) {
    const color = isShut ? MONITOR.shell : i === pupil ? MONITOR.pupil : MONITOR.white
    plot(c, x + 1 + i, top + 2, color)
  }

  // Feet: stubby, shuffling now and then.
  const isShuffling = m.act === 'shuffle' && Math.floor(t / 3) % 2 === 0
  plot(c, x + 1, top + 4 - (isShuffling ? 1 : 0), MONITOR.leg)
  plot(c, x + 3, top + 4, MONITOR.leg)
}

const drawHelper = (c: Canvas, frame: number, m: Member, x: number) => {
  const age = frame - m.bornAt

  if (m.leftAt !== undefined) {
    const leftFor = frame - m.leftAt
    const flash = m.kind === 'shell' && m.outcome !== 'stop' ? FLASH_TICKS : 0

    if (leftFor >= flash) {
      poof(c, x, leftFor - flash)

      return
    }
  }

  // A newcomer drops in from above and lands in a puff of dust.
  const lift = age < ARRIVE_TICKS ? -(ARRIVE_TICKS - age) : 0

  if (age >= ARRIVE_TICKS && age < ARRIVE_TICKS + 3) {
    dust(c, x - 1, x + HELPER_W)
  }

  if (m.kind === 'agent') {
    drawAgent(c, frame, m, x, lift)
  } else if (m.kind === 'shell') {
    drawShell(c, frame, m, x, lift)
  } else {
    drawMonitor(c, frame, m, x, lift)
  }
}

const drawMore = (c: Canvas, frame: number, x: number) => {
  const lit = Math.floor(frame / 4) % 3

  for (let i = 0; i < 3; i += 1) {
    plot(c, x + i, GROUND - 1, i === lit ? C.more[0] : C.more[1])
  }
}

const scene = (frame: number, mount: Mount): Canvas => {
  const c = canvas(mount.width)
  const isMoving =
    mount.site === 'spinner' && (lead.act === 'run' || lead.act === 'dash' || lead.act === 'hop')

  if (isMoving) {
    streaks(c, frame, lead.act === 'dash')
  }

  if (mount.more > 0) {
    drawMore(c, frame, LANE)
  }

  for (const slot of mount.slots) {
    const m = s.crew.get(slot.id)

    if (m !== undefined) {
      drawHelper(c, frame, m, slot.x)
    }
  }

  drawLead(c, frame, mount.width - LEAD_W, mount.site)

  return c
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const toBase64 = (bytes: Uint8Array): string => {
  let out = ''

  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)

    out += BASE64[(n >> 18) & 63]
    out += BASE64[(n >> 12) & 63]
    out += i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : '='
    out += i + 2 < bytes.length ? BASE64[n & 63] : '='
  }

  return out
}

// Pack two pixel rows into one cell row: half blocks, transparent = the
// terminal's own background.
const toCells = (c: Canvas): string => {
  const bytes = new Uint8Array(c.w * ROWS * 12)
  let at = 0

  const put = (value: number) => {
    bytes[at] = value & 255
    bytes[at + 1] = (value >>> 8) & 255
    bytes[at + 2] = (value >>> 16) & 255
    bytes[at + 3] = (value >>> 24) & 255
    at += 4
  }

  for (let cy = 0; cy < ROWS; cy += 1) {
    for (let cx = 0; cx < c.w; cx += 1) {
      const top = c.px[cy * 2 * c.w + cx] ?? NONE
      const bottom = c.px[(cy * 2 + 1) * c.w + cx] ?? NONE

      if (top === NONE && bottom === NONE) {
        put(0x20)
        put(DEFAULT)
        put(DEFAULT)
      } else if (bottom === NONE) {
        put(0x2580)
        put(top)
        put(DEFAULT)
      } else if (top === NONE) {
        put(0x2584)
        put(bottom)
        put(DEFAULT)
      } else if (top === bottom) {
        put(0x2588)
        put(top)
        put(DEFAULT)
      } else {
        put(0x2580)
        put(top)
        put(bottom)
      }
    }
  }

  return toBase64(bytes)
}

// ---------------------------------------------------------------- layout ---

const KIND_ORDER: Record<Kind, number> = { monitor: 0, shell: 1, agent: 2 }

// Left to right: speed lines, "..." for those past the cap, monitors, shells,
// subagents, and the lead at the right edge. `columns` caps the crew so it
// never takes more than its share of the row.
const layout = (site: Site, columns: number | undefined): Mount => {
  const share = columns === undefined ? Infinity : site === 'spinner' ? columns / 2 : columns
  const room = Math.floor((share - LANE - MORE_W - LEAD_W) / (HELPER_W + GAP))
  const cap = Math.max(0, Math.min(MAX_HELPERS, room))
  const helpers = [...s.crew.values()].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.bornAt - b.bornAt,
  )
  const shown = helpers.slice(Math.max(0, helpers.length - cap))
  const more = helpers.length - shown.length
  let x = LANE + (more > 0 ? MORE_W : 0)

  const slots = shown.map(m => {
    const slot = { id: m.id, x }
    x += HELPER_W + GAP

    return slot
  })

  return { site, key: site === 'spinner' ? 'critter' : 'crew', slots, more, width: x + LEAD_W, denied: 0 }
}

// ------------------------------------------------------------------ timer ---

const stop = () => {
  s.timer?.cancel()
  s.timer = null
  s.idle = 0
  s.goodbye = undefined // nothing drew it: it is not played late
}

// Every drawing asks again: the working row, the band, the closing line.
const redraw = ($: EngineInterface) => {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // Drawn at the next change instead.
  }
}

const endGoodbye = ($: EngineInterface) => {
  const bye = s.goodbye

  if (bye === undefined) {
    return
  }

  s.goodbye = undefined

  if (bye.requestId !== undefined) {
    s.mounted.delete(bye.requestId)
  }

  redraw($)
}

const step = async ($: EngineInterface) => {
  if (s.isBusy) {
    return
  }

  s.isBusy = true

  try {
    s.frame += 1
    advance(s.frame)

    // A pet ended: the band may let the lead go.
    if (s.frame - s.petAt === PET_TICKS) {
      s.isDirty = true
    }

    const bye = s.goodbye

    if (bye !== undefined) {
      const age = s.frame - bye.at

      if (age >= GOODBYE_TICKS) {
        endGoodbye($)
      } else if (age === CLAIM_TICKS && bye.requestId === undefined) {
        // No closing line drew it: the band above the prompt does.
        s.isDirty = true
      }
    }

    for (const m of [...s.crew.values()]) {
      const flash = m.kind === 'shell' && m.outcome !== 'stop' ? FLASH_TICKS : 0

      if (m.leftAt !== undefined && s.frame - m.leftAt >= flash + LEAVE_TICKS) {
        s.crew.delete(m.id)
        s.isDirty = true
      }
    }

    if (s.isDirty) {
      s.isDirty = false
      $.ui.invalidate('ui.render')
    }

    if (s.frame % SYNC_TICKS === 0) {
      void syncAgents($)
    }

    if (s.mounted.size === 0) {
      s.idle += 1

      if (s.idle > IDLE_TICKS) {
        stop()
      }

      return
    }

    s.idle = 0

    for (const [id, mount] of [...s.mounted]) {
      const cells = toCells(scene(s.frame, mount))
      const result = await $.ui.blit({ requestId: id, key: mount.key, cells })

      if (result.deny === undefined) {
        mount.denied = 0
      } else if (mount.denied + 1 >= GRACE_TICKS) {
        s.mounted.delete(id)
      } else {
        mount.denied += 1
      }
    }
  } catch {
    // Not mounted for a moment (a resize): next tick.
  } finally {
    s.isBusy = false
  }
}

const start = ($: EngineInterface) => {
  if (s.timer !== null) {
    return
  }

  try {
    s.timer = $.clock.every(TICK_MS, () => {
      void step($)
    })
  } catch {
    // No timer here: the crew stands still instead.
  }
}

// ------------------------------------------------------------ bookkeeping ---

const join = ($: EngineInterface, id: string, kind: Kind, label?: string) => {
  const known = s.crew.get(id)

  if (known !== undefined) {
    known.label = label ?? known.label

    // Back before its puff finished (a teammate's next turn): stay.
    known.leftAt = undefined
    known.outcome = undefined
    known.isDone = false

    return
  }

  const h = hash(id)

  s.crew.set(id, {
    id,
    kind,
    label,
    hue: AGENT_HUES[h % AGENT_HUES.length] ?? C.body,
    offset: h % 12,
    bornAt: s.frame,
    leftAt: undefined,
    outcome: undefined,
    isWaiting: false,
    isDone: false,
    alertAt: -Infinity,
    act: kind === 'monitor' ? 'scan' : 'walk',
    actAt: s.frame,
    actUntil: s.frame + between(10, 30),
    blinkAt: s.frame + between(20, 80),
  })
  s.isDirty = true
  start($)
  chirp($, 'pop')
}

const leave = ($: EngineInterface, id: string, outcome: Outcome) => {
  const m = s.crew.get(id)

  if (m === undefined || m.leftAt !== undefined) {
    return
  }

  m.leftAt = s.frame
  m.outcome = outcome
  start($)
}

const LIVE = new Set<string>(['pending', 'running', 'waiting'])

// The agent list is the truth about subagents: join the live ones, and let go
// of those it calls ended (or has not named for a while).
const syncAgents = async ($: EngineInterface) => {
  if (s.isSyncing) {
    return
  }

  s.isSyncing = true

  try {
    const agents = await $.agent.list()
    const byId = new Map(agents.map(agent => [agent.id, agent]))

    for (const agent of agents) {
      if (!LIVE.has(agent.status)) {
        continue
      }

      join($, agent.id, 'agent', agent.description || agent.name)

      const m = s.crew.get(agent.id)
      const isWaiting = agent.status === 'waiting'

      if (m !== undefined && m.isWaiting !== isWaiting) {
        m.isWaiting = isWaiting
        m.actUntil = s.frame
      }
    }

    for (const m of s.crew.values()) {
      if (m.kind !== 'agent' || m.leftAt !== undefined) {
        continue
      }

      const agent = byId.get(m.id)

      const isGone =
        agent === undefined
          ? m.isDone || s.frame - m.bornAt > AGENT_GRACE_TICKS
          : !LIVE.has(agent.status)

      if (isGone) {
        leave($, m.id, agent?.status === 'failed' ? 'fail' : agent?.status === 'killed' ? 'stop' : 'ok')
      }
    }
  } catch {
    // No agent list here: turn.start and turn.complete keep the count.
  } finally {
    s.isSyncing = false
  }
}

// A subagent's turn ended: gone, or only waiting? The list says, now and at
// every check after.
const doneAgent = ($: EngineInterface, m: Member) => {
  m.isDone = true
  start($)
  void syncAgents($)
}

const field = (value: unknown, key: string): string | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }

  const found: unknown = (value as Record<string, unknown>)[key]

  return typeof found === 'string' && found !== '' ? found : undefined
}

// A finished tool call: a command sent to the background (asked for, ctrl+b,
// or past its timeout), a monitor armed, a task stopped.
const noteTool = ($: EngineInterface, tool: string, input: unknown, response: unknown) => {
  if (tool === 'Bash' || tool === 'PowerShell') {
    const id = field(response, 'backgroundTaskId')

    if (id !== undefined) {
      join($, id, 'shell', field(input, 'description') ?? field(input, 'command'))
    }
  } else if (tool === 'Monitor') {
    const id = field(response, 'taskId')

    if (id !== undefined) {
      join($, id, 'monitor', field(input, 'description') ?? field(input, 'command'))
    }
  } else if (tool === 'TaskStop' || tool === 'KillShell' || tool === 'KillBash') {
    const id = field(response, 'task_id') ?? field(response, 'shell_id')

    if (id !== undefined) {
      leave($, id, 'stop')
    }
  }
}

// What the lead holds while a tool runs.
const TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  Grep: 'search',
  Glob: 'search',
  Read: 'search',
  LS: 'search',
  ToolSearch: 'search',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  WebFetch: 'web',
  WebSearch: 'web',
  Bash: 'shell',
  PowerShell: 'shell',
}

// The latest tool still running that the lead has a prop for, or the one it
// put down a moment ago.
const currentTool = (): ToolKind | undefined => {
  let kind: ToolKind | undefined

  for (const row of s.tools.values()) {
    if (row.kind !== undefined) {
      kind = row.kind
    }
  }

  if (kind === undefined && s.held !== undefined && s.frame < s.held.until) {
    kind = s.held.kind
  }

  return kind
}

// The tool that started last and is still running, by name.
const runningTool = (): string | undefined => {
  let tool: string | undefined

  for (const row of s.tools.values()) {
    tool = row.tool
  }

  return tool
}

const QUESTION_KEY = 'question' // the AskUserQuestion dialog, in s.asking

// A tool row in the transcript, drawn again as its call resolves. Only a call
// watched from its start counts, so the old rows of a resumed transcript
// bring nobody and startle nobody.
const watchRow = (
  $: EngineInterface,
  rowId: string,
  tool: string,
  isRunning: boolean,
  isFailed: boolean,
  input: unknown,
  output: unknown,
) => {
  if (isRunning) {
    if (!s.tools.has(rowId)) {
      const kind = TOOL_KINDS[tool]
      s.tools.set(rowId, { tool, kind })

      // A new prop: the lead picks it up at once.
      if (kind !== undefined && !lead.isResting) {
        lead.act = 'tool'
        lead.actAt = s.frame
        lead.actUntil = s.frame + between(30, 70)
      }
    }

    return
  }

  const kind = s.tools.get(rowId)?.kind

  if (!s.tools.delete(rowId)) {
    return
  }

  if (kind !== undefined) {
    s.held = { kind, until: s.frame + HOLD_TICKS }
  }

  s.asking.delete(rowId)

  if (tool === 'AskUserQuestion') {
    s.asking.delete(QUESTION_KEY)
  }

  if (isFailed) {
    s.oopsAt = s.frame
    start($)
    chirp($, 'oops')
  }

  noteTool($, tool, input, output)
}

// A call waits on the person: the lead holds up a "?" until it runs or ends.
const ask = ($: EngineInterface, id: string) => {
  if (s.asking.has(id)) {
    return
  }

  if (s.asking.size === 0) {
    s.askAt = s.frame
    chirp($, 'ask')
  }

  s.asking.set(id, s.frame)
  start($)
}

const GOODBYES: Readonly<Record<string, Goodbye>> = {
  answer: 'cheer',
  aborted: 'dizzy',
  error: 'slump',
  refusal: 'slump',
}

// The turn ended: the lead says goodbye on the turn's closing line ("Baked
// for 3s"), or in the band if no closing line shows up.
const sayGoodbye = ($: EngineInterface, reason: string) => {
  if (s.isHidden) {
    if (s.crew.size === 0) {
      stop()
    }

    return
  }

  const kind = GOODBYES[reason] ?? 'cheer'
  s.goodbye = { kind, at: s.frame, requestId: undefined }
  start($)
  chirp($, kind === 'slump' ? 'oops' : kind)
  redraw($) // the closing line may be drawn already
}

// Closing lines seen, by render id, with the tick each was first drawn on: a
// line drawn again as it scrolls is never the turn that just ended.
const closings = new Map<string, number>()

const statusOutcome = (status: string): Outcome =>
  status === 'completed' ? 'ok' : status === 'failed' ? 'fail' : 'stop'

// Notification rows heard, by render id: a row is drawn again as it scrolls.
const heardRows = new Set<string>()

// A task notification: one with a status says the task ended; a monitor's
// without one is an event it saw.
const noteTask = ($: EngineInterface, id: string, status: string | undefined) => {
  const m = s.crew.get(id)

  if (m === undefined) {
    return
  }

  if (m.kind === 'agent') {
    // A subagent's "completed" also comes when it only stopped to wait on
    // background work of its own: ask the agent list instead.
    doneAgent($, m)
  } else if (status !== undefined) {
    leave($, id, statusOutcome(status))
  } else if (m.kind === 'monitor') {
    m.alertAt = s.frame
    start($)
  }
}

// ------------------------------------------------------------------ sound ---

// Tiny chiptune clips (sounds/*.wav, made by sounds/make.mjs), off until
// `/critter sound on`, which holds for every session after. One at a time,
// at most every 2 s, never while the crew is hidden. macOS plays them; a
// terminal elsewhere has no player and stays quiet.
type Sound = 'pet' | 'cheer' | 'oops' | 'pop' | 'ask' | 'dizzy'

const SOUND_KEY = 'sound'
const SOUND_GAP_TICKS = 30
const SOUND_GAIN = 0.5

const chirp = ($: EngineInterface, sound: Sound) => {
  if (!s.isSoundOn || s.isHidden || s.frame - s.soundAt < SOUND_GAP_TICKS) {
    return
  }

  s.soundAt = s.frame

  try {
    $.audio.play({ asset: `sounds/${sound}.wav` }, { gain: SOUND_GAIN }).catch(() => {
      // No player here: quiet.
    })
  } catch {
    // No sound here: quiet.
  }
}

const readSound = async ($: EngineInterface) => {
  try {
    s.isSoundOn = (await $.store.get(SOUND_KEY)) === true
  } catch {
    // No store here: quiet, as by default.
  }
}

const setSound = async ($: EngineInterface, isOn: boolean) => {
  s.isSoundOn = isOn
  s.soundAt = -Infinity

  try {
    await $.store.set(SOUND_KEY, isOn)
  } catch {
    // Not kept: this session still has the choice until a reload.
  }

  // A sample, so the person hears what they turned on.
  chirp($, 'pet')
}

// ----------------------------------------------------------------- toggle ---

// `/critter` hides the crew for the rest of a session (a small window, say)
// and brings it back. The sessions it is hidden in are kept in the plugin's
// store by id: a reload keeps the choice, a new session starts with the crew
// shown, and two sessions side by side each keep their own.
const HIDDEN_KEY = 'hiddenSessions'
const HIDDEN_KEEP = 20 // the most recent sessions remembered

const hiddenSessions = async ($: EngineInterface): Promise<string[]> => {
  const stored = await $.store.get(HIDDEN_KEY)

  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []
}

const readHidden = async ($: EngineInterface) => {
  try {
    const [id, ids] = await Promise.all([$.session.id(), hiddenSessions($)])
    s.isHidden = ids.includes(id)
  } catch {
    // No store or session id here: the crew shows, as it does by default.
  }
}

const setHidden = async ($: EngineInterface, isHidden: boolean) => {
  s.isHidden = isHidden

  if (isHidden) {
    s.mounted.clear()
  } else {
    start($)
  }

  try {
    // Every drawing asks again: the working row and the band.
    $.ui.invalidate('ui.render')

    const [id, ids] = await Promise.all([$.session.id(), hiddenSessions($)])
    const others = ids.filter(other => other !== id)
    await $.store.set(HIDDEN_KEY, isHidden ? [...others, id].slice(-HIDDEN_KEEP) : others)
  } catch {
    // Not kept: this session still has the choice until a reload.
  }
}

const USAGE =
  'Usage: /critter [on|off|pet|sound [on|off]]. With no argument it toggles the critter for ' +
  'this session; pet pets it; sound turns its sounds on or off.'

// A pet: a happy wiggle and hearts. Between turns the lead comes out in the
// band for it.
const pet = ($: EngineInterface) => {
  s.pets = [...s.pets.filter(at => s.frame - at < FUSS_TICKS), s.frame]
  s.petAt = s.frame
  start($)
  redraw($)
  chirp($, s.pets.length >= FUSS_PETS ? 'dizzy' : 'pet')
}

const toggle = async ($: EngineInterface, args: string): Promise<{ text: string }> => {
  const [word = '', option = '', ...rest] = args.trim().toLowerCase().split(/\s+/)
  let isHidden: boolean

  if (word === 'sound' && rest.length === 0 && (option === '' || option === 'on' || option === 'off')) {
    const isOn = option === '' ? !s.isSoundOn : option === 'on'
    await setSound($, isOn)

    return {
      text: isOn
        ? 'Critter sounds on, in every session. /critter sound off mutes them.'
        : 'Critter sounds off.',
    }
  }

  if (option !== '') {
    return { text: USAGE }
  }

  if (word === 'pet') {
    if (s.isHidden) {
      return { text: 'The critter is hidden. /critter on brings it back.' }
    }

    pet($)

    return { text: '♥' }
  }

  if (word === '') {
    isHidden = !s.isHidden
  } else if (word === 'off' || word === 'hide') {
    isHidden = true
  } else if (word === 'on' || word === 'show') {
    isHidden = false
  } else {
    return { text: USAGE }
  }

  await setHidden($, isHidden)

  return {
    text: isHidden
      ? 'Critter hidden for this session. /critter brings it back.'
      : 'Critter shown. /critter off hides it again.',
  }
}

// ------------------------------------------------------------------ card ---

const MODE_WORDS: Readonly<Record<Mode, string>> = {
  requesting: 'getting started',
  responding: 'writing',
  thinking: 'thinking',
  'tool-input': 'preparing a tool call',
  'tool-use': 'running a tool',
}

// What the hover card says: what Claude is doing, then one line per kind of
// helper, how many and what they are on.
const cardLines = (site: Site): string[] => {
  const tool = runningTool()
  let head: string

  if (s.asking.size > 0) {
    head = 'Claude is waiting on you'
  } else if (site !== 'spinner') {
    head = 'Claude is resting'
  } else if (tool !== undefined) {
    head = `Claude is running ${tool}`
  } else {
    head = `Claude is ${MODE_WORDS[s.mode]}`
  }

  const lines = [head]
  const kinds: [Kind, string, string][] = [
    ['agent', 'subagent', 'subagents'],
    ['shell', 'background shell', 'background shells'],
    ['monitor', 'monitor', 'monitors'],
  ]

  for (const [kind, one, many] of kinds) {
    const members = [...s.crew.values()].filter(m => m.kind === kind && m.leftAt === undefined)

    if (members.length === 0) {
      continue
    }

    const names = members.flatMap(m => (m.label === undefined ? [] : [m.label])).join(' · ')
    lines.push(`${members.length} ${members.length === 1 ? one : many}${names === '' ? '' : `: ${names}`}`)
  }

  return lines
}

// Cut to the card's width and padded to it, so the line covers what is under it.
const fit = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width)

// The crew's drawing with its hover card: a pointer on the crew shows, to its
// left, what everyone is on and a button to pet the lead. No hook runs on a
// hover; the card is drawn with the crew and the surface reveals it.
type CardElements = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
  Raster: ElementConstructor<RasterProps>
}

const withCard = ($: EngineInterface, elements: CardElements, mount: Mount) => {
  const { Box, Text, Button, Raster } = elements
  const lines = cardLines(mount.site).slice(0, ROWS - 1)
  const room = Math.max(1, CARD_W - 6)

  return (
    <Box key="crew-hover" width={mount.width} height={ROWS}>
      <Raster key={mount.key} columns={mount.width} rows={ROWS} cells={toCells(scene(s.frame, mount))} />
      <Box
        position="absolute"
        right={mount.width + 1}
        bottom={0}
        width={CARD_W}
        flexDirection="column"
        display="none"
        hover={{ display: 'flex' }}
      >
        {lines.map((line, i) => (
          <Text key={`line-${i}`} color={i === 0 ? 'claude' : undefined} dimColor={i > 0} wrap="truncate-end">
            {fit(line, CARD_W)}
          </Text>
        ))}
        <Box>
          <Button key="pet" plain label="♥ pet" onPress={() => pet($)} />
          <Text>{' '.repeat(room)}</Text>
        </Box>
      </Box>
    </Box>
  )
}

// ------------------------------------------------------------------- mod ---

// Bookkeeping never stands in an event's way: a slip here costs a critter,
// not the event (these hooks only watch, so failing open is right).
const quietly = (work: () => void) => {
  try {
    work()
  } catch {
    // The crew is a picture; the next check puts it right.
  }
}

export const register: Register = on => {
  // Runs again on a reload: the command comes back, and so does the choice.
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'critter',
        description: 'Show or hide the working critter for this session',
        argumentHint: '[on|off|pet|sound]',
        immediate: true,
      })
    } catch {
      // No command here: the crew shows as before.
    }

    await readHidden($)
    await readSound($)

    return next(e)
  })

  on('command.run', { command: 'critter' }, ($, e) => toggle($, e.args))

  on('turn.start', ($, e, next) => {
    quietly(() => {
      if (e.agentId === undefined) {
        endGoodbye($)
        s.asking.clear()
        s.oopsAt = -Infinity
        start($)
      } else {
        join($, e.agentId, 'agent')
      }
    })

    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    quietly(() => {
      const m = e.agentId === undefined ? undefined : s.crew.get(e.agentId)

      if (m !== undefined) {
        doneAgent($, m)
      } else if (e.agentId === undefined) {
        s.asking.clear()
        s.tools.clear()
        s.held = undefined
        sayGoodbye($, e.reason)
      }
    })

    return next(e)
  })

  // Shells and monitors are read off the transcript's own rows: a security
  // plugin built into Claude Code may send the data events (tool results,
  // stored rows, Stop) on past the mod, but every row is drawn.

  // A tool call's row: a command sent to the background, a monitor armed, a
  // task stopped. The row is kept as the engine draws it.
  on('ui.render', { component: 'ToolUse' }, ($, e, next) => {
    quietly(() =>
      watchRow(
        $,
        e.props.tool_use_id,
        e.props.tool,
        e.props.isRunning,
        e.props.isErrored && !e.props.isInterrupted,
        e.props.input,
        e.props.output,
      ),
    )

    return next(e)
  })

  // Calls folded into one count line ("ran 2 shell commands"): each the same.
  on('ui.render', { component: 'ToolGroup' }, ($, e, next) => {
    quietly(() => {
      e.props.calls.forEach((call, i) => {
        const rowId = call.tool_use_id ?? `${e.requestId}:${i}`
        watchRow(
          $,
          rowId,
          call.tool,
          call.isRunning,
          call.isErrored && !call.isInterrupted,
          call.input,
          call.output,
        )
      })
    })

    return next(e)
  })

  // A call put to the person: a permission prompt, or the model's question.
  // Only watched: the verdict passes on as it came.
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)

    quietly(() => {
      if (verdict.decision === 'ask' && e.tool_use_id !== undefined) {
        ask($, e.tool_use_id)
      }
    })

    return verdict
  })

  // Allowed after all: it runs.
  on('tool.run', ($, e, next) => {
    quietly(() => {
      if (e.tool_use_id !== undefined) {
        s.asking.delete(e.tool_use_id)
      }
    })

    return next(e)
  })

  on('ui.render', { component: 'AskUserQuestion' }, ($, e, next) => {
    quietly(() => ask($, QUESTION_KEY))

    return next(e)
  })

  // The turn's closing line ("Baked for 3s"): the lead says goodbye standing
  // on its right end, then the line is drawn bare again.
  on('ui.render', { component: 'TurnDuration' }, async ($, e, next) => {
    const line = await next(e)

    if (!closings.has(e.requestId)) {
      closings.set(e.requestId, s.frame)
    }

    const bye = s.goodbye

    if (e.surface !== 'terminal' || bye === undefined || e.props.isExpanded === true) {
      return line
    }

    if (bye.requestId === undefined) {
      const firstAt = closings.get(e.requestId) ?? s.frame

      if (firstAt < bye.at - CLAIM_TICKS || s.frame - bye.at >= CLAIM_TICKS) {
        return line
      }

      bye.requestId = e.requestId
    }

    if (bye.requestId !== e.requestId) {
      return line
    }

    const mount: Mount = { site: 'goodbye', key: 'goodbye', slots: [], more: 0, width: LEAD_W, denied: 0 }
    s.mounted.set(e.requestId, mount)
    start($)

    const { Box, Raster } = $.ui.resolve(e)

    return (
      <Box>
        {line}
        <Box position="absolute" right={0} top={-(ROWS - 1)}>
          <Raster key="goodbye" columns={LEAD_W} rows={ROWS} cells={toCells(scene(s.frame, mount))} />
        </Box>
      </Box>
    )
  })

  // A background task's notification row: an ending, or a monitor's event.
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const id = e.props.task?.id
    const status = e.props.task?.status

    if (id !== undefined && !heardRows.has(e.requestId)) {
      heardRows.add(e.requestId)
      quietly(() => noteTask($, id, status))
    }

    return next(e)
  })

  // The row that carries Claude's own "working" label, just above the prompt:
  // keep it whole, and stand the crew on its empty right end, where it naps
  // between turns and says goodbye after them.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || s.isHidden) {
      s.mounted.delete(e.requestId)

      return next(e)
    }

    s.mode = e.props.mode

    const mount = layout('spinner', e.viewport?.columns)
    s.mounted.set(e.requestId, mount)
    start($)

    const label = await next(e)
    const elements = $.ui.resolve(e)
    const { Box } = elements

    return (
      <Box>
        {label}
        <Box position="absolute" right={0} top={-(ROWS - 1)}>
          {withCard($, elements, mount)}
        </Box>
      </Box>
    )
  })

  // Between turns, while background work goes on: the crew in the band above
  // the prompt, the lead asleep at its end.
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    const bye = s.goodbye
    const isGoodbye = bye !== undefined && bye.requestId === undefined && s.frame - bye.at >= CLAIM_TICKS
    const isPetted = s.frame - s.petAt < PET_TICKS
    const isShown =
      e.surface === 'terminal' &&
      !s.isHidden &&
      !e.props.isWorking &&
      !e.props.hasSurvey &&
      (s.crew.size > 0 || isGoodbye || isPetted)

    if (!isShown) {
      s.mounted.delete(e.requestId)

      return next(e)
    }

    const mount = layout(isGoodbye ? 'goodbye' : 'band', e.props.bodyColumns)
    s.mounted.set(e.requestId, mount)
    start($)

    const elements = $.ui.resolve(e)
    const { Box } = elements

    return <Box justifyContent="flex-end">{withCard($, elements, mount)}</Box>
  })
}
