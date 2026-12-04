// Copies the Vite output into folders a browser will accept as an unpacked
// extension, then verifies them. Chrome rejects any path segment starting with
// "_" apart from the two it reserves for itself, so that is checked rather
// than assumed.
//
// Two folders, from one build. The bundle is the same bytes in both; what
// differs is the manifest, because Firefox has no extension service workers and
// Chrome does not know what `browser_specific_settings` is. See
// scripts/firefox-manifest.mjs for the whole of the difference.
import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toFirefoxManifest } from "./firefox-manifest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "dist", "public");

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

const CHROME_NOTE = [
  "Load this exact folder in chrome://extensions (Developer mode > Load unpacked):",
  "",
  "  dist/recall-chromium-extension",
  "",
  "Not the parent dist folder, and not a .zip file. manifest.json must sit at",
  "the root of the folder you select.",
  "",
].join("\n");

const FIREFOX_NOTE = [
  "Load this folder's manifest.json in about:debugging (This Firefox >",
  "Load Temporary Add-on):",
  "",
  "  dist/recall-firefox-extension/manifest.json",
  "",
  "Firefox asks for the manifest file itself, not the folder — which is the one",
  "way this differs from Chrome. A temporary add-on is gone at the next restart;",
  "an unsigned one cannot be installed permanently in a release build, so a",
  "longer-lived local install needs Firefox Developer Edition or Nightly with",
  "xpinstall.signatures.required set to false.",
  "",
].join("\n");

/** One unpacked folder: the build, plus the manifest the browser in question needs. */
async function packageFor({ directory, manifest, note, noteName }) {
  const release = path.join(root, "dist", directory);
  await rm(release, { recursive: true, force: true });
  await cp(source, release, { recursive: true });
  await rm(path.join(release, ".gitkeep"), { force: true });

  if (manifest) {
    await writeFile(path.join(release, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  const reserved = await findReservedNames(release);
  if (reserved.length) {
    throw new Error(`Browser-reserved names found in ${directory}: ${reserved.join(", ")}`);
  }

  await writeFile(path.join(release, noteName), note, "utf8");
  console.log(`Packaged extension ready in ${path.relative(root, release)}`);
}

const built = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8"));

await packageFor({
  directory: "recall-chromium-extension",
  // Unchanged: the file in client/public is the Chrome manifest, and the other
  // one is derived from it rather than the other way round.
  manifest: undefined,
  note: CHROME_NOTE,
  noteName: "LOAD_IN_CHROME.txt",
});

await packageFor({
  directory: "recall-firefox-extension",
  manifest: toFirefoxManifest(built),
  note: FIREFOX_NOTE,
  noteName: "LOAD_IN_FIREFOX.txt",
});
