import { MAX_MODEL_CONNECTION_LABEL } from "@g-bot/contracts";
import { sliceWellFormed } from "@g-bot/core";

export function renameLabel(value: string | undefined) {
  return value ? sliceWellFormed(value.trim(), MAX_MODEL_CONNECTION_LABEL) : undefined;
}
