import type { ComputerBrowser } from "@g-bot/contracts";

export const linuxComputerBrowsers = [
  { id: "camouwolf", name: "Camouwolf", experimental: true },
] as const satisfies readonly { id: ComputerBrowser; name: string; experimental?: boolean }[];
