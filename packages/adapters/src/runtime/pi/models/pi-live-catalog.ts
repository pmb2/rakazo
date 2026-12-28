import { createHash } from "node:crypto";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { SecretStore } from "@g-bot/adapter-kit";
import type { ModelApiProtocol, ModelSettings, ThinkingLevel } from "@g-bot/contracts";
import { canonicalPiProviderId, MediaModelRoleSchema } from "@g-bot/contracts";
import type { PrismaClient } from "@g-bot/db";
import { readModelCredential } from "../../../models/model-credential-read.js";
import { parseModelSecret } from "../../../models/model-secret.js";
import { piBuiltinModels } from "./pi-builtin-models.js";
import type { ModelCredentialAuthKind } from "./pi-catalog-availability.js";
import { LiveCatalogCache, liveModelCatalogEnabled } from "./pi-live-cache.js";
import { isChatModelId, liveModelSibling, withModelCapabilities } from "./pi-live-model.js";
import type { PiCatalogEntry } from "./pi-models.js";
import {
  catalogModelLabel,
  catalogProviderProbeBaseUrl,
  isRecommendedCatalogModel,
  listPiCatalog,
  probeCatalogProviderModels,
} from "./pi-models.js";
import {
  OPENAI_COMPATIBLE_PROVIDER_ID,
  probeOpenAiCompatibleModels,
} from "./pi-openai-compatible-provider.js";

/** Credential governing each provider/model slot, shared with the run selection path. */
export type CatalogSpaceAuth = {
  byProvider: Partial<Record<string, ModelCredentialAuthKind>>;
  byModel: Partial<
    Record<string, Partial<Record<string, ModelCredentialAuthKind | "disconnected">>>
  >;
  secretIdByProvider?: Partial<Record<string, string>>;
  secretIdByModel?: Partial<Record<string, Partial<Record<string, string>>>>;
};

/** Shared overlay primitive: keep registry order and append additions within their provider. */
export function overlayLiveCatalog(
  base: readonly PiCatalogEntry[],
  candidates: readonly PiCatalogEntry[],
  resolve: (entry: PiCatalogEntry) => PiCatalogEntry | undefined,
  additions: readonly PiCatalogEntry[] = [],
): PiCatalogEntry[] {
  const present = new Set(base);
  const out: PiCatalogEntry[] = [];
  const lastIndex = new Map(candidates.map((entry, index) => [entry.provider, index]));
  candidates.forEach((entry, index) => {
    const resolved = resolve(entry);
    if (resolved) out.push(resolved);
    else if (present.has(entry)) out.push(entry);
    if (lastIndex.get(entry.provider) === index) {
      out.push(
        ...additions
          .filter((addition) => addition.provider === entry.provider)
          .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true })),
      );
    }
  });
  return out;
}

export function trustedProviderModels(provider: string, ids: readonly string[]): boolean {
  const live = new Set(ids.filter((id) => typeof id === "string" && id.trim().length > 0));
  if (live.size === 0) return false;
  // OpenAI-compatible endpoints are user-configured; trust the ids they expose.
  if (provider === OPENAI_COMPATIBLE_PROVIDER_ID) return true;
  const bundled = listPiCatalog().filter((entry) => entry.provider === provider);
  return bundled.filter((entry) => live.has(entry.id)).length >= Math.ceil(bundled.length / 4);
}

const siblingModels = piBuiltinModels();

