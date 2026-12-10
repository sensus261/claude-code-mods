import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

// What the engine does beneath the mod: one git repository, the question
// dialog answered from a script of answers (none left: dismissed), and every
// other tool call run and recorded.
type World = {
  root?: string
  branch?: string
  staged?: string
  answers?: string[]
  store?: Record<string, unknown>
  files?: Record<string, string>
}

const world = (on: On, w: World = {}) => {
  const root = w.root ?? '/r/app'
  const answers = [...(w.answers ?? [])]
  const asked: string[] = []
  const ran: Record<string, unknown>[] = []

  mock.store(on, w.store ?? {})
  mock.env(on, { HOME: '/home/me' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'rules' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('session.cwd', () => ({ value: root }))
  on('fs.read', (_, e) => {
    const path = String((e as { path?: unknown }).path)
    const text = w.files?.[path]
    if (text === undefined) throw new Error(`ENOENT ${path}`)
    return { value: text }
  })
  on('process.run', (_, e) => {
    const a = e.argv.join(' ')
    const stdout = a.includes('--git-common-dir')
      ? `${root}/.git`
      : a.includes('--show-current')
        ? (w.branch ?? 'feat/x')
        : a.includes('--cached')
          ? (w.staged ?? 'a.ts\nb.ts')
          : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', (_, e) => {
    if (e.tool === 'AskUserQuestion') {
      const q = e.questions[0]!
      asked.push(q.question)
      const answer = answers.shift()
      if (answer === undefined) return { deny: 'dismissed' }
      return { result: { questions: e.questions, answers: { [q.question]: answer } } } as never
    }
    ran.push(e as Record<string, unknown>)
    return { result: 'ran' } as never
  })
  return { asked, ran }
}

const START = { cwd: '/r/app', surface: 'terminal', isInteractive: true } as const

const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command } as never)

const denied = (r: { deny?: string; isError?: true; text?: string }) =>
  r.deny ?? (r.isError ? r.text : undefined)

const rules = ($: Engine, args: string) =>
  $.command.run({
    command: 'rules',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const say = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' } } as never)

// ------------------------------------------------------------------ commit ---

test('a commit waits for the person: OK runs it once and asks again next time', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['OK this time', "No, I'll do it manually"] })
  await $.session.start(START)

  const first = await bash($, 'git add a.ts && git commit -m "feat: one"')
  expect(denied(first)).toBeUndefined()
  expect(asked[0]).toMatch(/Commit on feat\/x in app\?/)
  expect(asked[0]).toMatch(/git commit -m "feat: one"/)
  expect(asked[0]).toMatch(/Staged: a\.ts, b\.ts/)
  expect(ran).toHaveLength(1)

  const second = await bash($, 'git commit -m "feat: two"')
  expect(denied(second)).toMatch(/commit by hand/)
  expect(asked).toHaveLength(2)
  expect(ran).toHaveLength(1)
})

test('"auto-commit next time" keeps the repo: its later commits run unasked', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['Yes, and auto-commit next time'] })
  await $.session.start(START)

  await bash($, 'git commit -am "one"')
  await bash($, 'git -C . commit -m "two"')
  expect(asked).toHaveLength(1)
  expect(ran).toHaveLength(2)

  const list = await rules($, 'auto')
  expect(list.text).toMatch(/\/r\/app \(commit, since \d{4}-\d\d-\d\d\)/)
})

test('a dismissed or headless question refuses the commit', async ($, on) => {
  const { ran } = world(on)
  await $.session.start(START)

  expect(denied(await bash($, 'git commit -m x'))).toMatch(/not approved/)
  expect(ran).toHaveLength(0)
})

test('text that only mentions a commit or push is no commit', async ($, on) => {
  const { asked, ran } = world(on)
  await $.session.start(START)

  await bash($, `gh pr comment 3 --body "run git commit then git push"`)
  await bash($, "git log --oneline | grep 'commit'")
  await bash($, 'cat <<EOF > notes.md\ngit push origin main\nEOF')
  await bash($, 'git rebase --abort && git status')
  expect(asked).toHaveLength(0)
  expect(ran).toHaveLength(4)
})

test('a heredoc commit message that mentions a push asks about the commit alone', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['OK this time', 'Allow once'] })
  await $.session.start(START)

  await bash($, `git commit -m "$(cat <<'EOF'\nfix: x\n\nthen git push origin main\nEOF\n)"`)
  expect(asked).toHaveLength(1)
  await bash($, 'git push origin feat/x 2>&1 | tail -5')
  expect(asked).toHaveLength(2)
  expect(asked[1]).toMatch(/^Push feat\/x/)
  expect(ran).toHaveLength(2)
})

