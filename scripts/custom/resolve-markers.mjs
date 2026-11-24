// Drops git conflict markers left after taking upstream's side.
// Keeps the text between ======= and >>>>>>> and discards our old side.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? process.cwd());
const skip = new Set([".git", "node_modules", ".turbo", "dist", "build", ".next", ".venv"]);
let files = 0;
let hunks = 0;

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full);
      continue;
    }
    let text;
    try {
      text = await readFile(full, "utf8");
    } catch {
      continue;
    }
    if (!text.includes("<<<<<<<")) continue;
    const lines = text.split("\n");
    const out = [];
    let mode = "keep";
    let changed = false;
    for (const line of lines) {
      if (line.startsWith("<<<<<<<")) {
        mode = "ours";
        changed = true;
        hunks += 1;
        continue;
      }
      if (mode === "ours" && line.startsWith("=======")) {
        mode = "theirs";
        continue;
      }
      if (mode !== "keep" && line.startsWith(">>>>>>>")) {
        mode = "keep";
        continue;
      }
      if (mode !== "ours") out.push(line);
    }
    if (changed && mode === "keep") {
      await writeFile(full, out.join("\n"));
      files += 1;
    }
  }
}

await walk(root);
console.log(`resolved ${hunks} hunks in ${files} files`);