export function liveCatalogEntry(
  provider: string,
  id: string,
  settings: ModelSettings = {},
): PiCatalogEntry | undefined {
  provider = canonicalPiProviderId(provider);
  const entry = listPiCatalog().find((entry) => entry.provider === provider);
  if (!entry) return undefined;
  const sibling = liveModelSibling(siblingModels, provider, id);
  if (sibling) {
    const model = withModelCapabilities(sibling, {
      acceptsImages: settings.images,
      reasoning: settings.reasoning,
    });
    return {
      ...entry,
      id,
      recommended: isRecommendedCatalogModel(provider, id),
      label: catalogModelLabel(id),
      live: true,
      placeholder: false,
      reasoning: model.reasoning,
      // Only a model set to think gets levels, borrowed from its closest listed sibling.
      thinkingLevels: settings.reasoning
        ? (getSupportedThinkingLevels(model) as ThinkingLevel[])
        : ["off"],
      images: model.input.includes("image"),
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    };
  }

  // OpenAI-compatible/custom endpoints expose arbitrary model ids with no bundled sibling.
  if (provider !== OPENAI_COMPATIBLE_PROVIDER_ID) return undefined;
  return {
    ...entry,
    id,
    recommended: false,
    label: catalogModelLabel(id),
    live: true,
    placeholder: false,
    reasoning: settings.reasoning,
    thinkingLevels: settings.reasoning ? (["off", "low", "medium", "high"] as ThinkingLevel[]) : ["off"],
    ...(settings.images !== undefined ? { images: settings.images } : {}),
    ...(settings.contextWindow ? { contextWindow: settings.contextWindow } : {}),
    ...(settings.maxTokens ? { maxTokens: settings.maxTokens } : {}),
  };
}

/** Credential slots, including per-model overrides, use the same selection as execution. */
export function applyProviderLiveCatalog(
  base: readonly PiCatalogEntry[],
  auth: CatalogSpaceAuth,
  live: ReadonlyMap<string, readonly string[]>,
  selected: ReadonlySet<string> = new Set(),
): PiCatalogEntry[] {
  const trusted = new Map<string, Set<string> | undefined>();
  const effective = (provider: string, id: string) => {
    const override = auth.byModel[provider]?.[id];
    const kind = override ?? auth.byProvider[provider];
    const secret =
      override === undefined
        ? auth.secretIdByProvider?.[provider]
        : auth.secretIdByModel?.[provider]?.[id];
    const ids =
      (kind === "api_key" || kind === "openai_compatible") && secret ? live.get(secret) : undefined;
    if (!ids || !secret) return undefined;
    const key = `${provider}:${secret}`;
    if (!trusted.has(key))
      trusted.set(key, trustedProviderModels(provider, ids) ? new Set(ids) : undefined);
    return trusted.get(key);
  };
  const additions: PiCatalogEntry[] = [];
  for (const provider of new Set(base.map((entry) => entry.provider))) {
    const probeable = Boolean(catalogProviderProbeBaseUrl(provider)) || provider === OPENAI_COMPATIBLE_PROVIDER_ID;
    if (!probeable) continue;
    const ids = new Set([
      ...(live.get(auth.secretIdByProvider?.[provider] ?? "") ?? []),
      ...Object.values(auth.secretIdByModel?.[provider] ?? {}).flatMap(
        (secret) => live.get(secret ?? "") ?? [],
      ),
    ]);
    for (const choice of selected) {
      if (choice.startsWith(`${provider}:`)) ids.add(choice.slice(provider.length + 1));
    }
    for (const id of ids) {
      if (
        (!effective(provider, id)?.has(id) && !selected.has(`${provider}:${id}`)) ||
        base.some((entry) => entry.provider === provider && entry.id === id) ||
        !isChatModelId(id)
      )
        continue;
      if (!effective(provider, id)) continue;
      const entry = liveCatalogEntry(provider, id);
      if (entry) additions.push(entry);
    }
  }
  // Explicitly filter retired entries before the overlay; absence otherwise means fallback.
  const retained = base.filter((entry) => {
    if (!entry.catalogProbe) return true;
    const ids = effective(entry.provider, entry.id);
    return !ids || ids.has(entry.id) || selected.has(`${entry.provider}:${entry.id}`);
  });
  return overlayLiveCatalog(retained, retained, (entry) => entry, additions);
}

export type ProviderCatalogCredential = {
  provider: string;
  secretId: string;
  version: string;
  apiKey: () => Promise<string | undefined>;
  /** OpenAI-compatible endpoints probe a user-configured base URL instead of a fixed provider URL. */
  openAiCompatible?: () => Promise<
    | {
        baseUrl: string;
        apiKey?: string;
        headers?: Record<string, string>;
        apiProtocol?: ModelApiProtocol;
        enabledModelIds?: string[];
      }
    | undefined
  >;
};

