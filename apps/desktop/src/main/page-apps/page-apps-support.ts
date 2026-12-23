import { app } from "electron";

/** The preload offers `pageApps` only to app windows started with this argument. */
export const PAGE_APPS_ARGUMENT = "--gbot-page-apps";

/** Installed page apps start from GBot's own installed files, so only a packaged GBot makes them. */
export function pageAppsSupported() {
  return app.isPackaged;
}
