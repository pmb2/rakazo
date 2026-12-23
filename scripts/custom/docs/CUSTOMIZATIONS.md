# TBA Customizations — OmniRoute & G-Bot

Last updated: 2026-12-23

This file is the standing inventory of local customizations that must survive
upstream upgrades. Daily rebase/deploy work should re-apply every item here
unless it conflicts with upstream, in which case the conflict is reported and
nothing unverified is shipped.

## OmniRoute (`C:\Users\TBA\OmniRoute` / worktree `gbot-ops\omni-integration-YYYYMMDD`)

### Suggested models API + usage helper
- **Why:** `/api/models/suggested` ranks live models by recent operator usage.
- **What:** `src/app/api/models/suggested/route.ts` plus
  `getModelUsageRows()` / `ModelUsageRow` in `src/lib/db/usageAnalytics.ts`.
- **Upgrade rule:** If upstream renames analytics helpers, keep a per-model
  aggregate that returns `{ provider, model, requests, successfulRequests, lastUsed }`.

### Conflict resolutions carried from local v3.8.54 → upstream v3.8.55
- Preserve local ModelSelectModal / SSE chat handler / chatHelpers behavior when
  non-conflicting; document any dropped hunks in the daily changelog.

### Build environment note (Windows)
- SWC native binding cache must not inherit AppContainer/Users write ACEs under
  the profile tree. Use a private cache such as `C:\OmniRouteBuildCache\swc`
  via `SWC_NATIVE_BINDING_CACHE`, and ensure
  `node_modules\@swc\core\swc.win32-x64-msvc.node` exists (copy from
  `@swc/core-win32-x64-msvc` when needed). Production updater uses `npm run build`,
  not full-repo `tsc`.

## G-Bot / Rakazo customizations (`ops/custom-rebase-*` worktrees)

### Share conversation context (local-default)
- Bot field `shareConversationContext` (nullable bool; null = auto share only
  with local model endpoints).
- DB migration `20261119120000_bot_share_conversation_context`.
- Runtime gate in `run-assembly-context.ts` using `isLocalModelEndpoint`.
- Bot settings SwitchRow + API/repository wiring.

### Model suggestions
- Core/API helpers under `packages/core|apps/api/.../model-suggestions.ts`.
- Contracts: `ModelSuggestionSchema` / `ModelSuggestionsSchema` and
  `models.suggested` RPC.
- Chat model picker “Suggested” section.

### Auth session longevity
- better-auth `session.expiresIn` 30d / `updateAge` 1d so self-hosted sessions
  survive multi-day sync/deploy cycles.

### Vault values write-only
- `vault.reveal` returns `FORBIDDEN` (`Vault values cannot be revealed.`).
- `revealBotSecret` import removed from `apps/api/src/routes/bots.ts`; reveal
  handler no longer reads or logs secret values. `requireIdentityConfirmation`
  remains for webhook secret reveal.
- **Why:** credentials are bot-use secrets; UI/API must not expose plaintext back.

### Pending / requested
- **Vision bridge:** when the selected chat model lacks image capability, use a
  small local vision model (Inkling) to interpret attachments; show a purple/blue
  image icon (not crossed-out) with tooltip naming the live bridge model.
- Daily customization rebase + live deploy + changelog report in Dev chat.
- OpenCode/local-model backup path that does **not** depend on OmniRoute during
  self-upgrades; shut sessions down when finished.

## Daily operating rules
1. Verify canonical upstream + production targets before integrating.
2. Rebase/reapply this inventory; never silently substitute models.
3. Test/build through established production paths; verify live revision/health.
4. Commit & push customization/docs often; roll back rather than ship failed updates.
5. Keep Hermes Agent/gateway stopped; preserve archives only.

## OmniRoute Vision / Modality Bridge (upstream feature — keep configured)

