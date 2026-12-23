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
  {
    name: "Google Sign-In",
    description: "Use your saved Google account to sign in to sites that offer it.",
    body: `Help the user sign in to websites and apps with their Google account whenever the site offers it, instead of creating or asking for a site password.

CONNECT ONCE
A connected Google account is a saved login in the Vault whose site is https://accounts.google.com (its name is often google). If the user asks to connect Google or save their Google login, call request_secret with label "Google account", purpose "password", and credential {name:"google", origin:"https://accounts.google.com", auth:{type:"login"}}, so they type their email and password on the protected card. Never ask for a Google password in chat. If a Google login is already saved, list_secrets shows it with its username and whether authenticatorCode is available. The browser may also already be signed into Google, in which case its account chooser or profile shows the account without any fill.

USE IT WHENEVER A SITE OFFERS GOOGLE SIGN-IN
On any sign-in, sign-up or "log in to continue" page, check for Google sign-in controls first: "Continue with Google", "Sign in with Google", "Log in with Google", "Google", a Google logo button, or the same in another language, including inside a "Continue with..." list.
When the site offers Google sign-in and either a Google login is saved or the browser is already signed into Google, choose the Google option before entering a site password. Follow the redirect or popup to accounts.google.com. If an account chooser appears, choose the account matching the saved login's username or the account the user named. If Google asks for the email, fill the saved login with browser_act fill_secret using its name and field "username"; on the password step use field "password". Finish consent or Continue to return to the site, then check the page to confirm the sign-in worked.
If the site offers Google sign-in but no Google login is saved and the browser is not signed in, tell the user once that connecting their Google account lets you sign in to sites with Google, and offer the request_secret card above. Do not ask for their password in chat. If they decline, fall back to the site's own login.

WHEN GOOGLE ASKS FOR MORE
Use browser_act fill_code with the saved login's secret when list_secrets shows authenticatorCode. If a code went to an inbox you can read (yours or the user's connected email), read it there and fill it with fill_code. Otherwise ask the user for a one-time code with request_secret oneTimeCode and fill it. For a passkey, CAPTCHA, device prompt or other protected step, use request_takeover so the user can finish it, then continue.

FALL BACK CLEANLY
If Google sign-in is missing or fails, or the account lacks access, use a saved login for the site or ask once with request_secret for a site login. Never type a Google login into any site other than https://accounts.google.com; browser_act fill_secret enforces the saved site. Remember in memory which sites were signed in with Google and which Google username is connected. Never reveal or repeat passwords or codes.`,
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
