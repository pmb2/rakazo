# GBot CLI

Chat with your [GBot](https://gbot.backus.agency) bots and delegate tasks from a terminal or script.

## Install

Requires Node.js 24.24.0 or newer in the 24.x line, or Node.js 26.15.1 or newer.

```sh
npm install --global @g-bot/cli
```

## Connect to GBot

In GBot, open **Settings → API keys** and create a key. Enter the key
when prompted. If you self-host, replace `https://app.gbot.backus.agency` with your GBot base URL.

```sh
gbot login --url https://app.gbot.backus.agency
gbot bots
```

## Chat and delegate tasks

Use a bot's exact name or the ID shown by `gbot bots`. The examples use a bot
named `Research`.

```sh
gbot chat Research "Summarize this week's release notes"
gbot task create Research "Compare these three vendors and report back"
gbot task get TASK_ID
gbot task wait TASK_ID
gbot task send TASK_ID "Include pricing in the comparison"
```

Replace `TASK_ID` with the ID printed by `gbot task create`. Add `--wait` to
`task create` or `task send` to wait in the same command. Add `--json` to bot,
chat, or task commands for machine-readable output. For scripts, set
`GBOT_URL` and `GBOT_API_KEY` to override the saved login.

Run `gbot --help` for command options. See the
[GBot API documentation](https://github.com/elie222/gbot/blob/main/docs/bot-api.md)
for more on authentication, tasks, and callbacks.
