/** Which release is ahead, from dotted version numbers. Unreadable versions are never ahead. */
export function isNewerVersion(latest: string, current: string): boolean {
  const parse = (value: string) => (/^\d+(\.\d+)*$/.test(value) ? value.split(".").map(Number) : null);
  const a = parse(latest);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff > 0;
  }
  return false;
}

export type UpdatePhase = "checking" | "current" | "available" | "updating" | "updated" | "error";

export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion: string | null;
}

/** What the settings section says, from the two versions it shows. */
export function updateStatus(
  currentVersion: string,
  latestVersion: string | null,
  phase: UpdatePhase,
): UpdateStatus {
  const available = latestVersion !== null && isNewerVersion(latestVersion, currentVersion);
  return {
    phase: phase === "checking" || phase === "updating" || phase === "error" ? phase : available ? "available" : "current",
    currentVersion,
    latestVersion,
  };
}
