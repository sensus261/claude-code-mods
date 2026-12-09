import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, ToolCallInput } from 'claude-code'

import type { Grant, RuleId } from '../types'

// Standing rules as hooks. Each one sits on the tool call it is about, so it
// costs the model nothing until that call comes, and then asks the person in
// the engine's own question dialog, or refuses with one short line. `/rules`
// switches them; the choice is kept for every session.

type Engine = EngineInterface

const RULES: Record<RuleId, string> = {
  commit: 'ask before each git commit (also merge, rebase, cherry-pick, revert, am)',
  agents: 'ask parallel, lean or sequential before sub-agents and workflows',
  push: 'ask before git push and opening or merging a PR or MR',
  issues: 'ask before opening an issue',
  env: 'refuse printing .env files',
  ci: 'refuse hand-written CI poll loops, point to the watch script',
  paths: 'one note per session: name files by full absolute path',
  'skill-first': 'hold a command until its skill is loaded (plugin config)',
}
const IDS = Object.keys(RULES) as RuleId[]

const PATHS =
  'Name every file you point the user to by its complete absolute path, one per line, ' +
  'in chat and in AskUserQuestion text: never a bare or relative name, nor a folder plus names.'

// ------------------------------------------------------------------ state ---

// Session values, kept through a reload.
const grantsAtom = atom({ plugin: 'house-rules', key: 'grants' } as const, [] as Grant[])
const skillsAtom = atom({ plugin: 'house-rules', key: 'skills' } as const, [] as string[])
const batchAtom = atom({ plugin: 'house-rules', key: 'batch' } as const, '')
const notedAtom = atom({ plugin: 'house-rules', key: 'pathsNoted' } as const, false)

// Kept across sessions in the plugin's store: the rules switched off, and the
// repositories that commit (and maybe push) without asking.
type Auto = { repo: string; since: string; push?: boolean }

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

const isAuto = (v: unknown): v is Auto =>
  typeof v === 'object' && v !== null && typeof (v as Auto).repo === 'string'

const offRules = async ($: Engine) => {
  try {
    return strings(await $.store.get('off'))
  } catch {
    return [] // unreadable: every rule stays on
  }
}

const isOn = async ($: Engine, rule: RuleId) => !(await offRules($)).includes(rule)

const autoList = async ($: Engine): Promise<Auto[]> => {
  try {
    const v = await $.store.get('autoCommit')
    return Array.isArray(v) ? v.filter(isAuto) : []
  } catch {
    return []
  }
}

const grantFor = async ($: Engine, rule: Grant['rule']) =>
  (await read($, grantsAtom)).find(g => g.rule === rule)?.mode

const grant = ($: Engine, rule: Grant['rule'], mode: Grant['mode']) =>
  update($, grantsAtom, list => [...list.filter(g => g.rule !== rule), { rule, mode }])

// ------------------------------------------------------------------ shell ---

// A shell command cut into simple commands, quotes resolved, heredoc bodies
// dropped, so a commit message that mentions `git push` is not a push. Enough
// to spot what runs; not a shell.
type Cmd = { words: string[]; dir?: string }

const HEREDOC = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g
const SKIP = new Set([
  'sudo', 'env', 'command', 'builtin', 'exec', 'nohup', 'time', 'rtk', 'proxy',
  'do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}',
])

