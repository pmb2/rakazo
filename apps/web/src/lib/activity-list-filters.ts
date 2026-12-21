import type { RunActivityRow } from "@g-bot/contracts";
import type { ActivityListFilters } from "@g-bot/core/activity-filters";
import {
  filterActivityRuns as filterRuns,
  runMatchesActivityFilters as matchesFilters,
} from "@g-bot/core/activity-filters";
import { activityPreview } from "@g-bot/i18n/activity";

export type { ActivityListFilters, ActivityStatusFilter } from "@g-bot/core/activity-filters";
export {
  activityFiltersActive,
  clearActivityFilterField,
  emptyActivityFilters,
} from "@g-bot/core/activity-filters";

export function runMatchesActivityFilters(run: RunActivityRow, filters: ActivityListFilters) {
  return matchesFilters(run, filters, activityPreview);
}

export function filterActivityRuns(runs: RunActivityRow[], filters: ActivityListFilters) {
  return filterRuns(runs, filters, activityPreview);
}