/** API-key policy over the same cache lifecycle as Codex. No raw key enters cache identity. */
export class ProviderCatalogCache {
  private readonly cache: LiveCatalogCache<string>;
  private readonly probe: typeof probeCatalogProviderModels;
  private readonly enabledOverride: boolean | undefined;
  get enabled(): boolean {
    return this.enabledOverride ?? liveModelCatalogEnabled();
  }
  constructor(
    options: {
      enabled?: boolean;
      probe?: typeof probeCatalogProviderModels;
      now?: () => number;
      ttlMs?: number;
      failureTtlMs?: number;
      waitMs?: number;
      deadlineMs?: number;
      maxEntries?: number;
    } = {},
  ) {
    this.enabledOverride = options.enabled;
    this.probe = options.probe ?? probeCatalogProviderModels;
    const envTtl = Number(process.env.GBOT_PROVIDER_CATALOG_TTL_MS);
    const envFailureTtl = Number(process.env.GBOT_PROVIDER_CATALOG_FAILURE_TTL_MS);
    this.cache = new LiveCatalogCache({
      now: options.now,
      ttlMs: options.ttlMs ?? (Number.isFinite(envTtl) && envTtl >= 0 ? envTtl : 5 * 60_000),
      failureTtlMs:
        options.failureTtlMs ??
        (Number.isFinite(envFailureTtl) && envFailureTtl >= 0 ? envFailureTtl : 60_000),
      waitMs: options.waitMs ?? 1_500,
      deadlineMs: options.deadlineMs ?? 5_000,
      staleMaxAgeMs: 24 * 60 * 60_000,
      maxEntries: options.maxEntries ?? 256,
    });
  }
  invalidate(provider: string): void {
    this.cache.invalidate(`${provider}:`);
  }
  read(credential: ProviderCatalogCredential, waitMs?: number): Promise<string[] | undefined> {
    const fixedBaseUrl = catalogProviderProbeBaseUrl(credential.provider);
    const isCompatible = credential.provider === OPENAI_COMPATIBLE_PROVIDER_ID;
    if (!this.enabled || (!fixedBaseUrl && !isCompatible)) return Promise.resolve(undefined);
    return this.cache.read(
      `${credential.provider}:${credential.secretId}:${credential.version}`,
      async (signal) => {
        if (isCompatible) {
          const cfg = await credential.openAiCompatible?.();
          if (!cfg?.baseUrl || signal.aborted) return { attempted: true, models: undefined };
          const ids = await probeOpenAiCompatibleModels(
            {
              baseUrl: cfg.baseUrl,
              ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}),
              ...(cfg.headers ? { headers: cfg.headers } : {}),
              ...(cfg.apiProtocol ? { apiProtocol: cfg.apiProtocol } : {}),
            },
            undefined,
            signal,
            { allowPrivate: true, catalogProbe: true },
          ).catch(() => []);
          const merged = [...new Set([...(ids ?? []), ...(cfg.enabledModelIds ?? [])].map((id) => id.trim()).filter(Boolean))];
          return {
            attempted: true,
            models: trustedProviderModels(credential.provider, merged) ? merged : undefined,
          };
        }

        const apiKey = await credential.apiKey();
        if (!apiKey || signal.aborted) return { attempted: true, models: undefined };
        const ids = await this.probe({ provider: credential.provider, apiKey }, undefined, signal);
        return {
          attempted: true,
          models: trustedProviderModels(credential.provider, ids) ? ids : undefined,
        };
      },
      waitMs,
    );
  }
}