const base = (word: string | undefined) => (word ?? '').replace(/^.*\//, '')

const strip = (words: string[]) => {
  let i = 0
  while (
    i < words.length &&
    (/^[A-Za-z_]\w*=/.test(words[i]!) ||
      SKIP.has(words[i]!) ||
      (i > 0 && SKIP.has(words[i - 1]!) && words[i]!.startsWith('-')))
  ) {
    i++
  }
  return words.slice(i)
}

const joinDir = (dir: string | undefined, path: string | undefined) =>
  path === undefined ? dir : path.startsWith('/') || path.startsWith('~') || !dir ? path : `${dir}/${path}`

const parse = (source: string): Cmd[] => {
  const text = source.replace(HEREDOC, '\n')
  const out: Cmd[] = []
  let dir: string | undefined
  let words: string[] = []
  let word = ''
  let isWord = false
  let quote = ''

  const endWord = () => {
    if (isWord) words.push(word)
    word = ''
    isWord = false
  }
  const endCmd = () => {
    endWord()
    const w = strip(words)
    words = []
    if (w.length === 0) return
    if (w[0] === 'cd') dir = joinDir(dir, w[1] ?? '~')
    else out.push({ words: w, dir })
  }

  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && i + 1 < text.length) word += text[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      isWord = true
    } else if (c === '\\') {
      if (text[i + 1] === '\n') i++
      else {
        word += text[++i] ?? ''
        isWord = true
      }
    } else if (c === '#' && !isWord) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++
    } else if (c === ' ' || c === '\t') {
      endWord()
    } else if (c === '\n' || ';&|()`'.includes(c)) {
      endCmd()
    } else if (c === '$' && text[i + 1] === '(') {
      endCmd()
      i++
    } else {
      word += c
      isWord = true
    }
  }
  endCmd()
  return out
}

type GitCall = { sub: string; args: string[]; dir?: string }

const gitOf = (cmd: Cmd): GitCall | undefined => {
  const w = cmd.words
  if (base(w[0]) !== 'git') return undefined
  let dir = cmd.dir
  let i = 1
  while (i < w.length && w[i]!.startsWith('-')) {
    const o = w[i]!
    if (o === '-C') {
      dir = joinDir(dir, w[i + 1])
      i += 2
    } else if (['-c', '--git-dir', '--work-tree', '--namespace'].includes(o)) {
      i += 2
    } else {
      i++
    }
  }
  return w[i] ? { sub: w[i]!, args: w.slice(i + 1), dir } : undefined
}

const COMMITTING = new Set(['commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am'])
const NO_COMMIT = new Set([
  '--abort', '--quit', '--skip', '--dry-run', '--no-commit', '--ff-only', '--edit-todo',
  '--show-current-patch',
])

const commitOf = (cmds: Cmd[]) =>
  cmds.map(gitOf).find(
    (g): g is GitCall =>
      g !== undefined &&
      COMMITTING.has(g.sub) &&
      !g.args.some(
        a => NO_COMMIT.has(a) || ((g.sub === 'cherry-pick' || g.sub === 'revert') && a === '-n'),
      ),
  )

type Outward = { what: 'push' | 'pr' | 'merge'; force: boolean; dir?: string }

const outwardOf = (cmds: Cmd[]): Outward | undefined => {
  for (const cmd of cmds) {
    const g = gitOf(cmd)
    if (g?.sub === 'push' && !g.args.some(a => a === '--dry-run' || a === '-n')) {
      const force = g.args.some(a => a === '--force' || a === '-f' || /^\+/.test(a))
      return { what: 'push', force, dir: g.dir }
    }
    const [p, noun, verb] = [base(cmd.words[0]), cmd.words[1], cmd.words[2]]
    if ((p === 'gh' && noun === 'pr') || (p === 'glab' && noun === 'mr')) {
      if (verb === 'create' || verb === 'new') return { what: 'pr', force: false, dir: cmd.dir }
      if (verb === 'merge') return { what: 'merge', force: false, dir: cmd.dir }
    }
  }
  return undefined
}

const opensIssue = (cmds: Cmd[]) =>
  cmds.some(c => {
    const p = base(c.words[0])
    return (p === 'gh' || p === 'glab') && c.words[1] === 'issue' && ['create', 'new'].includes(c.words[2] ?? '')
  })

const MCP_ISSUE = /(create|new|open)_?\w*issue|issue\w*_(create|new)/i

// .env and its variants (.env.local, prod.env), but not the shareable ones.
const ENV_FILE =
  /^(?:.*\/)?(?:\.env(?:\.(?!(?:example|sample|template|dist|defaults?|schema)$)[\w.-]+)?|[\w.-]+\.env)$/