OmniRoute already includes a vision-to-text bridge under:
- `src/lib/guardrails/visionBridge*.ts` / `visionBridgeRouter.ts`
- Settings UI: `src/app/(dashboard)/dashboard/settings/components/modalityBridge/*`
- Settings keys: `visionBridgeEnabled`, `visionBridgeModel`, `visionBridgePrompt`,
  `visionBridgeTimeout`, `visionBridgeMaxImages`, plus newer modality-bridge schema.

**Operator intent for TBA:** when the selected chat/target model cannot accept
images, bridge via a small local vision model (Inkling). The model selector must
show a live purple/blue image icon (not a crossed-out/disabled image mark) with a
tooltip like “Bridged by local model: <name>”.

Upgrade rule: preserve bridge settings across OmniRoute upgrades; if upstream
renames keys, migrate values rather than dropping them. Mirror the same UX in
G-Bot’s chat model picker.

## Self-upgrade resilience
- Prefer OpenCode + local model as an OmniRoute-independent backup while
  restarting G-Bot/OmniRoute. Explain thoroughly to that local model; close the
  OpenCode session when finished.
- Do not point the backup agent at the OmniRoute process being upgraded.
- Daily job: rebase customizations, deploy through production paths, verify live
  revisions/health, publish changelog in Dev chat, commit/push docs & patches.

### Native app origin schemes: gbot:// and rakazo:// (2026-12-22)
- The installed Rakazo Android app sends `Origin: rakazo://` (newer GBot builds send `gbot://`). Sign-in from the app failed with `Invalid origin: rakazo://` / `INVALID_ORIGIN` because only `gbot://` was trusted.
- `packages/auth/src/index.ts`: `APP_SCHEME_ORIGINS = ["gbot://", "rakazo://"]`; both are spread into Better Auth `trustedOrigins`; `buildTrustedOrigins` filters both out of listed origins before the app-scheme entries are added. `EXACT_SCHEME_ORIGIN` (`gbot-exact://`) stays separate.
- `apps/api/src/auth/trusted-origins.ts`: `isAppSchemeOrigin` accepts either scheme; production `mobileAuthOrigins` returns `["gbot://", "rakazo://"]` (dev also includes both plus Expo/loopback origins); `isTrustedOrigin` accepts both.
- `apps/api/src/http/rpc-route.ts`: native bearer RPC requests accept `Origin` `gbot://` or `rakazo://` through `isAppSchemeOrigin`.
- `apps/api/src/app.ts`: CORS returns `env.webOrigin` for app-scheme origins because `Access-Control-Allow-Origin` must be an HTTP(S) origin; `isTrustedOrigin` remains the trust gate.
- Tests: `apps/api/src/auth/auth-origins.test.ts`, `apps/api/src/http/rpc-route.test.ts`, `packages/auth/src/index.test.ts`.
- Upgrade rule: keep **both** `gbot://` and `rakazo://` trusted in Better Auth, RPC native-device detection, and CORS. Mobile MCP OAuth callback stays `rakazo://mcp-oauth` as documented above.

### Hailey account separation and model providers (2026-12-22)
- Hailey Belanger (`haileybelanger21@gmail.com`, user `Lh164jmFHfMnB4TG2aR0ICtCikNdDly0`) is a completely separate account with her own personal workspace (`Personal`, org/space `fa9f593b01df89c993687dd4693ae455`, slug `user-Lh164jmFHfMn`), her own bot/computer/thread data, and **no** membership in the owner's org/space (`df8d6e089d7151d6d1a7307342d1c272`, `Paulie`). Do not re-add her to the owner's organization; the owner keeps the 30 existing bots and she keeps her own `Chief` bot.
- Provider/model access is per-account, not via organization sharing. Copied the owner's 7 model connections and encrypted model secrets into Hailey's own account with fresh secret record IDs: owner secrets are decrypted with `EncryptedSecretStore.load(ciphertext, recordId)`, re-sealed with `put(plaintext, context, { recordId })`, stored as `secrets` rows with `userId=Hailey`, `spaceId=null`, `organizationId=null`, `kind="model"`, and `modelDisplay` regenerated from the new ciphertext. Copied 5 `user_model_preferences` and 13 `user_model_role_choices` with credential IDs remapped and NULL credential IDs preserved.
- Hailey's `main` role position 0 is local Qwen4 (`llama-cpp/qwen4-35b-a3b-obliterated`) using her mapped OmniRoute Gateway credential; the rest of the `main`, `approval`, and `computer` role choices follow the owner's order and expose all owner provider models.
- Reusable idempotent copy script: `C:\Users\TBA\gbot-ops\hailey-models-20261222\copy-hailey-models.ts` (run inside `rakazo-api-1` from `/app/apps/api` with `node --import tsx`; matches existing Hailey connections by provider+label and reuses them on rerun).
- Upgrade/ops rule: never log plaintext keys or re-expose vault secrets; if owner providers change, re-run the copy script or otherwise re-encrypt secrets for Hailey's user instead of adding her to the owner's organization.

