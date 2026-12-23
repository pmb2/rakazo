import type { UpdatePhase } from "@g-bot/core/app-update";
import { isNewerVersion } from "@g-bot/core/app-update";
import { pollUntil } from "@g-bot/core/retry";
import { useSyncExternalStore } from "react";
import { CLIENT_BUILD } from "../platform/client-build";
import { desktopBridge } from "../platform/desktop";

export const RELEASES_URL = "https://api.github.com/repos/elie222/rakazo/releases/latest";
const AUTO_UPDATE_KEY = "gbot.auto-update";

/** This app's version: the installed desktop build, else the version baked into the web build. */
export function currentAppVersion(): string {
  return import.meta.env.GBOT_VERSION || CLIENT_BUILD || "";
}

export function autoUpdateEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_UPDATE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setAutoUpdateEnabled(on: boolean): void {
  try {
    localStorage.setItem(AUTO_UPDATE_KEY, on ? "1" : "0");
  } catch {
    // A browser that blocks storage still shows the choice for this session.
  }
}

interface Release {
  tag_name?: string;
}

/** The newest published release, or null when GitHub cannot be reached. */
export async function latestReleaseVersion(): Promise<string | null> {
  const response = await fetch(RELEASES_URL, {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!response.ok) return null;
  const release = (await response.json()) as Release;
  return release.tag_name?.replace(/^v/, "") ?? null;
}

export interface AppUpdateView {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion: string | null;
  /** True when this app can download and restart into the release itself. */
  canApply: boolean;
}

const READY_WAIT_MS = 120_000;

/** Downloads the release and restarts into it on desktop; reloads the page on the web. */
export async function applyUpdate(): Promise<void> {
  const update = desktopBridge()?.update;
  if (update) {
    // The desktop updater starts its own download as soon as it finds a release.
    const started = await update.state();
    if (started.phase !== "ready" && started.phase !== "downloading") await update.download();
    await pollUntil(
      async () => {
        const state = await update.state();
        if (state.phase === "ready") return state;
        if (state.phase === "downloading" || state.phase === "available") return null;
        throw new Error(state.message ?? "update failed");
      },
      { intervalMs: 1_000, timeoutMs: READY_WAIT_MS, waitingFor: "the downloaded update" },
    );
    await update.install();
    return;
  }
  const response = await fetch(new URL("/build-id", location.origin), { cache: "no-store" });
  const build = response.ok ? (await response.text()).trim() : "";
  if (!/^\d{14}$/.test(build) || !CLIENT_BUILD || build <= CLIENT_BUILD) throw new Error("No newer web build deployed");
  location.reload();
}

let view: AppUpdateView = viewFor(currentAppVersion(), null, "checking");
const listeners = new Set<() => void>();

function publish(next: AppUpdateView): void {
  view = next;
  for (const listener of listeners) listener();
}

/** Checks once per launch. Both the settings section and the avatar ring read this. */
export function checkForUpdate(): void {
  if (view.phase !== "checking") return;
  latestReleaseVersion()
    .then(async (latest) => {
      const next = viewFor(currentAppVersion(), latest, "current");
      if (next.phase === "available" && autoUpdateEnabled()) {
        publish({ ...next, phase: "updating" });
        await applyUpdate();
        publish({ ...next, phase: "updated" });
        return;
      }
      // Current stays green. Behind stays red until the person updates.
      publish(next);
    })
    .catch(() => publish({ ...view, phase: "error" }));
}

export function useAppUpdate(): AppUpdateView {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      checkForUpdate();
      return () => listeners.delete(listener);
    },
    () => view,
  );
}

/** Starts the update from the settings button and reports its progress to the ring. */
export function startUpdate(): void {
  publish({ ...view, phase: "updating" });
  void applyUpdate()
    .then(() => publish({ ...view, phase: "updated" }))
    .catch(() => publish({ ...view, phase: "error" }));
}

export function viewFor(
  currentVersion: string,
  latestVersion: string | null,
  phase: UpdatePhase,
): AppUpdateView {
  const available = latestVersion !== null && isNewerVersion(latestVersion, currentVersion);
  return {
    phase:
      phase === "checking" || phase === "updating" || phase === "updated" || phase === "error"
        ? phase
        : available
          ? "available"
          : "current",
    currentVersion,
    latestVersion,
    canApply: available && phase !== "updating",
  };
}