const READERS = new Set([
  'cat', 'bat', 'batcat', 'head', 'tail', 'less', 'more', 'sed', 'awk', 'gawk', 'nl', 'strings',
  'xxd', 'od', 'hexdump', 'sort', 'uniq', 'cut', 'tr', 'diff', 'grep', 'egrep', 'fgrep', 'rg',
  'ag', 'ack', 'jq', 'yq', 'column', 'paste', 'fold', 'rev', 'tac', 'base64',
])
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack'])
const QUIET = /^-(?:-quiet|-silent|-files-with(?:out)?-match(?:es)?|[A-Za-z]*[qlL][A-Za-z]*)$/

const printsEnv = (cmd: Cmd) => {
  const [first, ...rest] = cmd.words
  const p = base(first)
  if (!READERS.has(p)) return false
  if (!rest.some(w => ENV_FILE.test(w.replace(/^[<>]+/, '')))) return false
  if (GREPS.has(p) && rest.some(w => QUIET.test(w))) return false
  if (p === 'sed' && rest.some(w => /^-[A-Za-z]*i/.test(w) || w.startsWith('--in-place'))) return false
  // `cut -d= -f1 .env` lists the names alone.
  if (p === 'cut' && rest.some((w, i) => w === '-f1' || (w === '-f' && rest[i + 1] === '1'))) return false
  return true
}

const ENV_DENY =
  "house-rules: never print .env values. Check one with grep -q '^NAME=' <file> && echo set || echo missing; list names with cut -d= -f1 <file>."

const LOOP = /\b(?:while|until|for)\b[\s\S]*?\bdo\b|(?:^|[\s;&|(])watch\s/

const ciKind = (cmd: Cmd) => {
  const at = cmd.words.findIndex(w => base(w) === 'gh')
  if (at < 0) return undefined
  const [a, b] = [cmd.words[at + 1], cmd.words[at + 2]]
  const rest = cmd.words.slice(at + 3)
  if (a === 'run' && b === 'watch') return 'watch'
  if (a === 'pr' && b === 'checks' && rest.includes('--watch')) return 'watch'
  if (a === 'run' && (b === 'view' || b === 'list')) return 'poll'
  if (a === 'pr' && (b === 'checks' || b === 'view')) return 'poll'
  if (a === 'api' && cmd.words.some(w => /actions\/runs|check-runs|check-suites|\/status\b/.test(w))) return 'poll'
  return undefined
}

const pollsCi = (source: string, cmds: Cmd[]) => {
  if (source.includes('watch-gh-run.sh')) return false
  const kinds = cmds.map(ciKind)
  return kinds.includes('watch') || (kinds.includes('poll') && LOOP.test(source.replace(HEREDOC, '\n')))
}

// ------------------------------------------------------------------- git ---

const home = async ($: Engine) => {
  try {
    return (await $.env.get('HOME')) ?? ''
  } catch {
    return ''
  }
}

const run = async ($: Engine, argv: string[], cwd?: string) => {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs: 5000 })
    return r.exitCode === 0 ? r.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

type Repo = { root: string; branch: string }

// The repository a command acts in: its `-C` or `cd`, else the session's
// directory. `root` is the main checkout, so a worktree counts as its repo.
const repoOf = async ($: Engine, dir?: string): Promise<Repo | undefined> => {
  const cwd = await $.session.cwd()
  let at = cwd
  if (dir) {
    const d = dir.startsWith('~') ? (await home($)) + dir.slice(1) : dir
    at = d.startsWith('/') ? d : `${cwd}/${d}`
  }
  const common = await run($, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], at)
  if (!common) return undefined
  const root = common.replace(/\/\.git\/?$/, '')
  const branch = (await run($, ['git', 'branch', '--show-current'], at)) || 'detached HEAD'
  return { root, branch }
}

const staged = async ($: Engine, dir?: string) => {
  const cwd = await $.session.cwd()
  const at = dir ? (dir.startsWith('/') ? dir : `${cwd}/${dir}`) : cwd
  return ((await run($, ['git', 'diff', '--cached', '--name-only'], at)) ?? '').split('\n').filter(Boolean)
}

