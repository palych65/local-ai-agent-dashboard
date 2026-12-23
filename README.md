# Local AI Agent Dashboard: live agent management for Claude Code and Claude Opus 5.6

**A live dashboard that runs on your own computer and shows every AI agent you have: what it is doing right now, what it costs, when it runs, how close you are to your limits, and what is waiting for your decision.**

It was built with, and for, **Claude Opus 5.6** agents running in **Claude Code**. It works just as well with other Claude models, and with [any other agent](#other-models-and-other-agents) that can write a line of JSON.

![The live house: AI agents working, talking and resting in their team rooms, then a close look at one Claude Opus 5.6 agent and its steps](docs/images/live.gif)

- **Local and private.** It listens on `127.0.0.1` only. No account, no cloud, no telemetry.
- **Nothing to install.** Python 3.9 or newer and a browser. No packages, no build step.
- **All your machines in one place.** It reads agents on other computers over ssh, with nothing installed there.
- **Read-only by design.** It never reads your logins. The only thing it writes on an agent's machine is your answer to a request.

## Try it in one minute

```bash
git clone https://github.com/palych65/local-ai-agent-dashboard.git
```

```bash
cd local-ai-agent-dashboard && python3 serve.py --demo --open
```

The demo is a made-up company with 25 agents in five teams. Everything in the pictures here comes from it.

## What you see

### Live house: what every agent is doing now

Each team has a room, laid out from your own list of agents. Agents sit at a desk when they work, meet when they hand work over, sleep between runs, and queue in your office when they need you. Click one to follow its steps as they happen: files read, commands run, pages searched, its checklist, its instructions, its to-dos and its past runs.

![Live agent monitoring at night: one Claude Opus 5.6 agent selected, with its current step, checklist and changed files](docs/images/live-house-night.webp)

### Your desk: approve, decline or ask

Agents leave you requests as plain Markdown files. You read them in one place and answer with a click. The answer is saved next to the request, where the agent finds it at its next run.

![Human in the loop: the desk with three requests from AI agents and the buttons Approve, Decline, Ask for more and Comment](docs/images/desk.webp)

### Overview: limits, cost and health

The 5-hour and weekly limits of each Claude subscription, cost and tokens for today, 7 and 30 days, and every agent with its health. The details of an agent show where it runs, what it reads, what it produces and how its last runs went.

![Overview of an AI agent dashboard: Claude 5-hour and weekly limits by account, cost, tokens and the tree of agents](docs/images/overview.webp)

### Usage: tokens and cost over time

Cost, tokens and runs per day and per week, by team, and how fast each account uses up its week.

![Claude Code token usage and cost per day and per week by team, with the weekly limit used per account](docs/images/usage.webp)

### Schedule: busy hours and where agents could move

When each account is busy, which agents run in those hours, and which account still has room for them. These are suggestions: the dashboard never changes how an agent runs.

![Schedule view with a heat map of busy hours and suggestions for moving AI agents to another account](docs/images/schedule.webp)

## Connect your own agents

### 1. Save each run to a file

For a headless Claude Code agent, add two options and send the output to a file with the time in its name:

```bash
claude -p "$(cat prompt.md)" --model claude-opus-5-6 --output-format stream-json --verbose > logs/run-$(date +%Y%m%d-%H%M%S).jsonl
```

That file has everything: steps, tokens, cost, limits and the result. Your own interactive Claude Code sessions are already saved on your computer, in `~/.claude/projects/`, and the dashboard reads those too (without cost or limits, which are not in them).

### 2. Tell the dashboard about it

```bash
python3 register.py add --team Engineering --id bug-fixer --name "Bug fixer" --what "Reproduces a bug, then fixes it." --model claude-opus-5-6 --account Main --schedule "weekdays 09:00" --runs "~/agents/bug-fixer/logs/run-*.jsonl"
```

This creates `agents.json`. You can also copy [agents.example.json](agents.example.json) and edit it by hand.

### 3. Check it and start

```bash
python3 register.py list
```

```bash
python3 serve.py --open
```

`list` shows how many run logs it found for each agent. The dashboard is at <http://127.0.0.1:8765>. Use `--port` for another port.

### Let your agents register themselves

Put this in your `CLAUDE.md`, with your own path, and new agents appear on the dashboard by themselves:

```markdown
## Agents go on the dashboard
When you create an agent that keeps running after the session ends, or change its schedule, machine or purpose,
register it in the same task: `python3 ~/local-ai-agent-dashboard/register.py add --help`.
Save every run with `--output-format stream-json --verbose` to logs/run-YYYYMMDD-HHMMSS.jsonl.
Name the account an agent uses. Never write a token or key.
```

## Other models and other agents

The dashboard recognises four kinds of run log by their content, so you can mix them:

| Log | Steps | Tokens | Cost | Limits |
|---|---|---|---|---|
| Claude Code, `--output-format stream-json --verbose` | yes | yes | yes | yes |
| Claude Code, `--output-format json` | no | yes | yes | no |
| Your own Claude Code sessions, `~/.claude/projects/*/*.jsonl` | yes | yes | no | no |
| Any other agent, in the simple format below | yes | yes | yes | no |

Claude Opus 5.6, Sonnet, Haiku and any later Claude model need no setting, because the log says which model ran. An agent built on another model or framework writes one line of JSON when it starts, one for each step, and one at the end:

```json
{"type": "start", "time": "2026-12-01T09:00:00Z", "model": "llama-3.3-70b"}
{"type": "step", "time": "2026-12-01T09:00:20Z", "kind": "web", "text": "Searching for delivery times"}
{"type": "end", "time": "2026-12-01T09:04:00Z", "status": "ok", "summary": "Found three sources.", "input_tokens": 5200, "output_tokens": 800, "cost_usd": 0}
```

- `kind` picks the icon: `web`, `read`, `build`, `test`, `talk`, `verdict`, `review`, `plan`, `helper`, `tool` or `work`.
- `status` is `ok`, or anything else for a failure.
- Only `type` and `time` are required. Write each line as it happens, one file per run.

## Requests, hand-offs and to-dos

All three are optional, and all three are plain files.

**Requests.** Give an agent an `inbox` folder. When it needs you, it writes a Markdown file there, starting with a `# question`. Your answer appears next to it: `release.md` gets `release.answer.json`:

```json
{"answer": "approve", "note": "Go ahead, but not on a Friday.", "at": "2026-12-01T10:12:00Z", "earlier": []}
```

`answer` is `approve`, `decline`, `ask` or `comment`. If you ask or comment, the agent updates its request and it comes back to your desk. Tell the agent about it in its instructions:

```markdown
When you need my decision, write inbox/<topic>.md: a first line "# <the question>", then what I need to know to decide.
At the start of every run, read inbox/*.answer.json. Act on "approve" and "decline". For "ask" and "comment", do what
the note says and update the request.
```

**Hand-offs.** Agents that work together add a line to a shared file, which you list under `handoffs` for that machine:

```json
{"time": "2026-12-01T09:05:00Z", "from": "Research/web", "to": "Content/writer", "kind": "handoff", "text": "Seven findings are safe to use.", "item": "packaging"}
```

`kind` is `handoff`, `agree`, `argue`, `note` or `escalate`.

**To-dos.** Point `todo` at a Markdown file, and its open `- [ ]` boxes show up with the agent.

## Agents on other machines

Add the machine with the name you use for ssh:

```bash
python3 register.py machine --id server --name "Home server" --ssh me@server.local
```

Then register agents with `--machine server`. You need a login that works without a password prompt (an ssh key), and Python 3.9 or newer on that machine. The reader is sent through the connection each time, so there is nothing to install or update there. It stays connected only while the live house is open.

## Start it when you log in

<details>
<summary>macOS (launchd)</summary>

Run this in the dashboard's folder:

```bash
cat > ~/Library/LaunchAgents/local.agent-dashboard.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.agent-dashboard</string>
  <key>ProgramArguments</key><array><string>$(command -v python3)</string><string>$PWD/serve.py</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
EOF
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.agent-dashboard.plist
```

</details>

<details>
<summary>Linux (systemd)</summary>

Run this in the dashboard's folder:

```bash
mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/agent-dashboard.service <<EOF
[Unit]
Description=Local AI agent dashboard
[Service]
ExecStart=$(command -v python3) "$PWD/serve.py"
Restart=on-failure
[Install]
WantedBy=default.target
EOF
```

```bash
systemctl --user enable --now agent-dashboard
```

</details>

## Settings in agents.json

Only `team` and `id` are required for an agent. Everything else adds something to the page.

<details>
<summary>All fields</summary>

**Agent**

| Field | What it does |
|---|---|
| `team`, `id` | Its room and its short name. Together they are its address: `Engineering/bug-fixer` |
| `name`, `what` | The name on the page, and one or two sentences about what it does |
| `machine` | A machine id. Default: the first machine |
| `kind` | `agent` (thinks with a model), `script` (scheduled code) or `service` (always on). Scripts and services are drawn as robots |
| `role` | `lead` or `reviewer`, for how it looks in the house |
| `runs` | Its run logs: a path with `*`, or a list of them |
| `model`, `schedule`, `started_by`, `folder`, `inputs`, `outputs`, `group` | Shown on its page, as you write them |
| `account` | Your name for the account it uses. Never a key |
| `event_driven` | `true` if it runs when work arrives, so it gets no advice about hours |
| `instructions` | Files to show under Instructions |
| `inbox`, `todo` | Its requests folder and its to-do file |
| `label` | Its launchd label or systemd unit, to show whether the job is loaded and how it last ended |
| `log` | A log file, to show its last line |
| `private` | `true` hides the text of its steps and results |
| `enabled` | `false` shows it as switched off |

**Team**: `id`, `name`, `color` (such as `"#3a86e0"`), `private`, `floor` (`wood`, `carpet` or `tile`).

**Machine**: `id`, `name`, `desc`, `ssh`, `handoffs` (a list of files).

**Accounts**: `{"API key": {"kind": "api", "note": "for small side jobs"}}`. `kind` is `subscription`, `api` or `other`. Subscriptions are found by themselves.

**The rest**: `title`, `refresh_minutes` (10), and `stale_minutes` (15: an unfinished run that has been silent this long counts as stopped).

</details>

## Privacy and security

- The server listens on `127.0.0.1`. It refuses requests that name another host or come from another website.
- It does not read login files, keys or the settings of running processes. Accounts are told apart by the time their weekly limit resets, and named by you.
- Text that looks like a token, key or password is hidden before it leaves the machine it was found on. This catches the usual formats, not every possible secret.
- `agents.json` is refused if it contains something that looks like a key.
- `agents.json`, `data/` and `demo/` are in `.gitignore`, so your setup does not end up in a commit.
- Do not put the dashboard on the open internet. It has no login of its own.

## How it works

| File | What it does |
|---|---|
| [serve.py](serve.py) | The local server |
| [probe.py](probe.py) | Reads the logs on one machine, directly or over ssh |
| [collect.py](collect.py) | Adds everything up and keeps the history in SQLite |
| [config.py](config.py), [register.py](register.py) | Your list of agents |
| [demo.py](demo.py) | The made-up company |
| [web/](web) | The page: plain JavaScript and canvas |

Run the tests with `python3 -m unittest discover tests`.

It has been used on macOS, reading agents on macOS and Linux. Windows has not been tried.

## Questions

### How do I monitor several Claude Code agents at once?

Save each agent's runs with `--output-format stream-json --verbose`, register each one, and open the live house. Every agent with an unfinished run shows its current step, on any of your machines.

### How do I see Claude Code token usage and cost for each agent?

The Usage tab shows both, per day, per week and per agent. Cost is Claude Code's own estimate at list prices. On a subscription you are not billed for it: read it as how much of your plan a run used.

### How close am I to my Claude weekly limit?

The Overview shows the 5-hour and the weekly limit of each subscription, as reported to its latest run. Use on that account since then, by you or by anything else, shows up after the next logged run.

### Is this only for Claude Opus 5.6?

No. It was made with and for Claude Opus 5.6, and every other Claude model works the same way. Agents on other models use the [simple log format](#other-models-and-other-agents).

### Does it start, stop or change my agents?

No. It shows them, and passes your answers on. You stay in charge of how they run.

### Does anything leave my computer?

Not to any service. The dashboard talks only to your browser and, over ssh, to the machines you add.

## Licence

[MIT](LICENSE). This is an independent project. It is not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.
