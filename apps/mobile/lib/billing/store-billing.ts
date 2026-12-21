import type { BillingStatus } from "@g-bot/contracts";
import { paymentOverdue } from "@g-bot/contracts";
import { Platform } from "react-native";

// Installer metadata cannot reliably distinguish Play review installs from sideloads.
export function allowsWebCheckout(): boolean {
  return Platform.OS !== "android";
}

export function offersPlayPlan(status: BillingStatus | null): boolean {
  return (
    !allowsWebCheckout() &&
    status?.storeBilling === "google-play" &&
    status.canManage &&
    !status.storeManaged &&
    !paymentOverdue(status)
  );
}
