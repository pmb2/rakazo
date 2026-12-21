# TBA Customizations — OmniRoute & G-Bot

Last updated: 2026-12-21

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
