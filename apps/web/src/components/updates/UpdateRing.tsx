import { useTimeout } from "@g-bot/chat-ui/hooks";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useState } from "react";
import type { AppUpdateView } from "../../lib/updates/app-update";
import { useAppUpdate } from "../../lib/updates/app-update";

const RING: Record<Exclude<AppUpdateView["phase"], "error">, string> = {
  checking: "ring-unread animate-pulse",
  available: "ring-destructive animate-pulse",
  updating: "ring-warning animate-pulse",
  updated: "ring-success",
  current: "ring-success",
};

const SEEN_MS = 5_000;

/**
 * A ring around the account avatar for one update check.
 * Blue blinks while checking, green stays when current, red flashes when behind, and orange
 * flashes while updating. Done blinks green once, stays solid green, then the ring goes away.
 */
export function UpdateRing({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const view = useAppUpdate();
  const [settled, setSettled] = useState(false);
  const [hidden, setHidden] = useState(false);
  const showing = view.phase === "updated" || view.phase === "current";

  useTimeout(() => setSettled(true), showing ? 700 : null, view.phase);
  useTimeout(() => setHidden(true), settled ? SEEN_MS : null, settled);

  if (hidden || view.phase === "error") return children;
  const label =
    view.phase === "checking"
      ? t`Checking for updates`
      : view.phase === "available"
        ? t`Update available`
        : view.phase === "updating"
          ? t`Updating`
          : t`Up to date`;
  const ring = settled && view.phase === "updated" ? RING.current : RING[view.phase];
  return (
    <span className={`inline-grid rounded-full ring-2 ${ring}`} role="status" aria-label={label}>
      {children}
    </span>
  );
}
