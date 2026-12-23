import type { ModelCatalogEntry, ModelSuggestion } from "@g-bot/contracts";
import type { ModelSuggestionUsage } from "@g-bot/core";
import { modelAvailability, rankModelSuggestions } from "@g-bot/core";
import type { PrismaClient } from "@g-bot/db";

/** How far back "recently used" reaches for the picker's suggestions. */
export const SUGGESTION_WINDOW_DAYS = 14;

const DAY_MS = 86_400_000;

function newer(left: string | null | undefined, right: Date | null | undefined): string | null {
  const leftTime = left ? Date.parse(left) : NaN;
  const rightTime = right ? right.getTime() : NaN;
  if (!Number.isFinite(rightTime)) return left ?? null;
  if (!Number.isFinite(leftTime) || rightTime >= leftTime) return right!.toISOString();
  return left ?? null;
}

async function loadSuggestionUsage(
  prisma: PrismaClient,
  userId: string,
  now: number,
): Promise<ModelSuggestionUsage[]> {
  const since = new Date(now - SUGGESTION_WINDOW_DAYS * DAY_MS);
  const rows = await prisma.run.groupBy({
    by: ["modelProvider", "modelId", "status"],
    where: {
      userId,
      createdAt: { gte: since },
      modelProvider: { not: null },
      modelId: { not: null },
    },
    _count: { _all: true },
    _max: { createdAt: true },
  });

  const usage = new Map<string, ModelSuggestionUsage>();
  for (const row of rows) {
    const provider = row.modelProvider;
    const modelId = row.modelId;
    if (!provider || !modelId) continue;
    const key = `${provider}\0${modelId}`;
    const current = usage.get(key) ?? {
      provider,
      modelId,
      runs: 0,
      successes: 0,
      failures: 0,
      lastUsedAt: null,
      lastFailedAt: null,
    };
    const count = row._count._all;
    current.runs += count;
    if (row.status === "completed") current.successes += count;
    if (row.status === "failed") current.failures += count;
    current.lastUsedAt = newer(current.lastUsedAt, row._max.createdAt);
    if (row.status === "failed")
      current.lastFailedAt = newer(current.lastFailedAt, row._max.createdAt);
    usage.set(key, current);
  }
  return [...usage.values()];
}

function usageKey(provider: string, modelId: string): string {
  return `${provider}\0${modelId}`;
}

/**
 * Annotate every catalog row with its availability from the member's recent runs,
 * so model pickers can grey out exhausted rows and sort them behind working models
 * even when the Suggested list is not loaded. Reads the same run history as
 * buildModelSuggestions, so both surfaces agree.
 */
export async function withModelAvailability(
  prisma: PrismaClient,
  userId: string,
  catalog: readonly ModelCatalogEntry[],
  now = Date.now(),
): Promise<ModelCatalogEntry[]> {
  let usage: ModelSuggestionUsage[];
  try {
    usage = await loadSuggestionUsage(prisma, userId, now);
  } catch {
    // Availability is advisory; a failed history read must not hide the catalog.
    return [...catalog];
  }
  const byKey = new Map(usage.map((entry) => [usageKey(entry.provider, entry.modelId), entry]));
  return catalog.map((entry) => {
    const use = byKey.get(usageKey(entry.provider, entry.id));
    const availability = modelAvailability(use, {
      now,
      windowDays: SUGGESTION_WINDOW_DAYS,
      isNew: entry.live === true && !use,
    });
    return {
      ...entry,
      status: availability.status,
      ...(availability.exhaustedReason ? { exhaustedReason: availability.exhaustedReason } : {}),
      ...(availability.isNew ? { isNew: true } : {}),
      ...(availability.lastUsedAt ? { lastUsedAt: availability.lastUsedAt } : {}),
    };
  });
}

/**
 * Top models for a space's picker: every model it can already run, ranked by
 * recent runs. Reads the run history instead of storing a second health table,
 * so exhaustion follows real outcomes and needs no migration.
 */
export async function buildModelSuggestions(
  prisma: PrismaClient,
  userId: string,
  catalog: readonly ModelCatalogEntry[],
  now = Date.now(),
): Promise<ModelSuggestion[]> {
  const usage = await loadSuggestionUsage(prisma, userId, now);
  const used = new Set(usage.map((entry) => usageKey(entry.provider, entry.modelId)));

  const candidates = catalog
    .filter((entry) => !entry.placeholder)
    .map((entry) => ({
      provider: entry.provider,
      modelId: entry.id,
      label: entry.label,
      providerName: entry.providerName,
      recommended: entry.recommended,
      live: entry.live === true,
      // Live entries not seen in recent usage are treated as newly discovered.
      isNew: entry.live === true && !used.has(usageKey(entry.provider, entry.id)),
    }));

  return rankModelSuggestions(candidates, usage, {
    now,
    windowDays: SUGGESTION_WINDOW_DAYS,
    limit: 12,
  });
}
