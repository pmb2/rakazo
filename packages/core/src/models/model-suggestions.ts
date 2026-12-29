/**
 * Ranking for the model picker's "Suggested" section.
 *
 * Models the space can already run are ranked by availability, recent
 * successful use, and freshness. Exhausted models are kept but demoted.
 * New models aligned with the most-used family are recommended.
 */
export type ModelSuggestionReason = "recent" | "available" | "new-aligned";

export type ModelSuggestionCandidate = {
  provider: string;
  modelId: string;
  label: string;
  providerName?: string;
  recommended?: boolean;
  live?: boolean;
  isNew?: boolean;
};

export type ModelSuggestionUsage = {
  provider: string;
  modelId: string;
  runs: number;
  successes: number;
  failures: number;
  lastUsedAt: string | null;
  lastFailedAt?: string | null;
};

export type RankModelSuggestionsOptions = {
  limit?: number;
  now?: number;
  /** A use older than this no longer counts as recent. */
  windowDays?: number;
  /** Recent consecutive failures that make a model "exhausted" for this long. */
  failureWindowMinutes?: number;
  /** Ignore usage for these providers (e.g. a deployment fallback). */
  excludeProviders?: Iterable<string>;
};

export type ModelSuggestion = ModelSuggestionCandidate & {
  reason: ModelSuggestionReason;
  score: number;
  recentRuns: number;
  successRatePct: number;
  lastUsedAt: string | null;
  status?: "available" | "exhausted" | "new" | "unknown";
  isNew?: boolean;
  recommended?: boolean;
  recommendedFrom?: string | null;
  recommendedReason?: string | null;
  exhaustedReason?: string | null;
};

const DAY_MS = 86_400_000;
const DEFAULT_WINDOW_DAYS = 14;
const DEFAULT_FAILURE_WINDOW_MINUTES = 60;
const MIN_FAILURES_TO_EXHAUST = 2;

export type ModelAvailability = {
  status: "available" | "exhausted" | "new" | "unknown";
  exhaustedReason?: string;
  isNew: boolean;
  recent: boolean;
  recentRuns: number;
  successRatePct: number;
  lastUsedAt: string | null;
};

/**
 * Availability of one model from its recent run totals. Shared by the catalog
 * annotation (status/exhaustedReason/isNew) and suggestion ranking, so pickers
 * grey out the same exhausted models the Suggested list demotes.
 */
export function modelAvailability(
  use: ModelSuggestionUsage | undefined,
  options: {
    now?: number;
    windowDays?: number;
    failureWindowMinutes?: number;
    isNew?: boolean;
  } = {},
): ModelAvailability {
  const now = options.now ?? Date.now();
  const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS;
  const failureWindowMs = (options.failureWindowMinutes ?? DEFAULT_FAILURE_WINDOW_MINUTES) * 60_000;
  const lastUsed = time(use?.lastUsedAt);
  const ageDays = lastUsed === null ? Infinity : Math.max(0, (now - lastUsed) / DAY_MS);
  const recent = ageDays <= windowDays;
  const failures = use?.failures ?? 0;
  const successes = use?.successes ?? 0;
  const lastFailed = time(use?.lastFailedAt);
  const exhausted =
    Boolean(use) &&
    failures >= MIN_FAILURES_TO_EXHAUST &&
    lastFailed !== null &&
    now - lastFailed <= failureWindowMs &&
    failures > successes;
  const attempts = successes + failures;
  const successRate = attempts > 0 ? successes / attempts : 0;
  const isNew = options.isNew === true;
  const status = exhausted ? "exhausted" : isNew ? "new" : recent ? "available" : "unknown";
  return {
    status,
    ...(exhausted
      ? { exhaustedReason: `Recent runs failed (${failures} failed, ${successes} completed)` }
      : {}),
    isNew,
    recent,
    recentRuns: use?.runs ?? 0,
    successRatePct: Math.round(successRate * 1000) / 10,
    lastUsedAt: recent ? (use?.lastUsedAt ?? null) : null,
  };
}

const key = (provider: string, modelId: string) =>
  `${provider.trim().toLowerCase()}\0${modelId.trim().toLowerCase()}`;

