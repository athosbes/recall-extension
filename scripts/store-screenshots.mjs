// The store screenshots, taken from the real extension in a real browser.
//
// Both stores want 1280×800. Nothing here is drawn or mocked up: this loads the
// package that `pnpm package:extension` produced into a browser profile,
// restores a library through the same import path a user would, and photographs
// the result. A screenshot of a mock-up is a promise the product has to keep
// later; a screenshot of the product is a fact about this commit.
//
// Which is also why the files are not checked in. They go to dist/, and are
// regenerated — so they are only ever as old as the last run, and a listing
// updated from them cannot show a UI that no longer exists.
//
// Usage: pnpm screenshots   (after pnpm build && pnpm package:extension)
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = path.join(root, "dist", "recall-chromium-extension");
const OUTPUT = path.join(root, "dist", "store-screenshots");

/** What both stores accept, and what the listing copy is written against. */
const CANVAS = { width: 1280, height: 800 };

try {
  await access(path.join(PACKAGE, "manifest.json"));
} catch {
  console.error(`No packaged extension at ${path.relative(root, PACKAGE)}.`);
  console.error('Run "pnpm build && pnpm package:extension" first.');
  process.exit(1);
}

// --- the library in the pictures ---------------------------------------------
//
// Six records, because an empty library photographs as an empty library and a
// hundred photographs as a wall. They are real pages about real problems, with
// the one field no page writes — "when would you want this back?" — filled in,
// because that field is the product and a screenshot without it is a screenshot
// of a bookmark manager.

const SAVED = "2026-11-28T09:14:00.000Z";

function record({ id, name, type, url, description, cues, concepts, tags, notes, collection, views }) {
  return {
    id,
    name,
    type,
    url,
    normalizedUrl: url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""),
    description,
    whenToRemember: cues,
    concepts,
    tags,
    collectionIds: collection ? [collection] : [],
    notes,
    reviewed: true,
    source: { title: name, url, domain: new URL(url).hostname, savedAt: SAVED },
    feedback: { useful: 0, veryUseful: 0, notUseful: 0 },
    createdAt: SAVED,
    updatedAt: SAVED,
    viewCount: views ?? 0,
  };
}

const SEED = {
  format: "recall.backup",
  version: 2,
  exportedAt: SAVED,
  collections: [
    { id: "col_reading", name: "To read properly", order: 0, createdAt: SAVED },
    { id: "col_work", name: "Work", order: 1, createdAt: SAVED },
  ],
  resources: [
    record({
      id: "res_shadow",
      name: "Using shadow DOM",
      type: "documentation",
      url: "https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_shadow_DOM",
      description:
        "Attaching a shadow root, the open and closed modes, and why a selector from the document cannot see inside one.",
      cues: ["a selector that cannot reach inside a web component"],
      concepts: ["shadow DOM", "web components", "encapsulation"],
      tags: ["browser", "dom"],
      notes: "The bit about closed mode is the answer — getting at it needs a reference kept at creation.",
      collection: "col_work",
      views: 4,
    }),
    record({
      id: "res_count",
      name: "Counting rows in PostgreSQL",
      type: "page",
      url: "https://www.postgresql.org/docs/current/sql-select.html",
      description:
        "An exact count is a sequential scan. The planner's estimate is free, and close enough for a dashboard.",
      cues: ["the dashboard count query timing out again"],
      concepts: ["sequential scan", "query planner", "estimates"],
      tags: ["database", "performance"],
      notes: "reltuples is the one to reach for; the exact count is for invoices, not dashboards.",
      collection: "col_work",
      views: 2,
    }),
    record({
      id: "res_idb",
      name: "IndexedDB: no projection, ever",
      type: "note",
      url: "https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API",
      description:
        "getAll() returns whole records. There is no way to ask for three fields of a row, so a heavy field has to live in a store of its own.",
      cues: ["the reason screenshots live in a store of their own"],
      concepts: ["IndexedDB", "object stores", "structured clone"],
      tags: ["browser", "storage"],
      notes: "Measured it: 2000 records with a screenshot each is 39 MB cloned on every read.",
      views: 7,
    }),
    record({
      id: "res_regex",
      name: "Regex lookbehind, finally portable",
      type: "page",
      url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Regular_expressions/Lookbehind_assertion",
      description: "Negative lookbehind, and which engines took until when to support it.",
      cues: ["splitting a string without eating the delimiter"],
      concepts: ["lookbehind", "regular expressions"],
      tags: ["javascript"],
      notes: "",
      collection: "col_reading",
    }),
    record({
      id: "res_csp",
      name: "Content Security Policy for extensions",
      type: "documentation",
      url: "https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy",
      description:
        "What an extension page's default policy allows, and which directives a manifest may tighten.",
      cues: ["proving the extension cannot make a network request"],
      concepts: ["CSP", "connect-src", "manifest v3"],
      tags: ["browser", "security"],
      notes: "connect-src 'none' is the one that turns the promise into something the platform enforces.",
      collection: "col_work",
      views: 3,
    }),
    record({
      id: "res_pipelining",
      name: "Redis pipelining",
      type: "documentation",
      url: "https://redis.io/docs/latest/develop/use/pipelining/",
      description:
        "Batching commands so the round trip to the server is paid once rather than once per command.",
      cues: ["the import that takes four minutes over a slow link"],
      concepts: ["pipelining", "round trip", "latency"],
      tags: ["database", "performance"],
      notes: "Worth it only when the link is slow; on localhost it barely helps.",
      collection: "col_reading",
    }),
  ],
  relationships: [],
  viewHistory: [],
};

