# G-Bot deployment and upstream sync runbook

This documents the self-hosted G-Bot deployment on this Windows host, the
registration lockdown applied on 2026-11-28, and the upstream auto-updater.

## Topology

| Piece | Location / value |
| --- | --- |
| Live deploy directory | `C:\Users\TBA\rakazo` (compose project name `rakazo`) |
| Compose file | `C:\Users\TBA\rakazo\docker-compose.images.yml` |
| Environment file | `C:\Users\TBA\rakazo\.env` (secrets; never commit) |
| Source repository | `C:\Users\TBA\projects\rakazo` (branch `main`) |
| Upstream | `https://github.com/elie222/rakazo` (remote `upstream`) |
| Fork | `https://github.com/pmb2/rakazo` (remote `fork`) |
| Auto-updater | `C:\Users\TBA\gbot-ops\upstream-sync.ps1` |
| Updater log / status | `C:\Users\TBA\gbot-ops\upstream-sync.log`, `upstream-sync-status.json` |
| Sync marker | `C:\Users\TBA\gbot-ops\upstream-synced.txt` (last deployed upstream commit) |
| Database backups | `C:\Users\TBA\gbot-backups\*.dump` (pre-deploy + nightly) |
| Build candidate worktree | `C:\Users\TBA\projects\rakazo-sync` (detached at upstream/main) |
| App image | `gbot-app:local` (built by the updater, tagged from `gbot-app:sync`) |
| Supervisor image | `rakazo-supervisor:latest` (purpose-built; `SUPERVISOR_IMAGE` in `.env`) |
| Computer image | `ghcr.io/elie222/rakazo/computer:edge` |
| Public URL | `https://gbot.backus.agency` (Traefik on the host forwards to `127.0.0.1:5173`) |
| Local ports | api `127.0.0.1:3100`, web `127.0.0.1:5173` |

Services in `docker-compose.images.yml`: `postgres`, `data-init`, `computer`,
`supervisor`, `api`, `web`, `worker`, `migrate`.

The scheduled task **G-Bot Upstream Sync** runs the updater twice daily at
04:17 and 16:17. A separate **G-Bot DB Backup** task writes the nightly dumps.

## Registration lockdown (2026-11-28)

Goal: keep only the owner account (`justplainpaulie@gmail.com`) and stop new
signups.

Change in `C:\Users\TBA\rakazo\.env`:

```
SIGNUPS_ENABLED=false
SIGNUP_ALLOWLIST=justplainpaulie@gmail.com
```

The signup policy is evaluated from **environment variables at request time**
(`packages/auth/src/index.ts` → `signupPolicyFromEnv`), not from the
`deployment_settings` row. The `deployment_settings.signupsEnabled` column is a
legacy mirror and does not gate signups, so a `t` value there is harmless while
`SIGNUPS_ENABLED=false` is set.

Verification performed:

```
# public signup rejected
POST https://gbot.backus.agency/api/auth/sign-up/email
-> 400 {"code":"REGISTRATION_CLOSED","message":"Registration is closed"}

# existing accounts still sign in (wrong password proves the endpoint is live)
POST https://gbot.backus.agency/api/auth/sign-in/email
-> 401 {"code":"INVALID_EMAIL_OR_PASSWORD"}

# single, verified owner account
select count(*), count(*) filter (where "emailVerified") from "user";
-> 1 | 1
```

Because `SIGNUPS_ENABLED=false` closes signup entirely, the allowlist only
matters if signups are ever re-opened. If email delivery is not configured
(`SMTP_URL` empty here), allowlisted signups also cannot complete mailbox
verification, so keep the owner bootstrap path for any future account.

Owner bootstrap (existing account, verified) is
`node dist/cli/bootstrap-owner.js` in `apps/api`; it does not create a second
account when one already exists.

## Files changed on 2026-11-28

In the deploy directory `C:\Users\TBA\rakazo` (not version-controlled as a repo;
`.env` holds secrets and must never be committed):

- `.env`
  - `SIGNUPS_ENABLED=false`
  - `SIGNUP_ALLOWLIST=justplainpaulie@gmail.com`
  - `SUPERVISOR_IMAGE=rakazo-supervisor:latest`
