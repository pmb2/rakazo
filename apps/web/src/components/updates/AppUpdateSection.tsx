import { Button, Label, Switch } from "@g-bot/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { AppUpdateView } from "../../lib/updates/app-update";
import {
  autoUpdateEnabled,
  setAutoUpdateEnabled,
  startUpdate,
  useAppUpdate,
} from "../../lib/updates/app-update";
import { SettingsGroup, SettingsRow } from "../settings/SettingsRows";

/** The current version, the newest release, and whether this app is behind it. */
export function AppUpdateSection() {
  const { t } = useLingui();
  const view = useAppUpdate();
  const [auto, setAuto] = useState(autoUpdateEnabled);

  return (
    <SettingsGroup title={<Trans>Updates</Trans>} data-testid="app-updates">
      <SettingsRow
        label={<Trans>Current version</Trans>}
        control={<span>{view.currentVersion || t`Unknown`}</span>}
      />
      <SettingsRow
        label={<Trans>Latest release</Trans>}
        control={
          <span>
            {view.latestVersion ?? (view.phase === "checking" ? t`Checking…` : t`Unknown`)}
          </span>
        }
      />
      <SettingsRow label={<Trans>Status</Trans>} control={<span>{statusLabel(view.phase)}</span>} />
      <SettingsRow
        label={<Trans>Auto-update</Trans>}
        control={
          <Switch
            checked={auto}
            aria-label={t`Auto-update`}
            onCheckedChange={(on) => {
              setAuto(on);
              setAutoUpdateEnabled(on);
            }}
          />
        }
      >
        <Label className="text-muted-foreground">
          <Trans>Check on startup and update when a newer release is out.</Trans>
        </Label>
      </SettingsRow>
      {view.phase === "available" || view.phase === "updating" ? (
        <SettingsRow
          label={<Trans>Update now</Trans>}
          control={
            <Button size="sm" disabled={view.phase === "updating"} onClick={startUpdate}>
              {view.phase === "updating" ? (
                <Trans>Updating…</Trans>
              ) : (
                <Trans>Update and restart</Trans>
              )}
            </Button>
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

function statusLabel(phase: AppUpdateView["phase"]) {
  if (phase === "checking") return <Trans>Checking…</Trans>;
  if (phase === "available") return <Trans>Update available</Trans>;
  if (phase === "updating") return <Trans>Updating…</Trans>;
  if (phase === "error") return <Trans>Could not check</Trans>;
  return <Trans>Up to date</Trans>;
}
