// Fails the build on the manifest mistakes that only surface when a human tries
// to load the extension, most of which Chrome reports as an opaque
// "Could not load manifest" with no detail.
//
// Both packages are checked, and which rules apply is read off the manifest
// rather than passed in: a manifest carrying `browser_specific_settings` is the
// Firefox one and is held to Firefox's rules. That way the two packages cannot
// be checked against each other's expectations by getting an argument wrong,
// and a manifest that is neither — a Chrome package that picked up a Gecko key,
// say — is caught by the rules it does match.
import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API_FLOOR } from "./firefox-manifest.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULT_TARGETS = ["recall-chromium-extension", "recall-firefox-extension"].map((name) =>
  path.join(root, "dist", name),
);

const targets = process.argv[2] ? [process.argv[2]] : DEFAULT_TARGETS;

/** "128.0" and "126" compare as numbers per part, not as strings. */
function atLeast(version, floor) {
  const left = String(version).split(".").map(Number);
  const right = String(floor).split(".").map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (Number.isNaN(a)) return false;
    if (a !== b) return a > b;
  }
  return true;
}

async function validate(target) {
  const problems = [];

  async function checkFile(relative, label) {
    try {
      await access(path.join(target, relative));
    } catch {
      problems.push(`${label} points at "${relative}", which is not in the package.`);
    }
  }

  const manifest = JSON.parse(await readFile(path.join(target, "manifest.json"), "utf8"));

  if (manifest.manifest_version !== 3) problems.push("manifest_version must be 3.");
  if (!/^\d+(\.\d+){0,3}$/.test(manifest.version ?? "")) {
    problems.push(`version "${manifest.version}" is not a valid Chrome version (digits and dots only).`);
  }
  if (!manifest.name || !manifest.description) problems.push("name and description are required.");

  // SECURITY.md promises Recall makes no network requests and treats a path that
  // does as a vulnerability. That promise is only as good as its weakest sink, and
  // an extension page's default CSP constrains scripts while saying nothing about
  // images or fetches — which is how an imported record could turn <img src> into
  // a beacon. Declaring the policy moves the guarantee from something a reviewer
  // has to keep re-checking to something the platform refuses to run, so the
  // declaration itself is worth failing the build over.
  const csp = manifest.content_security_policy?.extension_pages ?? "";
  const directives = new Map(
    csp
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/);
        return [name, values];
      }),
  );

  const REQUIRED_CSP = {
    "connect-src": ["'none'"],
    "img-src": ["'self'", "data:"],
    "object-src": ["'none'"],
    "script-src": ["'self'"],
  };

  for (const [directive, expected] of Object.entries(REQUIRED_CSP)) {
    const actual = directives.get(directive);
    if (!actual) {
      problems.push(`content_security_policy.extension_pages must set ${directive} ${expected.join(" ")}.`);
    } else if (actual.join(" ") !== expected.join(" ")) {
      problems.push(
        `content_security_policy.extension_pages has ${directive} "${actual.join(" ")}", expected "${expected.join(" ")}".`,
      );
    }
  }

  const iconGroups = [
    ["icons", manifest.icons],
    ["action.default_icon", manifest.action?.default_icon],
  ];

  for (const [group, icons] of iconGroups) {
    for (const [size, file] of Object.entries(icons ?? {})) {
      // Chrome does not support SVG for extension icons and rejects the load.
      if (!String(file).endsWith(".png")) {
        problems.push(`${group}[${size}] must be a .png, got "${file}".`);
      }
      await checkFile(String(file), `${group}[${size}]`);
    }
  }

  if (manifest.action?.default_popup) {
    await checkFile(manifest.action.default_popup, "action.default_popup");
  }
  for (const entry of manifest.content_scripts ?? []) {
    for (const file of entry.js ?? []) await checkFile(file, "content_scripts.js");
  }

  // --- the background, which is where the two packages part company ---------
  //
  // An extension with no background declared at all loads cleanly and then does
  // nothing: no badge, no context menu, no backup alarm, no address-bar search.
  // So each package is checked for the key its own browser reads, and for the
  // absence of the other one — a Firefox package carrying `service_worker` is
  // either a mistake in the derivation or a sign it was built from the wrong
  // manifest, and both are worth failing on rather than shipping an add-on
  // whose background never starts.
  const firefox = Boolean(manifest.browser_specific_settings);
  const backgroundEntries = [];

  if (firefox) {
    const scripts = manifest.background?.scripts;
    if (!Array.isArray(scripts) || !scripts.length) {
      problems.push("background.scripts is required: Firefox has no extension service workers.");
    } else {
      backgroundEntries.push(...scripts);
    }
    if (manifest.background?.service_worker) {
      problems.push("background.service_worker is in the Firefox package, where nothing will run it.");
    }
    if (manifest.background?.type !== "module") {
      problems.push('background.type must be "module": the worker entry imports a shared chunk.');
    }

    const gecko = manifest.browser_specific_settings.gecko;
    if (!gecko?.id) {
      problems.push("browser_specific_settings.gecko.id is required, and must never change once published.");
    }
    if (!gecko?.strict_min_version) {
      problems.push("browser_specific_settings.gecko.strict_min_version is required.");
    } else if (!atLeast(gecko.strict_min_version, API_FLOOR)) {
      problems.push(
        `strict_min_version is "${gecko.strict_min_version}", below the ${API_FLOOR} the APIs need ` +
          "(tabs.captureVisibleTab with only activeTab granted).",
      );
    }
  } else {
    if (!manifest.background?.service_worker) {
      problems.push("background.service_worker is required in the Chrome package.");
    } else {
      backgroundEntries.push(manifest.background.service_worker);
    }
    if (manifest.background?.scripts) {
      problems.push("background.scripts is in the Chrome package, which reads service_worker instead.");
    }
  }

  for (const entry of backgroundEntries) await checkFile(entry, "background");

  // Checking that the entry points exist is not enough: a stale or partial build
  // can leave an HTML file pointing at a hashed bundle that is no longer there,
  // which installs cleanly and then renders a blank page.
  async function checkReferences(relative, patterns) {
    let contents;
    try {
      contents = await readFile(path.join(target, relative), "utf8");
    } catch {
      return; // the missing-file check above already reported this
    }

    const referenced = new Set();
    for (const pattern of patterns) {
      for (const match of contents.matchAll(pattern)) referenced.add(match[1]);
    }

    for (const reference of referenced) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), reference));
      await checkFile(resolved, relative);
    }
  }

  const HTML_REFERENCES = [/<script[^>]+src="([^"]+)"/g, /<link[^>]+href="([^"]+\.css)"/g];
  const MODULE_IMPORTS = [/(?:from|import)\s*"(\.[^"]+)"/g];

  for (const page of ["index.html", "popup.html"]) {
    await checkReferences(page, HTML_REFERENCES);
  }
  for (const entry of backgroundEntries) await checkReferences(entry, MODULE_IMPORTS);

  // "_locales" and "_metadata" are the two underscore names Chrome defines
  // rather than rejects: the first is where it looks for the message catalogues,
  // the second is what it writes into an installed extension. Everything else
  // beginning with "_" makes the load fail, including inside those folders.
  const ALLOWED_RESERVED = new Set(["_locales", "_metadata"]);

  async function walk(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith("_") && !(prefix === "" && ALLOWED_RESERVED.has(entry.name))) {
        problems.push(`"${prefix}${entry.name}" uses a Chrome-reserved name.`);
      }
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), `${prefix}${entry.name}/`);
    }
  }
  await walk(target);

  // A name or description given as "__MSG_key__" is read out of the catalogue of
  // `default_locale`, and a key that is not there makes Chrome refuse the whole
  // extension with its usual silence. The catalogue is also the one file the
  // build does not generate, so it is worth checking it is there and complete.
  const MESSAGE_REFERENCE = /^__MSG_(\w+)__$/;
  const localised = [
    ["name", manifest.name],
    ["description", manifest.description],
    ["action.default_title", manifest.action?.default_title],
    ["commands._execute_action.description", manifest.commands?._execute_action?.description],
  ].filter(([, value]) => MESSAGE_REFERENCE.test(String(value ?? "")));

  if (localised.length && !manifest.default_locale) {
    problems.push("default_locale is required once a manifest field is written as __MSG_key__.");
  }

  if (manifest.default_locale) {
    const catalogue = path.join("_locales", manifest.default_locale, "messages.json");
    await checkFile(catalogue, `default_locale "${manifest.default_locale}"`);

    let messages;
    try {
      messages = JSON.parse(await readFile(path.join(target, catalogue), "utf8"));
    } catch {
      messages = undefined; // the missing-file check above already reported this
    }

    if (messages) {
      for (const [field, value] of localised) {
        const key = MESSAGE_REFERENCE.exec(String(value))[1];
        if (!messages[key]?.message) {
          problems.push(`${field} refers to message "${key}", which ${catalogue} does not define.`);
        }
      }
    }
  }

  return { manifest, problems, engine: firefox ? "Firefox" : "Chrome" };
}

let failed = false;

for (const target of targets) {
  const name = path.relative(root, target);
  const { manifest, problems, engine } = await validate(target);

  if (problems.length) {
    failed = true;
    console.error(`${name}: manifest validation failed:`);
    for (const problem of problems) console.error(`  - ${problem}`);
  } else {
    console.log(`${name}: valid ${engine} manifest (${manifest.name} ${manifest.version}).`);
  }
}

if (failed) process.exit(1);