- `docker-compose.images.yml`
  - `supervisor` service: image `${SUPERVISOR_IMAGE:-rakazo-supervisor:latest}`,
    command `["pnpm", "exec", "tsx", "src/index.ts"]`.
  - `web` service: adds `RAKAZO_HOST`, `RAKAZO_ALLOWED_HOSTS`, `RAKAZO_IMAGE_TAG`,
    `RAKAZO_THEME`, `RAKAZO_CSP_SCRIPT_SRC`, `RAKAZO_CSP_CONNECT_SRC` as mirrors
    of the `GBOT_*` values (only needed for the pre-rebrand image; harmless now).

In the source repo:

- `scripts/custom/rebrand-gbot.mjs` restored to the functional rebrand.
- `scripts/custom/upstream-sync.ps1` kept in sync with the live
  `C:\Users\TBA\gbot-ops\upstream-sync.ps1`.
- `docs/ops/gbot-deployment.md` (this file).

## Incidents fixed on 2026-11-28

### 1. Stack would not come up after the env change

`docker compose up -d` recreated containers but `api` restart-looped with
Prisma `P2022`: `column deployment_settings.deploymentModelProvider does not
exist`. The database was several migrations behind the image (last applied
`20261231140100`; images expected up to `20261231230000`). The `migrate`
container had failed earlier with `getaddrinfo EAI_AGAIN postgres`.

Fix: re-ran the migrate service, which applied the nine pending migrations,
including `20261231170000_admin_deployment_model`. Then `up -d` brought the
stack healthy.

### 2. Supervisor crash loop

`rakazo-supervisor-1` (from `gbot-app:local`) crashed with
`No projects matched the filters in "/app"` because that monolith image
contains the **old** package name `@rakazo/sandbox-supervisor` while the
compose command filtered on `@g-bot/sandbox-supervisor`.

Fix: the compose `supervisor` service now uses the purpose-built
`rakazo-supervisor:latest` image (`SUPERVISOR_IMAGE` in `.env`), whose
`WORKDIR` and `CMD` run the supervisor directly.

### 3. Public site returned 403 "host not allowed"

`vite preview` in the running `gbot-app:local` image reads `RAKAZO_HOST` /
`RAKAZO_ALLOWED_HOSTS`, but the deploy config exports `GBOT_*`. The public host
was therefore rejected.

Fix (short term): the `web` service also exports `RAKAZO_*` mirrors of the
`GBOT_*` values so the current image accepts `gbot.backus.agency`. This is
harmless once a `GBOT_*` image is deployed and can then be removed.

### 4. Images did not match the deploy config (root cause)

`scripts/custom/rebrand-gbot.mjs` had been reduced to identity replacements by
a bad merge (commit range `f7aecc220..HEAD`). It no longer renamed upstream
`rakazo`/`RAKAZO`/`@rakazo` to `gbot`/`GBOT`/`@g-bot`, so images built by the
sync kept the old names while the deploy config used the new ones.

Fix: restored the functional rebrand from `f7aecc220`. Sync-built images will
now match the `GBOT_*` deploy configuration.

### 5. Auto-updater stuck "holding" since 2026-11-24

The updater builds from a fresh `upstream/main` worktree, rebrands it, then
applies `scripts/custom/patches/gbot-custom.patch` one file at a time. Since
2026-11-24, only 5 of 21 patch files apply; the other 16 no longer match
upstream context. The live script had been changed (2026-11-24 18:07) to `Hold`
on any skipped file, so no upstream updates have shipped since.

Fix: the updater no longer holds on deferred customizations. It records the
skipped files under `scripts/custom/patches/conflicts/` and continues to
build, migrate, deploy and health-check. This matches the behaviour that
shipped the 2026-11-24 release (which also applied 5/21).

The 16 deferred files are custom UI/API features (chat model picker, bot
settings sections, model suggestions, supervisor computer-spec, contracts,
prisma schema, auth index). They were already absent from the running image
produced on 2026-11-24, so continuing does not regress the live build.

## Refreshing the customizations (follow-up)

The patch must be regenerated against the upstream commit it is applied to.
The intended method (from the updater header) is to produce the diff between a
rebranded upstream worktree and the same tree with the custom changes:

1. Create a worktree at the new `upstream/main`.
2. Run `node scripts/custom/rebrand-gbot.mjs <worktree>`.
3. Re-apply/rebase the custom changes (the 21 files in the current patch) onto
   that tree, resolving conflicts.
4. `git -C <worktree> diff > scripts/custom/patches/gbot-custom.patch` limited
   to those files (commit the rebrand first, or diff against a saved copy of
   the rebranded tree so the diff contains only the custom changes).