## 2026-12-04 integration notes
- OmniRoute worktree: `C:\Users\TBA\gbot-ops\omni-integration-20261204`
  branch `dev/integrate-20261204` (pushed to `pmb2`).
- Restored `getModelUsageRows` for `/api/models/suggested` after merge.
- Full-repo `tsc` is not the production gate (thousands of test errors); use
  `npm run build` with `SWC_NATIVE_BINDING_CACHE=C:\OmniRouteBuildCache\swc`.
- Host RAM frequently exhausted by local model servers (`ninfer-serve`,
  `llama-server`, WSL). Pause heavy builds when FreeGiB < ~10.
- Hermes gateway tasks still require elevation to disable
  (`Hermes_Gateway_chief-of-staff`, `Hermes_Gateway_revenue-lead`,
  `Hermes_Model_Sync`); archives exported under
  `C:\Users\TBA\gbot-ops\hermes-retirement-20261204`.

## G-Bot BridgedImageMark (chat model selector)
- Files:
  - `apps/web/src/components/models/BridgedImageMark.tsx`
  - `apps/web/src/lib/models/vision-bridge.ts`
  - `apps/web/src/pages/shell/chat/chat-model-picker.tsx`
- Behavior: when `choice.images === false` and a local bridge model can be
  resolved (Inkling preferred), show a violet Image icon with tooltip
  `Bridged by local model: <name>` instead of crossed-out TextOnlyMark.
- Runtime image interpretation still needs a server-side bridge (OmniRoute
  vision bridge / future G-Bot attachment preprocessor). UI mark indicates the
  intended live bridge.

## OmniRoute build: Tailscale absolute path
- `src/lib/tailscaleTunnel.ts` must join `C:\Program Files\Tailscale\*.exe` at
  runtime. A string literal absolute path can make Turbopack panic during
  `next build` while resolving module paths.

### MCP OAuth mobile return scheme (2026-12-19)
- Mobile-started MCP sign-ins return to `rakazo://mcp-oauth` (the stock Rakazo app only registers that scheme); desktop keeps `gbot://mcp-oauth`. Patch files: `packages/contracts/src/integrations/mcp-oauth-return.ts` (+ its test), `apps/mobile/app.json` (`scheme: ["gbot", "rakazo"]`), and two mobile test literals.
- Why: rebranding rewrote the mobile callback to `gbot://`, so the stock app never received the code and the callback page never called `mcp.oauth.complete` (zero completions in 72h logs, Dec 19).
- Upgrade rule: if upstream changes `MOBILE_MCP_OAUTH_CALLBACK_URL` or `appReturns`, keep mobile on `rakazo://mcp-oauth` and desktop on `gbot://mcp-oauth`.

