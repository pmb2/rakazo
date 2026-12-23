# Google sign-in connector

Last updated: 2026-12-23

## What it does

G-Bot now treats Google sign-in as a first-class, preferred way for bots to sign in to websites
and apps. Once a user connects their Google account once, bots:

- recognize Google sign-in controls on any sign-in, sign-up or "log in to continue" page
  (`Continue with Google`, `Sign in with Google`, `Log in with Google`, Google logo buttons, and
  localized variants);
- click Google sign-in before asking for a site password or creating a new one;
- fill the saved Google login only on `https://accounts.google.com` with `browser_act`
  `fill_secret` (`username`, then `password`), choose the matching account on the account chooser,
  and finish consent;
- use an already signed-in Google browser session when one exists;
- handle Google verification with the saved authenticator code (`fill_code` with `secret`), a
  readable email inbox, a `oneTimeCode` request, or `request_takeover` for passkeys, CAPTCHAs and
  other protected steps;
- fall back to a saved site login or `request_secret` if Google sign-in is unavailable, and never
  claim an account is connected before it actually is.

## Connecting a Google account (one time per user)

1. Open **Settings → Vault → New → Login** (or ask any bot to "connect my Google account").
2. Set the site to `https://accounts.google.com`.
3. Enter the Google account email as the username and the password as the password. Add an
   **Authenticator key** if the account uses one. Save.
4. Optionally sign in to Google once on the bot's computer browser profile for `request_takeover`
   flows. The saved Vault login is enough to fill Google's email/password steps automatically.

Never send a Google password in chat. The bot only sees the Vault item's metadata: name, origin,
username, `alsoOn`, and whether an `authenticatorCode` is available. Bots cannot read the password
or key, and a Google login fills only on `https://accounts.google.com`.

## Why a saved Google login instead of a Google OAuth API token

A Google OAuth token authorizes Google APIs for the app that requested it; it cannot be replayed
into unrelated sites' own "Sign in with Google" clients. Sites such as Instacart and Instagram
expect their own Google Identity flow in a browser with an active Google session. The connector
therefore uses G-Bot's existing secure browser-login automation and Vault origin binding to drive
that real Google sign-in flow safely. No third-party passwords are typed into another site.

## Implementation

- Built-in skill **Google Sign-In** (`builtin:Google Sign-In`) in
  `packages/adapters/src/tools/builtin-skills.prompt.ts`, available to every account and listed in
  the skills catalog.
- Always-on Google sign-in guidance in `secretGuidance()` in
  `packages/adapters/src/runs/assembly/run-instructions.prompt.ts`; included only when
  `request_secret`, `browser_act`, and `list_secrets` are offered to the run.
- Tests updated/added in:
  - `packages/adapters/src/tools/builtin-skills.test.ts`
  - `packages/adapters/src/runs/executor/executor.test.ts`
- User documentation: `docs/bot-secrets.md` section **Google sign-in**.

## Live deployment record (2026-12-23)

- Code commit: `e8d2d134563d001506f8e66c2437d5b2d0954e88` on `fork/sync/gbot-20261223`
  ("feat(google): prefer saved Google account for site sign-in").
- App image: `gbot-app:google-20261223` (image ID `sha256:8f9ae9976bc04402da7b6cd7faf73aa186f2844ab55bb9da249a83a25e17eb14`).
- Pre-deploy DB dump: `rakazo-pre-deploy-google-20261223.dump` (146,540,606 bytes, verified with
  `pg_restore -l`). No schema migration was required.
- Updated `C:\Users\TBA\rakazo\.env` `GBOT_IMAGE_TAG=google-20261223` (backup
  `.env.bak-deploy-google-20261223`); recreated `rakazo-api-1`, `rakazo-web-1`,
  `rakazo-worker-1`; kept `rakazo-supervisor-1` on `rakazo-supervisor:770627879fc8`.
- Verification: local and public `/health` HTTP 200; healthy containers on the new image; API and
  worker logs show normal startup; authenticated `POST /rpc/agentSkills/list` returns
  `{"id":"builtin:Google Sign-In","name":"Google Sign-In","description":"Use your saved Google
  account to sign in to sites that offer it."}` for both Hailey and Paulie. The existing
  `models/list`, `routines/list`, `spaces/list`, and `connections/list` RPCs remain 200.
- Targeted tests: `executor.test.ts` (178 passed), `skill-tools.test.ts` (24 passed), and the new
  builtin-skill test passed. The pre-existing `builtin-skills.test.ts` "links only to published
  docs pages" case still fails because the custom fork points at `gbot.backus.agency` while that
  test regex expects `gbot.com`; unrelated to this change.
- `scripts/custom/patches/gbot-custom.patch` regenerated from `02def30499..e8d2d13456`:
  **91 files, 3307 insertions, 219 deletions**.

## Remaining user action

Each person still needs to save their own Google account once in their Vault (steps above). After
that, every bot in their Spaces will automatically prefer Google sign-in on sites that offer it.
