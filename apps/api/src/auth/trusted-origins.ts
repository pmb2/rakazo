import { buildTrustedOrigins } from "@g-bot/auth";
import type { AppEnv } from "../env.js";

type OriginEnv = Pick<AppEnv, "webOrigin" | "apiUrl" | "authUrl"> & {
  extraAuthOrigins?: string[];
  nodeEnv?: string;
};

const APP_SCHEME_ORIGINS = ["gbot://", "rakazo://"];

/** True for either native app scheme's origin: gbot:// or rakazo://. */
export function isAppSchemeOrigin(origin: string): boolean {
  return APP_SCHEME_ORIGINS.some((scheme) => origin.startsWith(scheme));
}

/**
 * Native clients always send the app scheme, including in Expo Go, so no
 * exp:// origin is trusted: it would accept any Expo host as a redirect target.
 * Both app schemes are trusted: newer builds send gbot:// and the Rakazo builds
 * send rakazo://. The loopback entries are the Expo web dev server, trusted only
 * outside production.
 */
export function mobileAuthOrigins(nodeEnv: string | undefined) {
  if (nodeEnv === "production") return ["gbot://", "rakazo://"];
  return [
    "gbot://",
    "rakazo://",
    "http://localhost:8081",
    "http://127.0.0.1:8081",
    "http://localhost:19006",
    "http://127.0.0.1:19006",
  ];
}

export function isTrustedOrigin(origin: string, env: OriginEnv) {
  if (!origin) return true;
  if (isAppSchemeOrigin(origin)) return true;
  return new Set(trustedRequestOrigins(env)).has(origin);
}

export function trustedRequestOrigins(env: OriginEnv) {
  return buildTrustedOrigins({
    origins: [env.webOrigin, env.apiUrl, env.authUrl, ...mobileAuthOrigins(env.nodeEnv)],
    // Exactly as configured, like Better Auth's extraOrigins: no loopback twins.
    extraOrigins: env.extraAuthOrigins,
    requestOrigins: true,
  });
}