### 2026-12-23 upstream-sync regression: `shareConversationContext` validation and deferred custom patch (fixed)
- **Incident:** the 04:24 local scheduled sync deployed `gbot-app:770627879fc8` (degraded: 4 custom files deferred). Afterward every `spaces/list` RPC returned 500 `Output validation failed: current.bots.0.shareConversationContext: expected boolean, received undefined` for both the owner and Hailey. Owner clients had failed since 09:24 UTC; adding Hailey as an additional signed-in account on Android at 12:45 UTC simply exercised the same broken endpoint. This was not an account-link/org-sharing issue.
- **Root cause:** `packages/contracts/src/bots/bot.ts` requires `shareConversationContext: z.boolean().nullable()`, but the failed `packages/db/src/bots/bot-repository.ts` patch hunk left the field out of `mapBot()` and `listSpaceBotsForSpaces()` (and `createBot` input). The same sync also deferred `apps/api/src/app.ts` (losing app-scheme CORS), `chat-model-picker.tsx`, and `message-view.tsx`. Upstream `770627879f` moved CORS into `createApiCors()` in `apps/api/src/auth/trusted-origins.ts`, so the old app.ts hunk is obsolete.
- **Fix:** rebased all customizations onto upstream `770627879f`: baseline commit `02def30499` (rebrand) + custom commit `e9e64522af6bd3a8d5b22d3953b6634463536272` on branch `sync/gbot-20261223` (worktree `C:\Users\TBA\gbot-ops\rakazo-custom-20261223`). Restored `shareConversationContext` in `mapBot()`, `listSpaceBotsForSpaces()` select/return, and `createBot` input/output in `bot-repository.ts`; added `if (isAppSchemeOrigin(origin)) return env.webOrigin;` inside `createApiCors()` in `trusted-origins.ts`; re-applied picker suggestions/BridgedImageMark and A2UI message rendering; removed the fabricated "inkling" bridge fallback when no vision-capable model exists; aligned model-suggestion tests with intended exhausted-demoted/recommended behavior.
- **Patch:** `scripts/custom/patches/gbot-custom.patch` regenerated from `02def30499..e9e64522af` = **74 files, 2645 insertions, 170 deletions**; verified 74/74 files apply cleanly on a fresh `770627879f` checkout after `rebrand-gbot.mjs`. `app.ts` is no longer in the custom patch.
- **Deploy guard:** `scripts/custom/upstream-sync.ps1` (and live `C:\Users\TBA\gbot-ops\upstream-sync.ps1`) now calls `Hold` when `$skipped.Count -gt 0` after patch application, before DB backup/build/deploy: "custom patch: N files deferred (...); refusing to deploy a mixed build". Dry-run still reports deferred files. Future upstream syncs must rebase the custom commit and regenerate the patch instead of shipping partial customizations.
- **Live deploy (2026-12-23):** built `gbot-app:fix-20261223` from `e9e64522af`; verified pre-deploy dump `rakazo-pre-deploy-20261223-092117.dump`; migrate exit 0 (no pending migrations; 493 migrations found); updated `.env` `GBOT_IMAGE_TAG=fix-20261223`; recreated `rakazo-api-1`, `rakazo-web-1`, `rakazo-worker-1`; supervisor unchanged `rakazo-supervisor:770627879fc8`; updated `last-good.json` and sync status (`applied: 74`, `deferred: []`).
- **Verification:** 10 test files / 136 tests passed inside `gbot-test:20261223c` (`auth-origins`, `rpc-route`, `auth/index`, `chat-model-picker`, `bot-repository`, `space-roster`, model suggestions API/core, admin commands, MCP OAuth return); local and public `/health` 200; live authenticated `POST /rpc/spaces/list` http=200 for Hailey session `xnZSSkxlVkR34rG0muqDrCybWlLV3EGc` (`Personal`, 1 bot `Chief`, `shareConversationContext: null`) and Owner session (`Paulie`, 30 bots); no `spaces/list` or 5xx errors in API logs after deploy; `Origin: rakazo://` and `Origin: gbot://` sign-in probes return 401 credential validation with `Access-Control-Allow-Origin: https://gbot.backus.agency`; no `auth.invalid_origin` events; owner/Hailey org and space isolation unchanged. Hailey keeps her own providers/Qwen4 default and the owner can view her bots via the app's additional-account session without organization sharing.
