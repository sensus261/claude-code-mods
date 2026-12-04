# claude-code-mods

Two small mods for the Claude Code terminal UI, and a workflow toolkit. Install any of them alone.

| Plugin | What it does |
| --- | --- |
| `usage-meter` | A row above the prompt with your session (5h) and weekly plan usage as bars, with the time until each resets. `/limits` opens a pane with pace, a hit-the-limit forecast, context and session cost. |
| `working-critter` | A tiny pixel crew trots above the prompt while Claude is working: the main critter leads and reacts to what Claude does, with one follower per running subagent, background shell and monitor. Terminal only. |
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

## Install

At the prompt of a terminal session:

```
/plugin install usage-meter --marketplace sensus261/claude-code-mods
/plugin install working-critter --marketplace sensus261/claude-code-mods
/plugin install shipkit --marketplace sensus261/claude-code-mods
```

From a shell:

```
claude plugin install usage-meter --marketplace sensus261/claude-code-mods
claude plugin install working-critter --marketplace sensus261/claude-code-mods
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
plugins/shipkit/                    skills/ (forge, harvest), kit/ (renderer, templates, profile guide), tests
```

Each mod is a self-contained hooks module: `hooks/hooks.json` points at `hooks/register.tsx`. `shipkit` is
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