// A headless /task run of a /parallel-tasks batch: commits and pushes on its
// own branch are approved while the batch's approval.json lists the branch.
const batchAllows = async ($: Engine, branch: string, kind: 'commit' | 'push') => {
  const dir = await read($, batchAtom)
  if (!dir || ['main', 'master', 'detached HEAD'].includes(branch)) return false
  try {
    const approval = JSON.parse(await $.fs.read(`${dir}/approval.json`)) as {
      branches?: unknown
      allow?: unknown
    }
    const allow = approval.allow === undefined ? ['commit', 'push'] : strings(approval.allow)
    return strings(approval.branches).includes(branch) && allow.includes(kind)
  } catch {
    return false
  }
}

// ------------------------------------------------------------------- asks ---

// The engine's own question dialog. Undefined when it was dismissed or nobody
// can answer (a headless run).
const ask = async ($: Engine, question: string, header: string, options: string[]) => {
  try {
    return await $.ui.ask(question, { header, options })
  } catch {
    return undefined
  }
}

// One question for calls that arrive together (sub-agents launched in one
// reply): the later ones wait for the first one's answer.
const asking = new Map<string, Promise<string | undefined>>()
const askOnce = ($: Engine, key: string, question: string, header: string, options: string[]) => {
  let pending = asking.get(key)
  if (!pending) {
    pending = ask($, question, header, options).finally(() => asking.delete(key))
    asking.set(key, pending)
  }
  return pending
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const names = (paths: string[]) =>
  paths.length > 8 ? `${paths.slice(0, 8).join(', ')} and ${paths.length - 8} more` : paths.join(', ')
const repoName = (repo?: Repo) => (repo ? base(repo.root) : 'unknown repo')

const refused = (what: string, answer: string | undefined) =>
  answer === undefined
    ? `house-rules: ${what} not approved (the question was dismissed, or nobody can answer here). Don't retry; leave it to the user.`
    : `house-rules: the user answered "${clip(answer, 300)}" instead of approving the ${what}. Follow that.`

type Verdict = { deny: string } | { input: ToolCallInput } | undefined

const OK = 'OK this time'
const MANUAL = "No, I'll do it manually"
const AUTO = 'Yes, and auto-commit next time'

const gateCommit = async ($: Engine, command: string, git: GitCall): Promise<string | undefined> => {
  if (!(await isOn($, 'commit'))) return undefined
  const repo = await repoOf($, git.dir)
  if (repo && (await autoList($)).some(a => a.repo === repo.root)) return undefined
  if (repo && git.sub !== 'merge' && (await batchAllows($, repo.branch, 'commit'))) return undefined

  const files = await staged($, git.dir)
  const question = [
    `Commit on ${repo?.branch ?? '?'} in ${repoName(repo)}?`,
    clip(command, 700),
    files.length > 0 ? `Staged: ${names(files)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const answer = await ask($, question, 'Commit', [OK, MANUAL, AUTO])
  if (answer === OK) return undefined
  if (answer === AUTO) {
    if (repo) await setAuto($, repo.root, 'on')
    return undefined
  }
  if (answer === MANUAL) {
    return 'house-rules: the user will commit by hand. Leave the changes as they are and give them the commit message you meant to use.'
  }
  return refused('commit', answer)
}

const ONCE = 'Allow once'
const TURN = 'Allow until my next message'
const NO = 'No'

const gatePush = async ($: Engine, command: string, out: Outward): Promise<string | undefined> => {
  if (!(await isOn($, 'push'))) return undefined
  if ((await grantFor($, 'push')) === 'yes') return undefined
  const repo = await repoOf($, out.dir)
  if (out.what === 'push' && repo) {
    if ((await autoList($)).some(a => a.repo === repo.root && a.push)) return undefined
    if (!out.force && (await batchAllows($, repo.branch, 'push'))) return undefined
  }

  const title = {
    push: `Push ${repo?.branch ?? ''} in ${repoName(repo)}?`,
    pr: `Open a pull request from ${repo?.branch ?? '?'} in ${repoName(repo)}?`,
    merge: `Merge a pull request in ${repoName(repo)}?`,
  }[out.what]
  const answer = await ask($, `${title}\n\n${clip(command, 700)}`, out.what === 'push' ? 'Push' : 'PR', [ONCE, TURN, NO])
  if (answer === ONCE) return undefined
  if (answer === TURN) {
    await grant($, 'push', 'yes')
    return undefined
  }
  if (answer === NO) return `house-rules: the user said no to this ${out.what}. Leave it to them.`
  return refused(out.what, answer)
}

const gateIssue = async ($: Engine, what: string): Promise<string | undefined> => {
  if (!(await isOn($, 'issues'))) return undefined
  const answer = await ask($, `Open an issue?\n\n${clip(what, 700)}`, 'Issue', ['Open it', 'No, keep it in the PR or chat'])
  if (answer === 'Open it') return undefined
  if (answer === 'No, keep it in the PR or chat') {
    return "house-rules: the user doesn't want an issue. Put the finding in the PR body or your report instead."
  }
  return refused('issue', answer)
}

const PARALLEL = 'Sub-agents (parallel)'
const LEAN = 'Sub-agents on Sonnet'
const SINGLE = 'Single agent (sequential)'
const SINGLE_DENY =
  'house-rules: the user chose a single agent: do this work yourself, step by step, with no sub-agents or workflows, until their next message.'
const LEAN_WORKFLOW =
  "house-rules: the user chose lean sub-agents: launch the workflow again with model: 'sonnet' and effort: 'medium' on every agent() call."

const gateAgents = async ($: Engine, e: ToolCallInput): Promise<Verdict> => {
  if (e.tool !== 'Agent' && e.tool !== 'Workflow') return undefined
  if (!(await isOn($, 'agents'))) return undefined

  let mode = await grantFor($, 'agents')
  if (mode === undefined) {
    let what: string
    if (e.tool === 'Agent') {
      what = `Start a sub-agent? ${e.subagent_type ?? 'general-purpose'}${e.model ? ` on ${e.model}` : ''}: ${e.description}`
    } else {
      const script = e.script ?? ''
      const label = /description:\s*(['"`])(.*?)\1/.exec(script)?.[2] ?? e.name ?? e.scriptPath ?? 'a workflow'
      const calls = (script.match(/\bagent\s*\(/g) ?? []).length
      what = `Run a workflow? ${clip(label, 200)}${calls > 0 ? ` (${calls} agent() calls in the script)` : ''}`
    }
    const answer = await askOnce($, 'agents', what, 'Sub-agents', [PARALLEL, LEAN, SINGLE])
    mode = answer === PARALLEL ? 'yes' : answer === LEAN ? 'lean' : answer === SINGLE ? 'no' : undefined
    if (mode === undefined) return { deny: refused('sub-agent launch', answer) }
    await grant($, 'agents', mode)
    if (mode === 'lean' && e.tool === 'Workflow') return { deny: LEAN_WORKFLOW }
  }

  if (mode === 'no') return { deny: SINGLE_DENY }
  if (mode === 'lean' && e.tool === 'Agent' && e.model !== 'haiku' && e.model !== 'sonnet') {
    return { input: { ...e, model: 'sonnet' } }
  }
  return undefined
}

