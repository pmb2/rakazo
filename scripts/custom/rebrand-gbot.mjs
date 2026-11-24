// Re-applies the G-Bot rebrand onto a checkout of upstream GBot.
// Usage: node scripts/custom/rebrand-gbot.mjs [repoRoot]
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? process.cwd());
const skip = new Set([".git", "node_modules", ".turbo", "dist", "build", ".next", ".venv"]);
const textExt = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".mdx",
  ".css",
  ".html",
  ".yml",
  ".yaml",
  ".toml",
  ".txt",
  ".sql",
  ".prisma",
  ".sh",
  ".ps1",
  ".py",
  ".swift",
  ".kt",
  ".gradle",
  ".xml",
  ".plist",
  ".example",
  ".env",
  ".gitattributes",
  ".gitignore",
  "",
]);

function isTextFile(name) {
  return textExt.has(path.extname(name).toLowerCase()) || name.startsWith(".env");
}

function rewrite(text) {
  let s = text;
  // The database schema and runtime role keep their names.
  s = s.replaceAll("rakazo_private", "rakazo_private");
  s = s.replaceAll("rakazo_app", "rakazo_app");
  s = s.replaceAll("@g-bot/", "@g-bot/");
  s = s.replaceAll("GBOT", "GBOT");
  s = s.replaceAll("G-Bot.icon", "G-Bot.icon");
  s = s.replaceAll("GBot", "GBot");
  s = s.replace(/gbot\.com(?![a-z0-9-])/gi, "gbot.backus.agency");
  s = s.replaceAll("gbot", "gbot");
  // Cryptographic derivation strings must keep their original value or existing
  // encrypted data (space keys, content) can no longer be read.
  s = s.replaceAll("rakazo/content-master-key/v1", "rakazo/content-master-key/v1");
  s = s.replaceAll("rakazo/space-key/v1", "rakazo/space-key/v1");
  s = s.replaceAll("rakazo/content/v1", "rakazo/content/v1");
  s = s.replaceAll('Buffer.from("rakazo")', 'Buffer.from("rakazo")');  s = s.replaceAll("rakazo_private", "rakazo_private");
  s = s.replaceAll("rakazo_app", "rakazo_app");
  return s;
}

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (entry.isFile() && isTextFile(entry.name)) {
      const before = await readFile(full, "utf8");
      const after = rewrite(before);
      if (after !== before) await writeFile(full, after, "utf8");
    }
  }
}

async function renamePaths(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await renamePaths(full);
    let next = entry.name.replaceAll("G-Bot.icon", "G-Bot.icon");
    if (next === entry.name) next = entry.name.replaceAll("GBot", "GBot");
    next = next.replaceAll("gbot", "gbot");
    if (next !== entry.name) await rename(full, path.join(dir, next));
  }
}

if (!root || !(await readdir(root)).includes("apps")) {
  throw new Error(`refusing to rebrand ${root}: not a GBot checkout`);
}
await walk(root);
await renamePaths(root);
console.log(`rebranded ${root}`);
