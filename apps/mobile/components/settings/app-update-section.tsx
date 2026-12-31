import { useTimeout } from "@g-bot/chat-ui/hooks";
import { isNewerVersion } from "@g-bot/core/app-update";
import { useLingui } from "@lingui/react/macro";
import * as SecureStore from "expo-secure-store";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { Linking } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { applyRequiredUpdate } from "../../lib/api/client-update";
import { mobileTokens } from "../../lib/appearance/appearance";
import { getAppVersionInfo } from "../../lib/platform/app-version";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSwitch } from "../native/native-switch";
import { SettingsGroup, SettingsRow } from "./settings-group";

const RELEASES_URL = "https://api.github.com/repos/elie222/rakazo/releases/latest";
const RELEASE_PAGE = "https://github.com/elie222/rakazo/releases/latest";
const AUTO_UPDATE_KEY = "gbot.auto-update";
const SEEN_MS = 5_000;

type Phase = "checking" | "current" | "available" | "updating" | "updated" | "error";

let shared: { phase: Phase; current: string; latest: string | null } = {
  phase: "checking",
  current: "",
  latest: null,
};
let autoUpdate = false;
const listeners = new Set<() => void>();

function publish(next: typeof shared): void {
  shared = next;
  for (const listener of listeners) listener();
}

function rememberAutoUpdate(on: boolean): void {
  autoUpdate = on;
  void SecureStore.setItemAsync(AUTO_UPDATE_KEY, on ? "1" : "0").catch(() => undefined);
}

/** Apply the newest release when the toggle is on, then show the ring as finished. */
function applyIfAutomatic(latest: string | null, current: string): void {
  const available = Boolean(latest && isNewerVersion(latest, current));
  if (available && autoUpdate) {
    publish({ current, latest, phase: "updating" });
    void applyRequiredUpdate()
      .then(() => publish({ current, latest, phase: "updated" }))
      .catch(() => publish({ current, latest, phase: "error" }));
    return;
  }
  publish({ current, latest, phase: available ? "available" : "current" });
}

/** One check per launch, shared by the settings section and the account ring. */
export function useMobileUpdate(): typeof shared {
  const [state, setState] = useState(shared);
  useEffect(() => {
    const sync = () => setState(shared);
    listeners.add(sync);
    if (shared.phase === "checking") {
      const current = getAppVersionInfo().nativeLabel?.replace(/\s*\(.*\)$/, "") ?? "";
      void SecureStore.getItemAsync(AUTO_UPDATE_KEY)
        .then((stored) => {
          autoUpdate = stored === "1";
        })
        .catch(() => undefined)
        .then(() => fetch(RELEASES_URL, { headers: { Accept: "application/vnd.github+json" } }))
        .then(async (response) => {
          if (!response.ok) throw new Error("release lookup failed");
          const release = (await response.json()) as { tag_name?: string };
          return release.tag_name?.replace(/^v/, "") ?? null;
        })
        .then((latest) => applyIfAutomatic(latest, current))
        .catch(() => publish({ ...shared, current, phase: "error" }));
    }
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return state;
}

/** Current version against the newest GitHub release, with a switch to update on launch. */
export function AppUpdateSection() {
  const { t } = useLingui();
  const { current, latest, phase } = useMobileUpdate();
  const [auto, setAuto] = useState(autoUpdate);
  useEffect(() => {
    void SecureStore.getItemAsync(AUTO_UPDATE_KEY)
      .then((stored) => setAuto(stored === "1"))
      .catch(() => undefined);
  }, []);

  const status =
    phase === "checking"
      ? t`Checking…`
      : phase === "available"
        ? t`Update available`
        : phase === "updating"
          ? t`Updating…`
          : phase === "error"
            ? t`Could not check`
            : t`Up to date`;

  return (
    <SettingsGroup label={t`Updates`}>
      <SettingsRow title={t`Current version`} value={current || t`Unknown`} />
      <SettingsRow
        title={t`Latest release`}
        value={latest ?? (phase === "checking" ? t`Checking…` : t`Unknown`)}
      />
      <SettingsRow title={t`Status`} value={status} />
      <SettingsRow
        title={t`Auto-update`}
        detail={t`Check on startup and update when a newer release is out.`}
        trailing={
          <NativeSwitch
            value={auto}
            onValueChange={(on) => {
              setAuto(on);
              rememberAutoUpdate(on);
            }}
            accessibilityLabel={t`Auto-update`}
          />
        }
      />
      {phase === "available" ? (
        <SettingsRow
          title={t`Update now`}
          trailing={
            <NativeActionButton
              label={t`Update`}
              size="compact"
              onPress={() => {
                publish({ ...shared, phase: "updating" });
                void applyRequiredUpdate()
                  .then(() => publish({ ...shared, phase: "updated" }))
                  .catch(() => {
                    publish({ ...shared, phase: "available" });
                    void Linking.openURL(RELEASE_PAGE);
                  });
              }}
            />
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

function ringColor(phase: Exclude<Phase, "error">): string {
  const tokens = mobileTokens();
  if (phase === "checking") return tokens.unread;
  if (phase === "available") return tokens.destructive;
  if (phase === "updating") return tokens.warning;
  return tokens.success;
}

/**
 * A ring around the account avatar for one update check.
 * Blue blinks while checking, green stays when current, red flashes when behind, and orange
 * flashes while updating. Done blinks green once, stays solid green, then the ring goes away.
 */
export function UpdateRing({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const { phase } = useMobileUpdate();
  const [settled, setSettled] = useState(false);
  const [hidden, setHidden] = useState(false);
  const showing = phase === "updated" || phase === "current";
  const pulse =
    phase === "checking" ||
    phase === "available" ||
    phase === "updating" ||
    (phase === "updated" && !settled);
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = pulse
      ? withRepeat(
          withSequence(withTiming(0.35, { duration: 450 }), withTiming(1, { duration: 450 })),
          -1,
        )
      : 1;
  }, [opacity, pulse]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  useTimeout(() => setSettled(true), showing ? 700 : null, phase);
  useTimeout(() => setHidden(true), settled ? SEEN_MS : null, settled);
  if (hidden || phase === "error") return children;
  const label =
    phase === "checking"
      ? t`Checking for updates`
      : phase === "available"
        ? t`Update available`
        : phase === "updating"
          ? t`Updating`
          : t`Up to date`;
  return (
    <Animated.View
      accessibilityLabel={label}
      accessibilityRole="text"
      style={[
        animated,
        {
          borderColor: ringColor(settled && phase === "updated" ? "current" : phase),
          borderRadius: 999,
          borderWidth: 2,
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}
