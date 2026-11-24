import type { BillingProvider } from "@g-bot/adapter-kit";
import { StripeBillingProvider, stripeBillingConfigFromEnv } from "@g-bot/adapters";
import type { AppEnv } from "../../env.js";

export function adminBillingProvider(env: AppEnv): BillingProvider | undefined {
  const config = stripeBillingConfigFromEnv(env);
  return config ? new StripeBillingProvider(config) : undefined;
}
