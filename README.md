# jim-io for Herdr

**Turn every incoming piece of work into its own LLM session in a Herdr tab, and watch each one flow from input to output.**

jim-io is a [Herdr](https://herdr.dev) plugin. It runs one input poller per service (Jira, Slack, Sentry, GitHub, Snowflake). Each poller is your default LLM (Claude Code unless you change it) running in its own Herdr tab and using that service's MCP server. When a poller finds work, jim-io:

1. opens a **new Herdr tab** for it with the Herdr CLI,
2. starts a fresh LLM session there with instructions for that kind of work,
3. makes sure the work has a **Jira ticket** (the session creates one if none exists),
4. tracks each step on the **Flow board** until there is an output: a pull request, a Slack reply, or a PR review.

Outputs keep producing work. Every pull request gets a **watcher session** beside it. Each new PR comment or CI result becomes a **sub-input** with its own tab and session, and that session produces a **sub-output**: a reply, a commit, or "no action needed". The Flow board and its timeline show the full chain for any output.

![The Flow board in Herdr](docs/screenshots/flow-board.png)

## What runs where

| Herdr tab | Session | Started by | Reports with |
| --- | --- | --- | --- |
| `◆ Flow` | The Flow board (`jimio board`): funnel, lanes, timeline, scheduler | `jim-io.open` | — |
| `⇣ Slack`, `⇣ Jira`, `⇣ Sentry`, `⇣ GitHub`, `⇣ Snowflake CX` | One poller per source; the board asks each to poll on its interval | `jim-io.open` | `jimio input` |
| `JIRA-421 · 401s on EU-West…` | The work session for one input | a poller's `jimio input` | `jimio ticket`, `step`, `decision`, `output`, `done` |
| same tab, right-hand pane | The PR watcher for that work's pull request | the work's `jimio output pr` | `jimio sub-input`, `done` |
| `↳ PR #934 · @dana` | One session per PR comment or CI result | the watcher's `jimio sub-input` | `jimio sub-step`, `sub-output` |

Every session is an ordinary terminal running your agent. Open any tab to read what it is doing, or type into it to steer it. Herdr's sidebar shows which sessions are working, blocked, or done.

```
 ⇣ Slack ─┐                                         ┌─▶ Slack reply
 ⇣ Jira ──┤  jimio input ─▶ new tab + LLM session ──┼─▶ Pull request ──▶ watcher session
 ⇣ Sentry ┤     (Jira ticket, steps, decisions)     └─▶ PR review              │
 ⇣ GitHub ┤                                                                    │ jimio sub-input
 ⇣ Snowflake                                ↳ new tab + session per comment / CI result
                                                       └─▶ reply · commit · no action
```

## Screenshots

These were taken in Herdr UI (herdr 0.7.4 on macOS) running the **demo**. In the demo, a scripted stand-in plays the LLM and the MCP data is sample data (an imaginary "acme" org). The tabs, panes, board, timeline and web view are the real plugin working through the Herdr CLI.

| | |
| --- | --- |
| ![Input poller tab](docs/screenshots/poller-tab.png) **An input poller tab.** The Slack poller checks for work and hands each piece to `jimio input`. | ![Work session tab](docs/screenshots/work-tab.png) **A work session tab.** The session reports progress with `jimio`; the PR watcher runs in the right-hand pane. |
| ![Decision on the board](docs/screenshots/decision.png) **A decision surfaces on the board.** Press `1` or `2`; the answer is typed into the waiting session. | ![Timeline panel](docs/screenshots/timeline.png) **The timeline.** Every input, step, output, sub-input and sub-output that produced this output, newest first. |

![Web flow view in Herdr UI](docs/screenshots/web-view.png)

**The web flow view.** It shows the same data in a browser tab: run `jim-io.web` in Herdr UI, or open `http://127.0.0.1:7878`. Click any card for its timeline.

## Install

Requirements: Herdr 0.7 or later, Node 20 or later, your agent CLI (`claude` by default), and MCP servers for the services you use, configured for that agent.

```sh
herdr plugin install aantix/herdr-jim-io
# or, from a checkout:
herdr plugin link /path/to/herdr-jim-io

herdr plugin action invoke jim-io.demo   # try it with sample data first
herdr plugin action invoke jim-io.open   # start for real: Flow board + input pollers
```

`jim-io.open` is also bound to `prefix+J`.

### MCP servers

jim-io doesn't talk to Jira, Slack, Sentry, GitHub or Snowflake itself; the sessions do, through MCP. Configure the servers once for your agent, for example with Claude Code:

```sh
claude mcp add --scope user jira      -- <your Jira / Atlassian MCP server>
claude mcp add --scope user slack     -- <your Slack MCP server>
claude mcp add --scope user sentry    -- <your Sentry MCP server>
claude mcp add --scope user github    -- <your GitHub MCP server>
claude mcp add --scope user snowflake -- <your Snowflake MCP server>
```

Epics can also use Google Docs, Figma, Playwright and iOS Simulator MCP servers for PRDs, designs and end-to-end proof screenshots.

### Configuration

`herdr plugin config-dir jim-io` prints the folder holding `config.json`. It is written with defaults on first start:

```jsonc
{
  "agent": { "kind": "claude", "args": [] },   // any `herdr agent start --kind` agent: codex, gemini, opencode, …
  "autostart": false,                           // create the workspace and pollers whenever Herdr starts
  "workspace_label": "jim-io",
  "cwd": "~",                                   // where work tabs open; sessions make git worktrees from here
  "repos": { "api-service": "~/dev/api-service" },
  "jira_url": "https://acme.atlassian.net",
  "watch_every_minutes": 3,
  "close_done_tabs": false,
  "web": { "port": 7878 },
  "sources": {
    "slack":     { "enabled": true, "every_minutes": 5,  "instructions": "Messages in #incidents, DMs and @-mentions that ask me to fix, investigate, answer or review something." },
    "jira":      { "enabled": true, "every_minutes": 10, "instructions": "Bugs and epics assigned to me in To Do." },
    "sentry":    { "enabled": true, "every_minutes": 10, "instructions": "New or regressed issues with at least 50 events in 24h." },
    "github":    { "enabled": true, "every_minutes": 5,  "instructions": "PRs where my or my team's review is requested." },
    "snowflake": { "enabled": true, "every_minutes": 30, "instructions": "CX.TICKETS from the last 24h, clustered by symptom; 3+ tickets is one piece of work." }
  }
}
```

Each source's `instructions` is what its poller looks for, in plain language. To give your agent the same permission for the `jimio` command in every session, add it to the agent's arguments. With Claude Code: `"args": ["--allowedTools", "Bash(jimio:*)"]`.

## The Flow board

| Key | Action |
| --- | --- |
| `↑` `↓` | select a work item or sub-item |
| `⏎` | open or close its timeline (for a sub-item: only the events that led to it) |
| `g` | go to that session's Herdr tab |
| `1`–`9` | answer the selected item's decision; the answer is typed into the waiting session as `DECISION: …` |
| `p` | ask every poller and watcher to check now |
| `w` | show the web view's address |

A session stuck on a permission prompt shows as **Waiting for approval in its tab**. jim-io's `pane.agent_status_changed` hook watches for this, and Herdr sends a notification.

## The `jimio` command

Sessions report through `jimio`, which is on `PATH` in every jim-io tab. The work item and sub-item come from the tab's environment, so sessions never pass ids.

```
jimio input --source slack --ref URL --title T --text T --kind bug|epic|question|review [--who] [--where] [--jira KEY] [--repo R]
jimio ticket KEY [--created]          jimio step N "what happened"        jimio note "text" [--url]
jimio decision "Q" --option A --option B [--context C]     → wait for "DECISION: …"
jimio output pr|prreply|slack --label L --url U --body B    jimio done "final status"
jimio sub-input comment|ci_fail|ci_pass --who W --text T --url U
jimio sub-step "what you did"         jimio sub-output prreply|commit|note --label L [--url U]
jimio list · show ID · answer ID N · go ID · poll · state
```

State lives in the plugin's state directory: one JSON file per work item, holding its full event log. The board, the web view and `jimio show` all read it.

## How it uses Herdr

The whole Herdr CLI is the plugin API (`HERDR_BIN_PATH`):

- `workspace create`, `tab create --env …`, `pane split`: a tab per input and per sub-input, and a pane per PR watcher. Each has `JIMIO_ITEM` / `JIMIO_SUB` in its environment.
- `agent start <name> --kind <agent> --pane …`, `agent prompt` (Herdr 0.9+): start the default LLM in each pane and hand it instructions. On Herdr 0.7 and 0.8, jim-io starts the agent with `pane run`, names it with `agent rename`, and submits prompts with `pane run`. Long prompts are written to files, and the session is told to read them.
- `agent get`: polls are sent only to idle sessions.
- `tab rename`: tabs are renamed to the Jira key once the ticket is known.
- `pane report-metadata`, `notification show`: sidebar tokens, decision and done notifications.
- `[[startup]]`, `[[actions]]`, `[[panes]]`, `[[events]]` and a key binding in `herdr-plugin.toml`.

## Develop

```sh
npm test        # end-to-end demo run against test/fake-herdr.mjs, a tmux-backed stand-in for the herdr CLI
```

`test/fake-herdr.mjs` implements only the CLI calls jim-io makes. It exists so the flow can be tested where Herdr isn't installed. The screenshots above come from real Herdr.

## License

MIT
