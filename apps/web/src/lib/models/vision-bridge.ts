/**
 * G-Bot vision bridge (UI helpers).
 *
 * Runtime image interpretation for text-only chat models is bridged through a
 * small local vision model (default: Inkling). The chat model selector shows
 * BridgedImageMark (purple/blue) with a tooltip naming that model when bridging
 * would apply, instead of the crossed-out TextOnlyMark.
 *
 * Resolution order for the bridge model label:
 * 1. Explicit override (space/org setting or env, when wired)
 * 2. First available local choice whose id/label matches /inkling/i
 * 3. First available local choice with images === true
 * 4. null → caller keeps TextOnlyMark
 */
import type { ChatModelChoice } from "@rakazo/core";

const DEFAULT_BRIDGE_HINT = "inkling";

export function resolveVisionBridgeModel(
  choices: readonly ChatModelChoice[],
  explicit?: string | null,
): string | null {
  const override = explicit?.trim();
  if (override) return override;

  const locals = choices.filter((c) => {
    const key = `${c.key} ${c.label ?? ""}`.toLowerCase();
    return key.includes("local") || key.includes("ollama") || key.includes("inkling") || key.startsWith("openai/");
  });

  const byName =
    locals.find((c) => /inkling/i.test(`${c.key} ${c.label ?? ""}`) && c.images !== false) ??
    choices.find((c) => /inkling/i.test(`${c.key} ${c.label ?? ""}`) && c.images !== false);
  if (byName) return byName.label || byName.key;

  const visionLocal =
    locals.find((c) => c.images === true) ?? choices.find((c) => c.images === true && /local|ollama/i.test(c.key));
  if (visionLocal) return visionLocal.label || visionLocal.key;

  // Keep a stable operator-facing default label even before catalog sync finds it.
  if (choices.some((c) => c.images === false)) return DEFAULT_BRIDGE_HINT;
  return null;
}

export function isVisionBridgedChoice(
  choice: ChatModelChoice | undefined,
  bridgeModel: string | null,
): boolean {
  return Boolean(bridgeModel) && choice?.images === false;
}
