// Fails when a rebranded checkout still contains upstream brand identifiers.
// Usage: node scripts/custom/check-brand.mjs <repoRoot>
// Exits 0 when clean, 1 when hits are found (prints file:line for each).
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? process.cwd());
const skip = new Set([".git", "node_modules", ".turbo", "dist", "build", ".next", ".venv"]);
const textExt = new Set([
  ".ts", ".tsx", ".astro", ".svg", ".webmanifest", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".mdx", ".css",
  ".html", ".yml", ".yaml", ".toml", ".txt", ".sql", ".prisma", ".sh", ".ps1",
  ".py", ".swift", ".kt", ".gradle", ".xml", ".plist", ".example", ".env",
  ".gitattributes", ".gitignore", "",
]);
// Upstream identifiers the rebrand must have removed.
const forbidden = [/RAKAZO_/, /@rakazo\//];

function isText(name) {
  return textExt.has(path.extname(name).toLowerCase()) || name.startsWith(".env");
}

const hits = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full);
      continue;
    }
    if (!isText(entry.name)) continue;
    let text;
    try {
      text = await readFile(full, "utf8");
    } catch {
      continue;
    }
    if (!forbidden.some((re) => re.test(text))) continue;
    const rel = path.relative(root, full);
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (forbidden.some((re) => re.test(lines[i]))) hits.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
    }
  }
}

if (!root || !(await readdir(root)).includes("apps")) {
  console.error(`check-brand: refusing to scan ${root}: not a checkout`);
  process.exit(2);
}
await walk(root);
if (hits.length > 0) {
  console.error(`check-brand: ${hits.length} upstream identifiers remain after rebrand`);
  for (const hit of hits.slice(0, 50)) console.error(hit);
  process.exit(1);
}
console.log("check-brand: clean");
