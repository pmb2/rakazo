# CLI

The GBot CLI lets you chat with bots and delegate tasks from your terminal.

## Install

Install
[`@g-bot/cli` from npm](https://www.npmjs.com/package/@g-bot/cli) with Node.js 24.24.0 or newer in the 24.x line, or Node.js 26.15.1 or newer.

```sh
npm install --global @g-bot/cli
```

## Sign in

[Create an API key](./bot-api.md#api-keys), then enter it when prompted. The CLI saves
your URL and key. If you self-host, replace `https://app.gbot.backus.agency` with your GBot base URL.

```sh
gbot login --url https://app.gbot.backus.agency
gbot bots
```

## Chat and run tasks

Replace `Research` with a bot name or ID from `gbot bots`.

```sh
gbot chat Research "What changed on our pricing page this week?"
gbot task create Research "Watch for new model releases and report daily" --wait
gbot task wait TASK_ID
gbot task send TASK_ID "Yes, post it"
```

Replace `TASK_ID` with the ID returned by `gbot task create`.

`GBOT_URL` and `GBOT_API_KEY` override the saved login. Add `--json` for machine-readable
output.

## Build from source

From a checkout of the repository, run:

```sh
pnpm install
pnpm --filter @g-bot/cli build
alias gbot="node $PWD/apps/cli/dist/gbot.js"
```
