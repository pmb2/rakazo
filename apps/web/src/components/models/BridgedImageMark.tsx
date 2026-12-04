import { useLingui } from "@lingui/react/macro";
import { Image } from "lucide-react";

/**
 * Live vision-bridge indicator for a model that cannot natively read images.
 *
 * Shown instead of TextOnlyMark / ImageOff when a local (or configured) vision
 * model will interpret attachments on behalf of the selected chat model.
 * Purple/blue (not crossed-out) so the selector reads as "bridged and working".
 */
export function BridgedImageMark({ bridgeModel }: { bridgeModel: string }) {
  const { t } = useLingui();
  const label = t`Bridged by local model: ${bridgeModel}`;
  return (
    <span
      className="flex items-center text-violet-500 dark:text-violet-400"
      title={label}
      aria-label={label}
    >
      <Image size={14} strokeWidth={1.8} />
    </span>
  );
}
