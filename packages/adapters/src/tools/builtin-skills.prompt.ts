import { buildSkillMd } from "@g-bot/core";

const GBOT_DOCS: ReadonlyArray<readonly [topics: string, url: string]> = [
  ["Getting started, first bot, what GBot does", "https://gbot.backus.agency/docs.md"],
  [
    "Creating bots, chatting, bot settings, sidebar, search",
    "https://gbot.backus.agency/docs/bots-and-chats.md",
  ],
  [
    "Importing an OpenClaw, Hermes, Grok Bot or ChatGPT agent",
    "https://gbot.backus.agency/docs/import-an-agent.md",
  ],
  [
    "Connecting apps and integrations (Gmail, GitHub, MCP tools)",
    "https://gbot.backus.agency/docs/integrations.md",
  ],
  ["Slack, Telegram, WhatsApp and other chat apps", "https://gbot.backus.agency/docs/messaging-apps.md"],
  ["Routines, schedules and triggers", "https://gbot.backus.agency/docs/routines.md"],
  ["The bot's computer, files, using your own computer", "https://gbot.backus.agency/docs/computer.md"],
  ["Memory", "https://gbot.backus.agency/docs/memory.md"],
  ["Skills", "https://gbot.backus.agency/docs/skills.md"],
  ["Approvals, Allow and Block lists", "https://gbot.backus.agency/docs/approvals.md"],
  ["Group chats, bots working together, subagents", "https://gbot.backus.agency/docs/groups.md"],
  ["Voice, calls, spoken replies", "https://gbot.backus.agency/docs/voice-and-calls.md"],
  ["Models, providers, API keys, fallbacks, usage", "https://gbot.backus.agency/docs/models.md"],
  ["Spaces", "https://gbot.backus.agency/docs/spaces.md"],
  ["Saved credentials and website logins", "https://gbot.backus.agency/docs/bot-secrets.md"],
  [
    "Account, preferences, data export, credits, plans, billing",
    "https://gbot.backus.agency/docs/account.md",
  ],
  ["Desktop app", "https://gbot.backus.agency/docs/desktop-app.md"],
  ["Mobile app", "https://gbot.backus.agency/docs/mobile-app.md"],
  ["Bots that create and manage bots", "https://gbot.backus.agency/docs/fleet-management.md"],
  ["Building a plugin", "https://gbot.backus.agency/docs/build-a-plugin.md"],
  [
    "Self-hosted computer providers and dev sandboxes",
    "https://gbot.backus.agency/docs/self-host-sandbox-providers.md",
  ],
  ["Self-hosting", "https://gbot.backus.agency/docs/self-host.md"],
  ["Self-hosted server configuration", "https://gbot.backus.agency/docs/self-host-configuration.md"],
  ["Release notes, what changed in each version", "https://gbot.backus.agency/changelog.md"],
];

/** Fixed URLs, so fetching one can't carry anything out of a run. */
export const GBOT_DOCS_URLS = GBOT_DOCS.map(([, url]) => url);

/**
 * Built-in Agent Skills (SKILL.md recipes) available to every user.
 * Only generic how-tos; no account-specific content.
 * Descriptions show in the / picker (truncated at 72) and inject every turn in the skills catalog.
 */
const SKILLS: Array<{ name: string; description: string; body: string }> = [
  {
    name: "Grill Me",
    description: "Interview me relentlessly about a plan or design until we align.",
    body: `Interview the user relentlessly about every aspect of their plan or design until you reach a shared understanding. Walk down each branch of the decision tree, resolving dependencies between decisions one by one. For each question, provide your recommended answer.

Ask one question at a time.

If a question can be answered by exploring the codebase or available context, explore it instead of asking.`,
  },
  {
    name: "GBot",
    description: "What GBot is and how to use it: chat apps, computers, billing, hosting",
    body: `Answer questions about GBot itself from its docs. Fetch the matching page with web_fetch before answering, then answer briefly in your own words and link the page. If fetching fails or is unavailable, use only this index and currentRun and link the page. Never invent menus, buttons, or steps the page doesn't show. Account-specific facts (credit balance, plan, usage) aren't in the docs: point to the screen that shows them.

${GBOT_DOCS.map(([topics, url]) => `- ${topics}: ${url}`).join("\n")}

Check currentRun and find_tool. Verify menus before suggesting them. Supported providers may be unconfigured. A working computer can lack dev sandboxes.

In the release notes, entries under Unreleased are not in a release yet, and a self-hosted server may run an older release than the newest one listed.

GBot is open source; its code is at github.com/elie222/gbot.`,
  },
];

export const BUILTIN_AGENT_SKILLS: Array<{
  name: string;
  description: string;
  content: string;
}> = SKILLS.map(({ name, description, body }) => ({
  name,
  description,
  content: buildSkillMd({ name, description, body }),
}));