test('merge, rebase and cherry-pick count as commits', async ($, on) => {
  const { asked } = world(on, { answers: ['OK this time', 'OK this time', 'OK this time'] })
  await $.session.start(START)

  await bash($, 'git merge origin/main')
  await bash($, 'cd sub && git rebase main')
  await bash($, 'git cherry-pick abc123')
  expect(asked).toHaveLength(3)
})

test('/rules off commit lets commits through; /rules commit turns it back on', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['OK this time'] })
  await $.session.start(START)

  const off = await rules($, 'off commit')
  expect(off.text).toMatch(/off\s+commit/)
  expect(off.isTextDisplayOnly).toBe(true)
  await bash($, 'git commit -m x')
  expect(asked).toHaveLength(0)

  const back = await rules($, 'commit')
  expect(back.text).toMatch(/on\s+commit/)
  await bash($, 'git commit -m y')
  expect(asked).toHaveLength(1)
  expect(ran).toHaveLength(2)
})

test('a /task --batch run commits and pushes on a branch its approval.json lists', async ($, on) => {
  const approval = JSON.stringify({ branches: ['feat/x'], allow: ['commit', 'push'] })
  const { asked, ran } = world(on, { files: { '/b/approval.json': approval } })
  await $.session.start(START)
  await say($, '/task 12 --auto --batch /b')

  await bash($, 'git commit -m x && git push')
  expect(asked).toHaveLength(0)
  expect(ran).toHaveLength(1)
  // Never a force push, and never main.
  expect(denied(await bash($, 'git push --force'))).toMatch(/not approved/)
})

test('a batch does not cover main', async ($, on) => {
  const approval = JSON.stringify({ branches: ['main'] })
  const { asked } = world(on, { branch: 'main', files: { '/b/approval.json': approval } })
  await $.session.start(START)
  await say($, '/task 12 --auto --batch /b')

  expect(denied(await bash($, 'git commit -m x'))).toMatch(/not approved/)
  expect(asked).toHaveLength(1)
})

// -------------------------------------------------------------------- push ---

test('a push asks; "until my next message" holds until the person speaks', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['Allow until my next message', 'No'] })
  await $.session.start(START)

  await bash($, 'git push -u origin feat/x')
  await bash($, 'gh pr create --title t --body b')
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatch(/Push feat\/x in app\?/)
  expect(ran).toHaveLength(2)

  await say($, 'thanks')
  expect(denied(await bash($, 'gh pr merge 4 --squash'))).toMatch(/said no to this merge/)
  expect(asked[1]).toMatch(/Merge a pull request/)
})

test('a repo kept with /rules auto push commits and pushes unasked', async ($, on) => {
  const { asked, ran } = world(on)
  await $.session.start(START)

  expect((await rules($, 'auto push')).text).toMatch(/commits and pushes without asking/)
  await bash($, 'git commit -m x && git push')
  expect(asked).toHaveLength(0)
  expect(ran).toHaveLength(1)

  await rules($, 'auto off')
  expect(denied(await bash($, 'git push'))).toMatch(/not approved/)
})

// ---------------------------------------------------------------- agents ---

test('sub-agents ask once per message; parallel runs them all', async ($, on) => {
  const { asked, ran } = world(on, { answers: ['Sub-agents (parallel)'] })
  await $.session.start(START)

  const agent = (d: string) => $.tool.call({ tool: 'Agent', description: d, prompt: 'p' } as never)
  await Promise.all([agent('one'), agent('two'), agent('three')])
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatch(/Start a sub-agent\? general-purpose: one/)
  expect(ran).toHaveLength(3)
})

test('lean moves sub-agents to Sonnet; single refuses until the next message', async ($, on) => {
  const { ran } = world(on, { answers: ['Sub-agents on Sonnet', 'Single agent (sequential)'] })
  await $.session.start(START)

  await $.tool.call({ tool: 'Agent', description: 'a', prompt: 'p', model: 'opus' } as never)
  expect(ran[0]?.model).toBe('sonnet')

  await say($, 'next task')
  const r = await $.tool.call({ tool: 'Agent', description: 'b', prompt: 'p' } as never)
  expect(denied(r)).toMatch(/single agent/)
  const w = await $.tool.call({ tool: 'Workflow', script: 'export const meta = {}' } as never)
  expect(denied(w)).toMatch(/single agent/)
  expect(ran).toHaveLength(1)
})

