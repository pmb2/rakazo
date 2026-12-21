export const REMOTE_IMAGES_STORAGE_KEY = "gbot.loadRemoteImages";
export type RemoteImagesPreference = "on" | "off";

export function normalizeRemoteImagesPreference(
  raw: string | null | undefined,
): RemoteImagesPreference {
  return raw == null || raw.trim().toLowerCase() === "on" ? "on" : "off";
}