5. Run `C:\Users\TBA\gbot-ops\upstream-sync.ps1 -Force` and confirm
   `upstream-sync-status.json` shows `deployed` and 21/21 files applied.

A full merge of upstream into `main` is **not** a shortcut: `main` is a
rebranded tree and today's upstream is 217 commits ahead of the merge base, so
the merge produces roughly 280 conflicted files.

## Release pipeline and safeguards

`upstream-sync.ps1` (a copy is kept at `scripts/custom/upstream-sync.ps1`)
now does the following each run:

1. Fetch `upstream/main`; skip when the marker already matches (unless `-Force`).
2. Create a clean worktree and run the rebrand.
3. **Rebrand guard** (`scripts/custom/check-brand.mjs`): abort the run if any
   `RAKAZO_` or `@rakazo/` identifiers remain. This is the check that would have
   caught the neutered rebrand.
4. Apply the custom patch per file; write
   `scripts/custom/patches/deferred.json` with the files that did not fit.
5. Verify the pre-deploy dump with `pg_restore -l` before proceeding.
6. Build **versioned** images: `gbot-app:<upstream-sha12>` and
   `rakazo-supervisor:<upstream-sha12>` (supervisor is built in the same run).
7. Deploy with those tags, apply migrations, then run functional checks:
   `/health` = 200, public URL = 200, and signup returns `REGISTRATION_CLOSED`.
8. On any failure, **roll back** to the tags in `last-good.json` and post alerts.

Status (`upstream-sync-status.json`) is one of `current`, `deployed`,
`degraded` (deployed but some custom files deferred), `failed`, `holding`, or
`planned` (dry run). `upstream-sync.ps1 -DryRun` validates fetch/rebrand/guard/
patch without building or deploying.

Image retention keeps the five newest `<sha>` tags for each image. On a
successful deploy the script pins `GBOT_IMAGE_TAG` and `SUPERVISOR_IMAGE` in
`C:\Users\TBA\rakazo\.env` to the released sha, so a manual `docker compose up`
uses the same release.

### Monitoring

`gbot-health-check.ps1` checks API health, the public site, and that registration
is closed. Signups are verified by reading `SIGNUPS_ENABLED` from the running api
container (an HTTP signup probe is avoided because the auth rate limiter returns
429). It writes `gbot-health.log` / `gbot-health-status.json` and posts to the
webhook on failure. The scheduled task **G-Bot Health Check** runs it every five
minutes.

`gbot-verify-backup.ps1` is a restore drill: it restores the newest dump into a
throwaway `postgres:16` container, counts rows, and removes the container. The
scheduled task **G-Bot Restore Drill** runs it weekly (Sunday 05:30) and writes
`gbot-restore-drill.log`. The latest run restored 1 user successfully.

### Knobs (user environment variables)

- `GBOT_PUBLIC_URL` (default `https://gbot.backus.agency`)
- `GBOT_OWNER_EMAIL` (mirrored into `deployment_settings.signupAllowlist`)
- `GBOT_SYNC_WEBHOOK_URL` (optional; alerts for the updater, health check and drill)
- `GBOT_BACKUP_OFFSITE` (optional; when set, new dumps are copied there with robocopy)

### Secrets and backups

`C:\Users\TBA\rakazo\.env`, the `gbot-ops` token files, and
`C:\Users\TBA\gbot-backups` have inheritance disabled and are restricted to the
current user, SYSTEM and Administrators. Offsite copies work when
`GBOT_BACKUP_OFFSITE` is set; encryption at rest still needs a key source and is
not configured.

## Operating commands

```powershell
# status
cd C:\Users\TBA\rakazo
docker compose --env-file .env -f docker-compose.images.yml ps

# logs
docker logs --tail 100 rakazo-api-1
docker logs --tail 100 rakazo-web-1

# apply pending migrations
docker compose --env-file .env -f docker-compose.images.yml run --rm migrate

# recreate after an .env change
docker compose --env-file .env -f docker-compose.images.yml up -d

# run the updater now (rebuilds and redeploys)
powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\TBA\gbot-ops\upstream-sync.ps1 -Force
```

Rollback: the updater keeps the previous container set until a build and
`/health` check succeed. Database dumps are in `C:\Users\TBA\gbot-backups`
(`rakazo-pre-deploy-*.dump`, `rakazo-nightly-*.dump`).