test('a workflow question says how many agent() calls the script holds', async ($, on) => {
  const { asked } = world(on, { answers: ['Sub-agents (parallel)'] })
  await $.session.start(START)

  const script =
    "export const meta = { name: 'x', description: 'Review the diff' }\nawait agent('a')\nawait agent('b')"
  await $.tool.call({ tool: 'Workflow', script } as never)
  expect(asked[0]).toMatch(/Run a workflow\? Review the diff \(2 agent\(\) calls in the script\)/)
})

// ------------------------------------------------------------- env and CI ---

test('.env is never printed; a quiet check and the example file pass', async ($, on) => {
  const { ran } = world(on)
  await $.session.start(START)

  for (const command of ['cat .env', 'sed -n 1,5p apps/api/.env.local', 'grep TOKEN .env', 'head < .env']) {
    expect(denied(await bash($, command))).toMatch(/never print \.env/)
  }
  expect(denied(await $.tool.call({ tool: 'Read', file_path: '/r/app/.env' } as never))).toMatch(/never print/)

  await bash($, "grep -q '^TOKEN=' .env && echo set || echo missing")
  await bash($, 'cat .env.example')
  await bash($, 'cut -d= -f1 .env')
  await bash($, 'source .env && npm test')
  expect(ran).toHaveLength(4)
})

test('a hand-written CI poll loop is refused; the watch script passes', async ($, on) => {
  const { ran } = world(on)
  await $.session.start(START)

  const loop = 'while true; do gh run view 123 --json status; sleep 30; done'
  expect(denied(await bash($, loop))).toMatch(/watch-gh-run\.sh/)
  expect(denied(await bash($, 'gh run watch 123'))).toMatch(/Monitor/)
  const monitor = await $.tool.call({ tool: 'Monitor', description: 'ci', timeout_ms: 1000, command: loop } as never)
  expect(denied(monitor)).toMatch(/No hand-written poll loops/)

  await bash($, 'gh run view 123 --log-failed | tail -80')
  await $.tool.call({
    tool: 'Monitor',
    description: 'ci',
    timeout_ms: 1000,
    command: 'bash /x/scripts/watch-gh-run.sh o/r --sha abc',
  } as never)
  expect(ran).toHaveLength(2)
})

// ------------------------------------------------------- issues and skills ---

test('opening an issue asks', async ($, on) => {
  const { asked } = world(on, { answers: ['No, keep it in the PR or chat'] })
  await $.session.start(START)

  expect(denied(await bash($, 'gh issue create --title t --body b'))).toMatch(/doesn't want an issue/)
  expect(asked[0]).toMatch(/Open an issue\?/)
})

test('a skill-first command waits for its skill', { options: { skillFirst: 'deploy-box=work-on-box' } }, async ($, on) => {
  const { ran } = world(on)
  await $.session.start(START)

  expect(denied(await bash($, "deploy-box 'uptime'"))).toMatch(/load the work-on-box skill first/)
  await $.tool.call({ tool: 'Skill', skill: 'work-on-box' } as never)
  await bash($, "deploy-box 'uptime'")
  expect(ran).toHaveLength(2)
})

test('a skill typed as a slash command counts as loaded', { options: { skillFirst: 'deploy-box=work-on-box' } }, async ($, on) => {
  const { ran } = world(on)
  await $.session.start(START)
  await say($, '/work-on-box')

  await bash($, '/usr/local/bin/deploy-box uptime')
  expect(ran).toHaveLength(1)
})

// ------------------------------------------------------------ the prompt ---

test('the paths rule adds one note per session, again after a compaction; off, none', async ($, on) => {
  world(on)
  const session = mock.session(on)
  const summary = [{ role: 'user', text: 'Summary.', toolUses: [] }]
  on('session.compact', () => ({ messages: summary }) as never)
  await $.session.start(START)

  await say($, 'first')
  await say($, 'second')
  const notes = () => JSON.stringify(session.appended()).match(/complete absolute path/g)?.length ?? 0
  expect(notes()).toBe(1)

  await $.session.compact({ trigger: 'auto', messages: summary } as never)
  await say($, 'third')
  expect(notes()).toBe(2)

  await rules($, 'off paths')
  await $.session.compact({ trigger: 'auto', messages: summary } as never)
  await say($, 'fourth')
  expect(notes()).toBe(2)
})

test('/rules lists every rule and refuses an unknown one', async ($, on) => {
  world(on)
  await $.session.start(START)

  const list = await rules($, '')
  for (const id of ['commit', 'agents', 'push', 'issues', 'env', 'ci', 'paths', 'skill-first']) {
    expect(list.text).toMatch(new RegExp(`on\\s+${id}\\b`))
  }
  expect((await rules($, 'off nope')).text).toMatch(/Unknown rule: nope/)
  expect((await rules($, 'off all')).text).not.toMatch(/\bon\s+commit/)
})