type SkillGate = { command: string; skill: string }

const skillGates = (options: PluginOptions): SkillGate[] =>
  String(options.skillFirst ?? '')
    .split(/[,\n]/)
    .map(pair => pair.split('=').map(s => s.trim()))
    .filter((p): p is [string, string] => Boolean(p[0]) && Boolean(p[1]))
    .map(([command, skill]) => ({ command, skill }))

const hasSkill = (loaded: string[], skill: string) =>
  loaded.some(s => s === skill || s.endsWith(`:${skill}`))

// ------------------------------------------------------------------ check ---

const check = async ($: Engine, e: ToolCallInput, options: PluginOptions): Promise<Verdict> => {
  if (e.tool === 'Agent' || e.tool === 'Workflow') return gateAgents($, e)

  if (e.tool === 'Read' && ENV_FILE.test(e.file_path)) {
    return (await isOn($, 'env')) ? { deny: ENV_DENY } : undefined
  }
  // Builds that have a Grep tool: its matching lines are the file's text.
  const loose = e as unknown as { tool: string; path?: unknown; output_mode?: unknown }
  if (
    loose.tool === 'Grep' &&
    typeof loose.path === 'string' &&
    ENV_FILE.test(loose.path) &&
    loose.output_mode === 'content'
  ) {
    return (await isOn($, 'env')) ? { deny: ENV_DENY } : undefined
  }
  if (e.tool.startsWith('mcp__') && MCP_ISSUE.test(e.tool)) {
    const deny = await gateIssue($, `${e.tool}: ${JSON.stringify(e).slice(0, 400)}`)
    return deny ? { deny } : undefined
  }

  const command = e.tool === 'Bash' ? e.command : e.tool === 'Monitor' ? (e.command ?? '') : ''
  if (!command) return undefined
  const cmds = parse(command)

  if (cmds.some(printsEnv) && (await isOn($, 'env'))) return { deny: ENV_DENY }
  if (pollsCi(command, cmds) && (await isOn($, 'ci'))) {
    return {
      deny:
        `house-rules: watch CI with the Monitor tool running bash ${$.plugin.root}/scripts/watch-gh-run.sh ` +
        '<owner/repo> --sha <sha> (or <owner/repo> <run-id>; add --workflow <path> --event push for another workflow). ' +
        'It reports each failed step and ends by itself. No hand-written poll loops.',
    }
  }

  const gates = skillGates(options)
  if (gates.length > 0) {
    const used = new Set(cmds.flatMap(c => c.words.map(base)))
    const missing = gates.find(g => used.has(g.command))
    if (missing && (await isOn($, 'skill-first')) && !hasSkill(await read($, skillsAtom), missing.skill)) {
      return { deny: `house-rules: load the ${missing.skill} skill first (Skill tool), then run this again.` }
    }
  }

  const commit = commitOf(cmds)
  if (commit) {
    const deny = await gateCommit($, command, commit)
    if (deny) return { deny }
  }
  const out = outwardOf(cmds)
  if (out) {
    const deny = await gatePush($, command, out)
    if (deny) return { deny }
  }
  if (opensIssue(cmds)) {
    const deny = await gateIssue($, command)
    if (deny) return { deny }
  }
  return undefined
}

