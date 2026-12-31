import type { ModelOAuthBegin } from "@g-bot/contracts";
import { waitForModelOAuthCompletion } from "@g-bot/core";
import { rpc } from "../api/api";

export { cancelModelOAuthAttempt, finishModelOAuthAttempt } from "@g-bot/core";

/** Polls with the caller's calls, which go to the Space that began the sign-in. */
export async function waitForModelOAuth(
  {
    loginId,
    expiresInSeconds,
    mode,
  }: Pick<ModelOAuthBegin, "loginId" | "expiresInSeconds"> & { mode?: ModelOAuthBegin["mode"] },
  signal?: AbortSignal,
  call = rpc,
) {
  return waitForModelOAuthCompletion(() => call("models/completeOAuth", { loginId }, { signal }), {
    expiresInSeconds,
    mode,
    signal,
  });
}
