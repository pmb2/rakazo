// Re-applies the G-Bot rebrand onto a checkout of upstream Rakazo.
// Usage: node scripts/custom/rebrand-gbot.mjs [repoRoot]
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? process.cwd());
const skip = new Set([".git", "node_modules", ".turbo", "dist", "build", ".next", ".venv"]);
const textExt = new Set([
  ".ts",
  ".tsx",
  ".astro",
  ".svg",
  ".webmanifest",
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
  s = s.replaceAll("rakazo_private", "__RKZ_PRIVATE__");
  s = s.replaceAll("rakazo_app", "__RKZ_APP__");
  s = s.replaceAll("@rakazo/", "@g-bot/");
  s = s.replaceAll("RAKAZO", "GBOT");
  s = s.replaceAll("Rakazo.icon", "G-Bot.icon");
  s = s.replaceAll("Rakazo", "GBot");
  s = s.replace(/rakazo\.com(?![a-z0-9-])/gi, "gbot.backus.agency");
  s = s.replaceAll("rakazo", "gbot");
  // Cryptographic derivation strings must keep their original value or existing
  // encrypted data (space keys, content) can no longer be read.
  s = s.replaceAll("gbot/content-master-key/v1", "rakazo/content-master-key/v1");
  s = s.replaceAll("gbot/space-key/v1", "rakazo/space-key/v1");
  s = s.replaceAll("gbot/content/v1", "rakazo/content/v1");
  s = s.replaceAll('Buffer.from("gbot")', 'Buffer.from("rakazo")');  s = s.replaceAll("__RKZ_PRIVATE__", "rakazo_private");
  s = s.replaceAll("__RKZ_APP__", "rakazo_app");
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
    let next = entry.name.replaceAll("Rakazo.icon", "G-Bot.icon");
    if (next === entry.name) next = entry.name.replaceAll("Rakazo", "GBot");
    next = next.replaceAll("rakazo", "gbot");
    if (next !== entry.name) await rename(full, path.join(dir, next));
  }
}

if (!root || !(await readdir(root)).includes("apps")) {
  throw new Error(`refusing to rebrand ${root}: not a Rakazo checkout`);
}
await walk(root);
await renamePaths(root);
console.log(`rebranded ${root}`);