// ---------------------------------------------------------------- /rules ---

const today = () => new Date().toISOString().slice(0, 10)

const setAuto = async ($: Engine, repo: string, mode: 'on' | 'push' | 'off') => {
  const others = (await autoList($)).filter(a => a.repo !== repo)
  const next = mode === 'off' ? others : [...others, { repo, since: today(), push: mode === 'push' }]
  await $.store.set('autoCommit', next)
}

const USAGE =
  '/rules <rule> toggles one · /rules on|off <rule…|all> · /rules auto on|push|off [path] (this repo by default)'

const listing = async ($: Engine, options: PluginOptions) => {
  const off = await offRules($)
  const width = Math.max(...IDS.map(id => id.length))
  const rows = IDS.map(id => `  ${off.includes(id) ? 'off' : 'on '}  ${id.padEnd(width)}  ${RULES[id]}`)
  const gates = skillGates(options)
  const autos = await autoList($)
  return [
    'House rules (saved for every session):',
    ...rows,
    `Skill-first: ${gates.length > 0 ? gates.map(g => `${g.command} → ${g.skill}`).join(', ') : 'none set (pluginConfigs.house-rules.options.skillFirst)'}`,
    autos.length > 0
      ? `Auto-commit:\n${autos.map(a => `  ${a.repo} (${a.push ? 'commit and push' : 'commit'}, since ${a.since})`).join('\n')}`
      : 'Auto-commit: none',
    USAGE,
  ].join('\n')
}