export async function providerLiveCatalogsForSpace(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  scope: { userId: string; spaceId: string },
  auth: CatalogSpaceAuth,
  cache: ProviderCatalogCache,
): Promise<Map<string, string[]>> {
  if (!cache.enabled) return new Map();
  const slots = new Map<string, string>();
  for (const provider of Object.keys(auth.byProvider)) {
    const kind = auth.byProvider[provider];
    const probeable =
      (kind === "api_key" && Boolean(catalogProviderProbeBaseUrl(provider))) ||
      (kind === "openai_compatible" && provider === OPENAI_COMPATIBLE_PROVIDER_ID);
    if (probeable) {
      const id = auth.secretIdByProvider?.[provider];
      if (id) slots.set(id, provider);
    }
  }
  for (const [provider, models] of Object.entries(auth.byModel)) {
    const fixed = Boolean(catalogProviderProbeBaseUrl(provider));
    const compatible = provider === OPENAI_COMPATIBLE_PROVIDER_ID;
    if (!fixed && !compatible) continue;
    for (const [model, kind] of Object.entries(models ?? {})) {
      const id = auth.secretIdByModel?.[provider]?.[model];
      const probeable = (kind === "api_key" && fixed) || (kind === "openai_compatible" && compatible);
      if (probeable && id) slots.set(id, provider);
    }
  }
  // A compatible server lists its own models; every configured compatible
  // connection takes part, even one without a saved preference row yet.
  const compatibleConfigured =
    auth.byProvider[OPENAI_COMPATIBLE_PROVIDER_ID] === "openai_compatible" ||
    Object.values(auth.byModel[OPENAI_COMPATIBLE_PROVIDER_ID] ?? {}).includes("openai_compatible");
  if (compatibleConfigured) {
    const rows = await prisma.userModelCredential.findMany({
      where: { userId: scope.userId, provider: OPENAI_COMPATIBLE_PROVIDER_ID },
      select: { secretId: true },
    });
    for (const row of rows) slots.set(row.secretId, OPENAI_COMPATIBLE_PROVIDER_ID);
  }
  const out = new Map<string, string[]>();
  if (!slots.size) return out;
  const rows = await prisma.secret.findMany({
    where: { id: { in: [...slots.keys()] }, userId: scope.userId, spaceId: null },
    select: { id: true, ciphertext: true },
  });
  await Promise.all(
    rows.map(async (row) => {
      const provider = slots.get(row.id);
      if (!provider) return;
      const ids = await readSecretCatalog(cache, secrets, provider, row);
      if (ids) out.set(row.id, ids);
    }),
  );
  // A compatible provider has several connections: mark each live model as
  // governed by the connection whose own listing reported it, so every
  // connection's newest models reach the merged catalog.
  const secretIdByModel = (auth.secretIdByModel ??= {});
  for (const [secretId, ids] of out) {
    if (slots.get(secretId) !== OPENAI_COMPATIBLE_PROVIDER_ID) continue;
    const modelKinds = auth.byModel[OPENAI_COMPATIBLE_PROVIDER_ID] ?? {};
    const modelSecrets = secretIdByModel[OPENAI_COMPATIBLE_PROVIDER_ID] ?? {};
    for (const id of ids) {
      if (modelKinds[id] !== undefined) continue;
      modelKinds[id] = "openai_compatible";
      modelSecrets[id] = secretId;
    }
    auth.byModel[OPENAI_COMPATIBLE_PROVIDER_ID] = modelKinds;
    secretIdByModel[OPENAI_COMPATIBLE_PROVIDER_ID] = modelSecrets;
  }
  return out;
}

export const providerCatalogCache = new ProviderCatalogCache({
  ttlMs: 5 * 60_000,
  failureTtlMs: 60_000,
});

function openAiCompatibleModelIds(secret: { kind?: string; enabledModelIds?: string[] } | undefined): string[] {
  if (!secret || secret.kind !== "openai_compatible") return [];
  return [...new Set((secret.enabledModelIds ?? []).map((id) => id.trim()).filter(Boolean))];
}

/** Cache identity is the secret id plus a ciphertext hash; secrets are decrypted only to probe. */
function readSecretCatalog(
  cache: ProviderCatalogCache,
  secrets: Pick<SecretStore, "load">,
  provider: string,
  row: { id: string; ciphertext: string },
): Promise<string[] | undefined> {
  return cache.read({
    provider,
    secretId: row.id,
    version: createHash("sha256").update(row.ciphertext).digest("hex"),
    apiKey: async () => {
      const secret = parseModelSecret(
        await readModelCredential(secrets, row.ciphertext, row.id, "probe"),
      );
      return secret.kind === "api_key" ? secret.key : undefined;
    },
    openAiCompatible: async () => {
      const secret = parseModelSecret(
        await readModelCredential(secrets, row.ciphertext, row.id, "probe"),
      );
      if (secret.kind !== "openai_compatible") return undefined;
      return {
        baseUrl: secret.baseUrl,
        ...(secret.apiKey ? { apiKey: secret.apiKey } : {}),
        ...(secret.headers ? { headers: secret.headers } : {}),
        ...(secret.apiProtocol ? { apiProtocol: secret.apiProtocol } : {}),
        enabledModelIds: openAiCompatibleModelIds(secret),
      };
    },
  });
}