// --- the run -----------------------------------------------------------------

const profile = await mkdtemp(path.join(tmpdir(), "recall-shots-"));
const seedDirectory = await mkdtemp(path.join(tmpdir(), "recall-seed-"));
const seedFile = path.join(seedDirectory, "recall-backup.json");
await writeFile(seedFile, JSON.stringify(SEED), "utf8");

await rm(OUTPUT, { recursive: true, force: true });
await mkdir(OUTPUT, { recursive: true });

const context = await chromium.launchPersistentContext(profile, {
  // The same two switches the e2e fixture uses, for the same two reasons:
  // extensions do not load in the old headless mode, and the UI language has to
  // be pinned or the screenshots come out in whatever language this machine is
  // in. See e2e/extension.ts.
  channel: process.env.RECALL_SCREENSHOTS_CHANNEL ?? "chromium",
  headless: !process.env.RECALL_SCREENSHOTS_HEADED,
  viewport: CANVAS,
  args: [`--disable-extensions-except=${PACKAGE}`, `--load-extension=${PACKAGE}`, "--lang=en-US"],
});

async function shoot(page, name) {
  const buffer = await page.screenshot();
  const file = path.join(OUTPUT, name);
  await writeFile(file, buffer);
  console.log(`${path.relative(root, file)} — ${(buffer.length / 1024).toFixed(0)} KB`);
}

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const extensionId = new URL(worker.url()).host;

  const dashboard = await context.newPage();
  await dashboard.setViewportSize(CANVAS);
  await dashboard.goto(`chrome-extension://${extensionId}/index.html`);

  // In through the same door a user has: the file picker is the only part of
  // this a script cannot click, so the hidden input is given the file directly.
  const nav = (label) => dashboard.locator("aside").getByRole("button", { name: label, exact: true });
  await nav("Backup & data").click();
  await dashboard.locator('input[type="file"]').setInputFiles(seedFile);
  const toast = dashboard.getByText(/Restored —/);
  await toast.waitFor({ timeout: 30_000 });
  // And then wait for it to go. A confirmation that the seed landed is useful
  // to the script and is the one thing in these pictures that is about the
  // script rather than about the product.
  await toast.waitFor({ state: "hidden", timeout: 30_000 });

  await nav("Library").click();
  await dashboard.getByRole("heading", { name: "6 pages kept" }).waitFor();
  await shoot(dashboard, "1-library.png");

  await nav("Search").click();
  await dashboard.getByPlaceholder(/that tool for scraping a site/).fill("round trip paid once");
  await dashboard.getByRole("heading", { name: "Redis pipelining" }).waitFor();
  await shoot(dashboard, "2-search.png");

  // The editor, not the capture popup, and not for want of trying: an extension
  // page opened in a tab *is* the active tab, so a popup photographed here fills
  // its form in from itself — name "Recall Capture", the extension's own id as a
  // tag. The same wall the end-to-end suite documents (see e2e/capture.spec.ts).
  // This shows the same fields over a record that has something in them, which
  // is both the truer picture and the better one.
  await nav("Library").click();
  await dashboard.getByRole("button", { name: "Edit" }).first().click();
  await dashboard.getByRole("heading", { name: "Edit resource" }).waitFor();
  // The dialog fades in, and a screenshot taken the instant it exists catches it
  // half transparent. Waiting on the animation rather than on an element because
  // there is no element whose arrival means "the fade finished".
  await dashboard.waitForTimeout(800);
  await shoot(dashboard, "3-edit.png");
  await dashboard.keyboard.press("Escape");

  await nav("Backup & data").click();
  await dashboard.getByText(/Store the text of the page/).waitFor();
  await shoot(dashboard, "4-settings.png");
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
  await rm(seedDirectory, { recursive: true, force: true });
}

console.log(`\n${path.relative(root, OUTPUT)} — ready to upload (1280×800).`);