const rulesCommand = async ($: Engine, args: string, options: PluginOptions): Promise<string> => {
  const [first, ...rest] = args.trim().split(/\s+/).filter(Boolean)
  if (!first) return listing($, options)

  if (first === 'auto') {
    const [mode, path] = rest
    if (!mode) return listing($, options)
    if (mode !== 'on' && mode !== 'push' && mode !== 'off') return USAGE
    const repo = await repoOf($, path)
    if (!repo) return `Not a git repository: ${path ?? (await $.session.cwd())}`
    await setAuto($, repo.root, mode)
    return mode === 'off'
      ? `${repo.root} asks before commits again.`
      : `${repo.root} now commits${mode === 'push' ? ' and pushes' : ''} without asking.`
  }

  let ids: string[]
  let turnOn: (id: RuleId, off: string[]) => boolean
  if (first === 'on' || first === 'off') {
    ids = rest[0] === 'all' ? IDS : rest
    turnOn = () => first === 'on'
  } else {
    ids = [first, ...rest]
    turnOn = (id, off) => off.includes(id)
  }
  const unknown = ids.filter(id => !(IDS as string[]).includes(id))
  if (ids.length === 0 || unknown.length > 0) {
    return `Unknown rule${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ') || '(none given)'}. Rules: ${IDS.join(', ')}.\n${USAGE}`
  }
  const off = await offRules($)
  const nextOff = new Set(off)
  for (const id of ids as RuleId[]) {
    if (turnOn(id, off)) nextOff.delete(id)
    else nextOff.add(id)
  }
  await $.store.set('off', [...nextOff])
  return listing($, options)
}

// --------------------------------------------------------------- register ---

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'rules',
        description: 'Show or switch your house rules (commit, push, sub-agents, .env, CI…)',
        argumentHint: '[rule | on|off <rule…|all> | auto on|push|off]',
        immediate: true,
      })
    } catch {
      // No command here: the rules hold as stored.
    }
    return next(e)
  })

  on('command.run', { command: 'rules' }, async ($, e) => ({
    text: await rulesCommand($, e.args, options),
    isTextDisplayOnly: true,
  }))

  // The person's next message ends "until my next message" answers. A slash
  // command counts as its skill loaded; a /task --batch run names its batch.
  on('prompt.submit', async ($, e, next) => {
    try {
      await update($, grantsAtom, () => [])
      const slash = /^\s*\/([\w:.-]+)/.exec(e.text)?.[1]
      if (slash) await update($, skillsAtom, list => (list.includes(slash) ? list : [...list, slash]))
      const batch = /--batch\s+(\S+)/.exec(e.text)?.[1]
      if (batch) await update($, batchAtom, () => batch)
      // The paths rule: one note the model reads, once a session and again
      // after a compaction. A row, not a system prompt section, which a
      // plugin above may pass over.
      if (!(await read($, notedAtom)) && (await isOn($, 'paths'))) {
        const added = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: PATHS }] } })
        if (!('deny' in added)) await update($, notedAtom, () => true)
      }
    } catch {
      // Nothing kept: the rules ask again.
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    let verdict: Verdict
    try {
      verdict = await check($, e, options)
    } catch {
      $.ui.toast('house-rules: a check failed, so this call went through unchecked.')
      return next(e)
    }
    if (verdict && 'deny' in verdict) return { deny: verdict.deny }
    const ran = await next(verdict ? verdict.input : e)
    if (e.tool === 'Skill' && ran.deny === undefined && ran.isError !== true) {
      const skill = e.skill
      await update($, skillsAtom, list => (list.includes(skill) ? list : [...list, skill]))
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)
    if (e.agentId === undefined && !('skip' in compacted)) {
      try {
        await update($, notedAtom, () => false)
      } catch {
        // The note stays where the summary left it.
      }
    }
    return compacted
  }).catch(($, e, next) => next(e))
}
