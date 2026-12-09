# claude-code-mods

Two small mods for the Claude Code terminal UI, your standing rules as switchable hooks, and a workflow toolkit. Install any of them alone.

| Plugin | What it does |
| --- | --- |
| `usage-meter` | A row above the prompt with your session (5h) and weekly plan usage as bars, with the time until each resets. `/limits` opens a pane with pace, a hit-the-limit forecast, context and session cost. |
| `working-critter` | A tiny pixel crew trots above the prompt while Claude is working: the main critter leads and reacts to what Claude does, with one follower per running subagent, background shell and monitor. Terminal only. |
| `house-rules` | Your standing rules as hooks: ask before commits, pushes, PRs, issues and sub-agents; never print `.env`; watch CI with a tested script. `/rules` switches each one. They cost no tokens until they fire. |
| `shipkit` | Your own `/<prefix>:*` workflow commands in any project (PRD → issue → PR / MR → checks → pre-merge review → ship, test playbooks, guided tours), forged from shared templates plus a profile scanned from the repo. `/shipkit:forge` installs or re-syncs them, committed or hidden from git; `/shipkit:harvest` brings improvements back. GitHub and GitLab. See [plugins/shipkit](plugins/shipkit/README.md). |

## usage-meter

`usage-meter` shows plan limits only on a Claude subscription, and only after the first reply. One quiet row sits above the prompt: a bar per limit (Session is the 5h window, Weekly the 7-day one), the percent used and the time until it resets. Bars are green while there is room, amber from 60% and red from 85%. On a narrow terminal the row stacks into lines.

![usage-meter: a row above the prompt with Session at 62% (amber, resets in 2h 13m) and Weekly at 28% (green, resets in 4d 2h)](docs/images/usage-meter.svg)

`/limits` (or `details` on the row) opens a pane with more room. The white marker on each bar is where an even burn of the window would be by now, so you can see at a glance whether you are ahead or behind. Under it, a pace line: how many points ahead of or under an even pace you are, or, when the current rate would fill the window before it resets, when you would hit the limit. Context use and the session cost close the pane.

![usage-meter /limits pane: Session 62% with a forecast to hit the limit in about 1h 43m, Weekly 28% and 14 points under an even pace, Context 41%, session cost $3.42](docs/images/usage-limits.svg)

## working-critter

`working-critter` stands at the right end of the row with Claude's working label, just above the prompt. Its crew:

- **Main critter**: a small orange critter with pointy ears, a swishing tail and big shiny eyes. It runs, dashes, hops, looks around, waves and turns back to check on its crew, picked at random. Thought dots while Claude thinks, sparks while a tool runs.
- **Subagents**: a smaller critter each, in its own color. It walks, hops, cheers or carries a box, and taps its foot while it waits.
- **Background shells**: a little terminal on legs typing output. When the command ends it flashes green or red, then goes up in a puff.
- **Monitors**: an eye-bot that scans side to side. Its antenna flashes and it hops when the monitor reports an event.

Newcomers drop in from above. Between turns the main critter naps in a band above the prompt, beside the crew of any background work still running. The band takes 5 rows; in a small window, `/critter off` hides it (see below).

The main critter also reacts to what Claude does:

- **While a tool runs** it holds a prop: a magnifier for Grep, Glob and Read, a pencil for Edit and Write, a globe for WebFetch and WebSearch, a little keyboard for Bash.
- **When a call waits on you**, a permission prompt or a question, it holds up a "?" and waves at you.
- **When a tool call fails** it flinches, with a sweat drop and a "!".
- **When the turn ends** it says goodbye in the band above the prompt, then curls up there for a nap until the next turn: a cheer with confetti and a heart when Claude answered, a dizzy spell after Esc, a slump under a rain cloud after an error.

