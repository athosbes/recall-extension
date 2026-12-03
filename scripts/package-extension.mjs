// Copies the Vite output into a folder that Chrome will accept as an unpacked
// extension, then verifies it. Chrome rejects any path segment starting with
// "_" apart from the two it reserves for itself, so that is checked rather
// than assumed.
import { cp, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "dist", "public");
const release = path.join(root, "dist", "recall-chromium-extension");

// Chrome reserves names beginning with "_" for itself, with two exceptions it
// defines: `_locales`, which is where it insists the message catalogues live,
// and `_metadata`, which it writes into an installed extension itself. So the
// check cannot be "no underscore anywhere" — it has to allow those two at the
// package root, and only there.
const ALLOWED_RESERVED = new Set(["_locales", "_metadata"]);

async function findReservedNames(directory) {
  const reserved = [];
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    const atRoot = current === directory;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      const allowed = atRoot && ALLOWED_RESERVED.has(entry.name);
      if (entry.name.startsWith("_") && !allowed) reserved.push(path.relative(directory, target));
      // Nothing inside `_locales` may start with "_" either, so it is walked
      // like any other folder.
      if (entry.isDirectory()) pending.push(target);
    }
  }
  return reserved;
}

await rm(release, { recursive: true, force: true });
await cp(source, release, { recursive: true });
await rm(path.join(release, ".gitkeep"), { force: true });

const reserved = await findReservedNames(release);
if (reserved.length) {
  throw new Error(`Chrome-reserved names found in the package: ${reserved.join(", ")}`);
}

await writeFile(
  path.join(release, "LOAD_IN_CHROME.txt"),
  [
    "Load this exact folder in chrome://extensions (Developer mode > Load unpacked):",
    "",
    "  dist/recall-chromium-extension",
    "",
    "Not the parent dist folder, and not a .zip file. manifest.json must sit at",
    "the root of the folder you select.",
    "",
  ].join("\n"),
  "utf8",
);

console.log(`Packaged extension ready in ${path.relative(root, release)}`);