function time(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function familyKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(?:[^/]+\/)+/, "")
    .replace(/[:@].*$/, "")
    .replace(/[-_]?v?\d[\da-z._-]*$/i, "")
    .replace(/[-_](?:preview|latest|beta|mini|small|medium|large|lite|pro|flash|thinking|instruct|chat)$/i, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function rankModelSuggestions(
  candidates: readonly ModelSuggestionCandidate[],
  usage: readonly ModelSuggestionUsage[],
  options: RankModelSuggestionsOptions = {},
): ModelSuggestion[] {
  const now = options.now ?? Date.now();
  const limit = Math.max(1, options.limit ?? 10);
  const windowDays = options.windowDays ?? DEFAULT_WINDOW_DAYS;
  const excluded = new Set(
    [...(options.excludeProviders ?? [])].map((provider) => provider.trim().toLowerCase()),
  );

  const usageByKey = new Map<string, ModelSuggestionUsage>();
  for (const entry of usage) {
    const id = key(entry.provider, entry.modelId);
    const current = usageByKey.get(id);
    if (!current) {
      usageByKey.set(id, entry);
      continue;
    }
    const lastUsed = time(entry.lastUsedAt);
    const currentUsed = time(current.lastUsedAt);
    usageByKey.set(id, {
      ...entry,
      runs: current.runs + entry.runs,
      successes: current.successes + entry.successes,
      failures: current.failures + entry.failures,
      lastUsedAt:
        lastUsed && currentUsed && currentUsed > lastUsed ? current.lastUsedAt : entry.lastUsedAt,
      lastFailedAt:
        (time(entry.lastFailedAt) ?? 0) >= (time(current.lastFailedAt) ?? 0)
          ? entry.lastFailedAt
          : current.lastFailedAt,
    });
  }

  const maxRuns = Math.max(1, ...[...usageByKey.values()].map((entry) => entry.runs));
  let topRecent: { family: string; label: string; score: number } | null = null;
  for (const [id, use] of usageByKey) {
    const lastUsed = time(use.lastUsedAt);
    if (lastUsed === null) continue;
    const ageDays = Math.max(0, (now - lastUsed) / DAY_MS);
    if (ageDays > windowDays) continue;
    const successRate = (use.successes + use.failures) > 0 ? use.successes / (use.successes + use.failures) : 0;
    const score = (1 - ageDays / windowDays) * 100 + Math.log1p(use.runs) * 10 + successRate * 20;
    const family = familyKey(id.split("\0")[1] ?? "");
    if (!family) continue;
    if (!topRecent || score > topRecent.score) topRecent = { family, label: id.split("\0")[1] ?? "", score };
  }

  const seen = new Set<string>();
  const scored: ModelSuggestion[] = [];
  for (const candidate of candidates) {
    if (!candidate.provider || !candidate.modelId) continue;
    if (excluded.has(candidate.provider.trim().toLowerCase())) continue;
    const id = key(candidate.provider, candidate.modelId);
    if (seen.has(id)) continue;
    seen.add(id);

    const use = usageByKey.get(id);
    const availability = modelAvailability(use, {
      now,
      windowDays,
      failureWindowMinutes: options.failureWindowMinutes,
      isNew: candidate.isNew === true || (candidate.live === true && !use),
    });
    const recent = availability.recent;
    const exhausted = availability.status === "exhausted";
    const successRate = availability.successRatePct / 100;
    const isNew = availability.isNew;
    const family = familyKey(candidate.modelId);
    const alignedNew = isNew && !exhausted && !!topRecent && !!family && family === topRecent.family;
    const usageScore = recent
      ? 100 *
        (0.55 * (1 - Math.max(0, (now - (time(use?.lastUsedAt) ?? now)) / DAY_MS) / windowDays) +
          0.3 * (Math.log1p(use!.runs) / Math.log1p(Math.max(1, maxRuns))) +
          0.15 * successRate)
      : 0;
    const base = 50 + 0.5 * usageScore + (isNew ? 8 : 0) + (candidate.recommended ? 4 : 0);
    const score = exhausted ? -100 + base * 0.01 : (alignedNew ? Math.max(base, 72) + 20 : base);

    scored.push({
      ...candidate,
      reason: alignedNew ? "new-aligned" : recent ? "recent" : "available",
      score: Math.round(score * 10) / 10,
      recentRuns: availability.recentRuns,
      successRatePct: availability.successRatePct,
      lastUsedAt: availability.lastUsedAt,
      status: availability.status,
      isNew,
      recommended: alignedNew || candidate.recommended === true,
      recommendedFrom: alignedNew ? topRecent?.label ?? null : null,
      recommendedReason: alignedNew
        ? `New model aligned with ${topRecent?.label ?? "your recent model"}`
        : null,
      exhaustedReason: availability.exhaustedReason ?? null,
    });
  }

  scored.sort(
    (left, right) =>
      Number(left.status === "exhausted") - Number(right.status === "exhausted") ||
      Number(Boolean(right.recommended)) - Number(Boolean(left.recommended)) ||
      Number(Boolean(right.isNew)) - Number(Boolean(left.isNew)) ||
      right.score - left.score ||
      left.label.localeCompare(right.label),
  );
  return scored.slice(0, limit);
}

