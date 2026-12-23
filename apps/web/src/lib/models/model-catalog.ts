import type { ModelCatalogEntry, ModelCredential } from "@g-bot/contracts";
import type { ConnectedModelChoice } from "@g-bot/core";
import { connectedModelChoices } from "@g-bot/core";
import { localizeModelEntry } from "@g-bot/i18n/model-provider";

export { modelOptionKey, parseModelOptionKey } from "@g-bot/core";

/** The models the connected credentials can run, as one list for a picker. */
export function connectedModelOptions(
  credentials: ModelCredential[],
  catalog: ModelCatalogEntry[],
): ConnectedModelChoice[] {
  return connectedModelChoices(credentials, catalog.map(localizeModelEntry), {
    connectedOnly: true,
  });
}