/**
 * Rows one request reads again for every model it checks: each connection's secret and the
 * account's saved choices. Make one per request; never keep it across requests.
 */
export type CatalogReads = Map<string, Promise<unknown>>;

export function readOnce<T>(
  reads: CatalogReads | undefined,
  key: string,
  read: () => Promise<T>,
): Promise<T> {
  if (!reads) return read();
  let value = reads.get(key) as Promise<T> | undefined;
  if (!value) {
    value = read();
    reads.set(key, value);
  }
  return value;
}

/** Validation reads the exact credential chosen for the user/model, through the listing cache. */
export async function providerLiveListsModel(
  prisma: PrismaClient,
  secrets: Pick<SecretStore, "load">,
  userId: string,
  secretId: string,
  provider: string,
  modelId: string,
  cache = providerCatalogCache,
  reads?: CatalogReads,
): Promise<boolean> {
  provider = canonicalPiProviderId(provider);
  if (
    !cache.enabled ||
    (!catalogProviderProbeBaseUrl(provider) && provider !== OPENAI_COMPATIBLE_PROVIDER_ID) ||
    !liveCatalogEntry(provider, modelId)
  )
    return false;
  const row = await readOnce(reads, `secret:${userId}:${secretId}`, () =>
    prisma.secret.findFirst({
      where: { id: secretId, userId, spaceId: null },
      select: { id: true, ciphertext: true },
    }),
  );
  if (!row) return false;
  const ids = await readSecretCatalog(cache, secrets, provider, row);
  if (!ids) return false;
  if (ids.includes(modelId)) return true;
  // Saved account choices do not prove which compatible connection lists a live
  // model; its own listing (plus enabled ids merged into it) is the evidence.
  if (provider === OPENAI_COMPATIBLE_PROVIDER_ID) return false;
  const selections = await readOnce(reads, `selections:${userId}`, () =>
    savedCatalogSelections(prisma, userId),
  );
  return selections.has(`${provider}:${modelId}`);
}

/** Saved selections, the account's and every Space's, survive retirement filtering. */
export async function savedCatalogSelections(
  prisma: PrismaClient,
  userId: string,
): Promise<Set<string>> {
  const [credentials, bots, routines, accountRoles, spaceRoles, settings] = await Promise.all([
    // A concurrent disconnect can remove preferences while Prisma loads the relation.
    prisma.userModelCredential.findMany({
      where: { userId },
      select: { provider: true, userPreferences: { select: { modelId: true } } },
    }),
    prisma.bot.findMany({ where: { userId }, select: { modelProvider: true, modelId: true } }),
    prisma.routine.findMany({ where: { userId }, select: { modelProvider: true, modelId: true } }),
    // Image and video choices are not chat models.
    prisma.userModelRoleChoice.findMany({
      where: { userId, role: { notIn: MediaModelRoleSchema.options } },
      select: { provider: true, modelId: true },
    }),
    // A Space's own models count only while it overrides the account's.
    prisma.spaceModelRoleChoice.findMany({
      where: {
        userId,
        role: { notIn: MediaModelRoleSchema.options },
        spaceMember: { settingOverrides: { some: { setting: "models" } } },
      },
      select: { provider: true, modelId: true },
    }),
    prisma.deploymentSettings.findFirst({
      select: { defaultModelProvider: true, defaultModelId: true },
    }),
  ]);
  return new Set([
    ...credentials.flatMap(({ provider, userPreferences }) =>
      userPreferences.flatMap(({ modelId }) =>
        modelId ? [`${canonicalPiProviderId(provider)}:${modelId}`] : [],
      ),
    ),
    ...bots.map(
      (p) => `${p.modelProvider ? canonicalPiProviderId(p.modelProvider) : ""}:${p.modelId}`,
    ),
    ...routines.map(
      (p) => `${p.modelProvider ? canonicalPiProviderId(p.modelProvider) : ""}:${p.modelId}`,
    ),
    ...[...accountRoles, ...spaceRoles].map(
      (p) => `${canonicalPiProviderId(p.provider)}:${p.modelId}`,
    ),
    ...(settings ? [`${settings.defaultModelProvider}:${settings.defaultModelId}`] : []),
  ]);
}
