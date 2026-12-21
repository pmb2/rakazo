import { modelApiKeyAdvice } from "@g-bot/i18n/model-provider";
import { FieldDescription } from "@g-bot/ui-web";

export function ModelApiKeyAdvice({ id, show = true }: { id: string; show?: boolean }) {
  return (
    <FieldDescription id={id} aria-live="polite" className="empty:sr-only">
      {show ? modelApiKeyAdvice() : null}
    </FieldDescription>
  );
}