![working-critter: the main critter's reactions, animated: a magnifier, a pencil, a globe, a keyboard, a question mark, a flinch, a cheer, a dizzy spell, a slump and a pet](docs/images/working-critter-reactions.svg)

Hover over the crew: a ♥ pops up over the main critter's head, and a card to its left says what Claude and each helper are on. Click the ♥, or the card's **♥ pet**, to pet it: a happy wiggle and hearts. `/critter pet` does the same, even between turns. Pet it five times in a row and it gets dizzy. Hovering needs a terminal that reports the mouse, as fullscreen mode (`"tui": "fullscreen"`) does.

In a small window, type `/critter` to hide the crew for the rest of the session, and `/critter` again to bring it back (`/critter off` and `/critter on` set it outright). It works mid-turn and stays hidden through a plugin reload. New sessions start with the crew shown.

`/critter sound on` turns on tiny chiptune sounds: a chirp when you pet it, a fanfare when a turn is answered, a sad two-note when something fails, a rising chime when Claude waits on you, a pop when a helper drops in. At most one every 2 seconds. The choice holds for every session after; `/critter sound off` mutes them. They play on macOS; elsewhere the terminal has no player and stays quiet. The clips are made by `node plugins/working-critter/sounds/make.mjs`.

While Claude works, left to right: a monitor, a background shell, a subagent carrying a box, and the main critter. The main critter thinks, holds a magnifier while a Grep runs, hops, and turns back to wave as a second subagent drops in. The monitor reports an event and the shell finishes (green flash, then a puff).

![working-critter: the crew on the working row above the prompt while Claude works, animated](docs/images/working-critter.svg)

Between turns the crew waits in the band above the prompt, with the main critter dozing, peeking, stretching and getting petted.

![working-critter: the crew in the band above the prompt between turns, animated](docs/images/working-critter-band.svg)

The images are SVG renders drawn from the plugins' own bar and sprite code, not terminal captures; the critter ones are animated. `bun docs/images/render-critter.ts` redraws the critter ones.

## house-rules

`house-rules` turns standing instructions into hooks. Each rule sits on the tool call it is about, so it puts nothing in the context until that call comes. Then it asks you in Claude Code's own question dialog, or refuses the call with one short line for Claude.

| Rule | What it does |
| --- | --- |
| `commit` | Before `git commit`, and a merge, rebase, cherry-pick, revert or am: **OK this time**, **No, I'll do it manually** (Claude gives you the message instead) or **Yes, and auto-commit next time** for this repository and its worktrees. The question names the branch, the command and the staged files. |
| `push` | Before `git push`, `gh pr create` or `merge`, `glab mr create` or `merge`: **Allow once**, **Allow until my next message** or **No**. |
| `agents` | Before an Agent or Workflow call: **Sub-agents (parallel)**, **Sub-agents on Sonnet** (each Agent call moves to Sonnet) or **Single agent (sequential)**. One answer covers every sub-agent until your next message. |
| `issues` | Before `gh issue create`, `glab issue create` or an MCP tool that creates an issue. |
| `env` | Refuses reading a `.env` file into the conversation (`cat`, `sed`, `grep` without `-q`, the Read tool and the like). `grep -q`, `cut -d= -f1` and `.env.example` pass. |
| `ci` | Refuses `gh run watch` and loops that poll `gh run` or `gh pr checks`, and points Claude to the Monitor tool running the bundled `scripts/watch-gh-run.sh`, which reports each failed step and ends by itself. |
| `paths` | One note of about 40 tokens at the start of each session, and again after a compaction: name every file by its full absolute path. The one rule that costs tokens before anything fires. |
| `skill-first` | Holds a command until a skill is loaded. Set it in the plugin's `skillFirst` option as `command=skill` pairs: with `deploy-box=work-on-box`, a Bash call that runs `deploy-box` waits until the `work-on-box` skill is loaded. |

`/rules` lists the rules and whether each is on. `/rules <rule>` toggles one; `/rules on <rule…>`, `/rules off <rule…>` and `all` set them. The choice is kept for every session. `/rules` never reaches the model. Turning `paths` off stops new notes; one already sent stays in its conversation. `/rules auto on`, `push` or `off` keeps or drops this repository's auto-commit (`push`: commit and push); add a path for another repository.

A `/task --auto --batch <dir>` session, from `/parallel-tasks`, commits and pushes on its own branch while `<dir>/approval.json` lists it: never `main`, never a merge, never a force push. Where nobody can answer (a headless run) or a question is dismissed, the call is refused.

## Install

At the prompt of a terminal session:

```
/plugin install usage-meter --marketplace sensus261/claude-code-mods
/plugin install working-critter --marketplace sensus261/claude-code-mods
/plugin install house-rules --marketplace sensus261/claude-code-mods
/plugin install shipkit --marketplace sensus261/claude-code-mods
```

From a shell:

```
claude plugin install usage-meter --marketplace sensus261/claude-code-mods
claude plugin install working-critter --marketplace sensus261/claude-code-mods
claude plugin install house-rules --marketplace sensus261/claude-code-mods
claude plugin install shipkit --marketplace sensus261/claude-code-mods
```

The first time, answer `y` to "Add marketplace?", then pick the user scope so the plugin loads in every session. Once installed it is active at once, with no restart.

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `sensus261/claude-code-mods`, then Add plugin.

## Update

```
claude plugin marketplace update claude-code-mods
```

## Layout

```
.claude-plugin/marketplace.json     lists the plugins
plugins/usage-meter/                hooks/register.tsx, types/ (state contract), tests
plugins/working-critter/            hooks/register.tsx, tests
plugins/house-rules/                hooks/register.ts, types/ (state contract), scripts/watch-gh-run.sh, tests
plugins/shipkit/                    skills/ (forge, harvest), kit/ (renderer, templates, profile guide), tests
```

Each mod is a self-contained hooks module: `hooks/hooks.json` points at `hooks/register.tsx` (`register.ts` in house-rules). `shipkit` is
skills plus a dependency-free Node renderer: `node --test plugins/shipkit/kit/*.test.mjs`.

## Develop

Load a mod from its folder for one session:

```
claude --plugin-dir plugins/usage-meter
```

Saving a file reloads it. Check and test it:

```
claude plugin validate plugins/usage-meter
claude plugin test plugins/usage-meter
```
