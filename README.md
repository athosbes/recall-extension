# Recall

**A bookmark that remembers why you saved it.**

[![CI](https://github.com/athosbes/recall-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/athosbes/recall-extension/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/)

A browser bookmark is a URL and a title. Six months later that is not enough to find
anything. Recall captures the page _and_ the context — what it is, what it was for, the
text you had selected, the note you left yourself — and lets you find it again by
describing the problem rather than remembering the title.

Everything lives in your browser's IndexedDB. No account, no server, no network calls.

---

## What it does

- **Capture with context.** Click the toolbar icon on any page. Recall fills in the
  title, description, type, concepts and tags from the page itself, and picks up any
  text you had selected. Edit anything before saving.
- **Tells you when a page is already saved.** The toolbar icon shows a ✓ on pages
  already in your library, and the popup opens in update mode instead of quietly
  creating a duplicate. Matching ignores tracking parameters, `www.`, fragments and
  trailing slashes, so the same page reached from a newsletter link still matches.
- **A library you can actually work with.** Browse everything you saved, sort it,
  filter by collection, tag, type or site, and edit any field afterwards — name, tags,
  notes, URL, collection. Deleting offers an undo.
- **Search that reads more than the title.** Matches names, tags, notes, concepts,
  descriptions and addresses, and tells you which field matched.
- **Starts with what you already have.** Import your browser bookmarks: each folder
  you made becomes a collection, pages you have already saved are matched by address
  and left alone, and the permission to read them is asked for at the moment you run
  the import and handed back when it finishes.
- **Findable from where you already are.** Search from the popup, or type `rc` in the
  address bar and keep typing — the top matches appear under the bar and Enter opens
  one. Neither opens the library first, and neither needs any new permission.
- **Correlation, with the reason shown.** Every saved page lists the others on the same
  subject and says why — "both: indexeddb, migration", not "similarity 0.71". Keep a
  suggestion and it becomes a stored link that ranks above every guess. At capture time
  the same machinery offers the tags and the collection you already used for that
  subject, which is what keeps a library coherent as it grows. You can also link any two
  saved pages yourself from the edit dialog, whether or not Recall ever connected them.
- **Subjects you did not have to name.** The library surfaces the terms running through
  what you saved — weighted so a word used once and a word used everywhere both stay
  out — and each one filters the view.
- **Collections.** Group related pages; a page can sit in several.
- **Backup and restore.** Export the whole library as JSON. Restoring merges by page
  address, so bringing a backup back never leaves you with two copies of a page you
  re-captured in the meantime.

---

## Install

### From a release

Each release has two archives, because the two browsers want different manifests.

**Chrome, Edge, Brave, Opera** — `recall-<version>-chromium.zip`:

1. Download it from [Releases](../../releases) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder — the one containing
   `manifest.json`.

**Firefox 128 or newer** — `recall-<version>-firefox.zip`:

1. Download it and unzip it.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and select `manifest.json` inside the folder —
   Firefox asks for the file, not the folder.

A temporary add-on is gone at the next restart. An unsigned one cannot be installed
permanently in a release build of Firefox, so a longer-lived local install needs
Developer Edition or Nightly with `xpinstall.signatures.required` set to `false`. See
[Firefox, honestly](#firefox-honestly) below for what has and has not been checked.

On neither store yet; what a submission needs is written down in
[docs/store-listing.md](docs/store-listing.md).

### From source

Requires Node.js 22+ and pnpm 10+.

```bash
git clone https://github.com/athosbes/recall-extension.git
cd recall-extension
pnpm install
pnpm build
pnpm package:extension
```

That writes two folders, from one build:

| Folder                           | For                                          |
| -------------------------------- | -------------------------------------------- |
| `dist/recall-chromium-extension` | Chrome and everything else built on Chromium |
| `dist/recall-firefox-extension`  | Firefox 128+                                 |

Each contains a short note saying how its browser wants to be given it.

---

## Using it

| Action                           | How                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Capture the current page         | Click the toolbar icon, or press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> (<kbd>⌘</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> on macOS) |
| Save selected text with the page | Select text, right-click → **Save selection to Recall**                                                                              |
| Save a link without opening it   | Right-click the link → **Save this link to Recall**                                                                                  |
| Search from a page               | Select text, right-click → **Search Recall for …**                                                                                   |
| Search your library              | Type in the box at the top of the popup — <kbd>Enter</kbd> opens the best match                                                      |
| Search from the address bar      | Type `rc`, then <kbd>Tab</kbd> or <kbd>Space</kbd>, then what you remember about the page                                            |
| Import your bookmarks            | **Library & settings** → **Backup & data** → **Import browser bookmarks**                                                            |
| Back up without remembering to   | **Library & settings** → **Backup & data** → **Export a backup every day**                                                           |
| Say why you kept something       | **When would you want this back?** in the capture form, or in the edit dialog later                                                  |
| Say what a link means            | Edit a page → **Linked pages** → the picker beside each one                                                                          |
| Get back to what you just read   | The **Recently opened** row at the top of the library                                                                                |
| Move through the library         | <kbd>Tab</kbd> to a page's title, then <kbd>↑</kbd> <kbd>↓</kbd> between pages, <kbd>Home</kbd> / <kbd>End</kbd> for either end      |
| Choose light or dark             | **Library & settings** → **Backup & data** → **Appearance** — or leave it following your browser                                     |
| Search inside the pages you kept | **Library & settings** → **Capture** → **Store the text of the page** — off by default; read the note beside it first                |
| Open the library                 | The **Library & settings** link at the bottom of the popup                                                                           |
| Check if a page is saved         | The ✓ badge on the toolbar icon                                                                                                      |

---

## Permissions

Recall asks for the narrowest set that makes the features work. There are no
`host_permissions` and no content script registered against `<all_urls>` — the page
reader is injected only into the tab you are capturing, only when you capture it.

| Permission      | Why                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `activeTab`     | Read the title, URL and metadata of the tab you are capturing, at the moment you invoke Recall |
| `scripting`     | Inject the metadata reader into that one tab on demand                                         |
| `storage`       | Remember your preferences and backup reminders (your library itself lives in IndexedDB)        |
| `contextMenus`  | The right-click save and search entries                                                        |
| `alarms`        | The periodic "you have not backed up in a while" check                                         |
| `notifications` | Show that reminder                                                                             |

The `rc` address-bar keyword is not a permission: Chrome only hands an extension what
is typed after its own keyword, and only while that keyword is active.

One permission is **optional**, so it is not in the install prompt:

| Permission  | Why                                                                                                                                                                                                                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bookmarks` | Read your bookmark tree when you run the import. Asked for at that moment, and given back when it ends                                                                                                                           |
| `downloads` | Write the daily backup file, and delete the older ones it wrote. Asked for when you turn that switch on, and given back when you turn it off — it is kept while the switch is on, because the export runs when you are not there |

---

## Your data

Captures, notes, tags and screenshots are written to IndexedDB in your browser
profile, and nothing else. Recall makes no network requests — you can verify that in
the Network tab, or by reading `client/src/`, which contains no `fetch` call at all.

The flip side of that is real: **if the browser profile goes, so does your library.**
Recall asks the browser for persistent storage and reminds you to back up weekly or
every 50 captures, but exporting now and then is worth the ten seconds.

### Backing up on a schedule

**Export a backup every day** in the settings turns that reminder into a file. It is
off until you turn it on, and worth knowing before you do:

- It writes to a **Recall backups** folder in whatever the browser uses as its
  download directory. You cannot point it somewhere else — `chrome.downloads` only
  writes under that directory, and the API that would let you pick a folder cannot be
  used by anything running while you are away.
- One file a day, unencrypted JSON, containing **everything you saved** — notes,
  screenshots, and the page text described above, from pages behind a login included.
  Anything that can read your downloads folder can read it: backup software and sync
  clients included. That is the trade for a copy that outlives the profile.
- Recall keeps the five most recent files it wrote and deletes its own older ones. It
  matches them by folder _and_ name, so a backup you exported by hand — which has the
  same name, one directory up — is never touched.
- If you revoke the `downloads` permission, the next scheduled run turns the setting
  off and tells you, rather than failing silently every day.

### What a capture records

Everything below comes from the page itself. The one field that does not is **when
would you want this back?** — the words you would search for in six months, which
Recall weights just under the title and never discounts, because no page wrote it.

The page's title, URL, `<meta>` description, declared keywords and top headings —
and, when a page declares no description, its first substantial paragraph instead.
On a page behind a login that last one is the first paragraph of _that_ page: a
message, a figure from a dashboard, a line of a private document. It is stored in the
record's description and it travels in your exports. It is also what makes a saved
page recognisable six months later, which is why it is there — worth knowing about
before you capture something you would not paste into a file.

Every item on that list is written by the page, so Recall treats it as the page's
claim rather than as a fact. A record saved without you seeing it — one-click save,
or the right-click menu — ranks below one you have looked at, and lends none of its
vocabulary to the subjects Recall uses to suggest tags and collections. Opening it
and pressing **Save** settles that.

Turning off **Review before saving** in the settings makes the toolbar icon a
one-click save: the page goes in as the page describes itself, and you edit it later
from the library if you want to.

### The text of the page

**Store the text of the page** is off, and it is the one setting worth reading about
before you turn it on. With it on, a capture also keeps up to 20 KB of the page's
readable text — what `innerText` gives for its `<article>`, its `<main>`, or failing
both its `<body>` — so that a search can find the paragraph you remember rather than
only the fields the page labels itself with. That is the single biggest thing search
cannot do without it.

What it costs is the honest version of the warning two paragraphs up. One paragraph of
a page behind a login becomes the whole of it: the message, the figure, the private
document. It is stored unencrypted in the browser profile, it goes into every backup
you export from then on, and the setting is per-device rather than per-page — so until
you turn it off it applies to the next thing you capture, whatever that turns out to
be. The capture form says so at the moment of saving, with a button that drops the text
for that one page.

Everything else about it follows from what it is. The body is the page's own words, so
search weights a match there below your notes and discounts it on a record nobody
reviewed; it is never shown back to you on a card; it lends no vocabulary to the
subjects behind tag suggestions; and it is left out of the embedding, where 20 KB of
prose through a 128-bucket hash would be noise in every bucket. A query shorter than
four characters does not look at it at all — in twenty thousand characters, three
letters match nearly everything.

Turning the setting off stops the next capture from reading a page. It does not delete
what earlier captures kept: the settings page says how many pages are carrying their
text and offers to forget all of it, as a second, deliberate click. The records stay;
only the text goes.

---

## Language and appearance

Recall ships English and Brazilian Portuguese (`client/public/_locales`). The
language is the browser's, not a setting: Chrome picks the catalogue from its UI
language and an extension cannot override it, so there is deliberately no
language picker. A key missing from your locale falls back to English rather
than to an empty string.

The colour scheme _is_ a setting, with three values — follow the browser (the
default), light, dark. It is kept in `localStorage` rather than in your library,
for two reasons: it has to be read before the first paint, and it is a
per-device preference that should not travel in a backup or overwrite the choice
you made on another machine.

Every action is reachable from the keyboard: each card's title is a button,
<kbd>↑</kbd> and <kbd>↓</kbd> move between cards, and the row actions appear on
focus as well as on hover.

---

## Firefox, honestly

Recall builds a Firefox package and the derivation is tested, but **no Gecko engine has
been asked to run it**. Here is exactly what that means, so that nobody has to guess.

What was done: every extension API this code calls was checked against MDN's
compatibility data, one by one, and the three differences that matter were acted on.

- **The namespace.** Chrome puts the extension APIs on `chrome`; Firefox and Safari put
  them on `browser`, and Chrome has had `browser` too since 148. Every call now goes
  through `client/src/lib/platform.ts`, which prefers `browser` — the namespace whose
  promise behaviour is documented in both engines — and falls back to `chrome`. The
  end-to-end suite runs against a Chromium that has both, so the preferred path is the
  one a real browser exercises.
- **The background.** Firefox has no extension service workers. Its package declares
  `background.scripts` and runs the same bundle as an event page, which is close enough
  to a service worker's lifecycle that nothing in the code noticed.
- **Notifications.** Firefox implements four notification fields — `type`, `title`,
  `message`, `iconUrl` — and rejects the call outright on a fifth rather than ignoring
  it. So `priority`, `buttons` and `requireInteraction` are sent only where they exist.
  The reminder keeps its button in Chrome and loses it in Firefox; the body stays
  clickable in both, which is the half that matters.

`strict_min_version` is **128.0**. The real floor is 126, where
`tabs.captureVisibleTab` started working with only `activeTab` granted — the
alternative being `<all_urls>`, which is the one thing the permission table above
promises Recall does not ask for. 128 is the first Extended Support Release at or
above that.

What has **not** been done: nobody has loaded the package in Firefox. Manifest
validation, the derivation test and the compatibility audit all agree it should work;
none of them is Firefox saying so. The address-bar keyword, the context menu, the
screenshot path and the daily backup are each supported on paper and unproven in
practice. If you run it there, an issue saying what broke is worth more than this
paragraph.

## Development

```bash
pnpm install
pnpm dev                  # rebuild on change; reload the extension in chrome://extensions
pnpm check                # TypeScript
pnpm lint                 # ESLint
pnpm test                 # Vitest
pnpm test:e2e             # Playwright, against the packaged extension
pnpm build                # production build into dist/public
pnpm package:extension    # loadable folders for Chromium and for Firefox
pnpm validate:manifest    # the checks each browser performs, with readable errors
pnpm screenshots          # store screenshots, from the real extension in a real browser
pnpm zip                  # build, package and archive each one with a checksum
```

To add a language, copy `client/public/_locales/en/messages.json` to
`client/public/_locales/<locale>/messages.json` and translate the `message`
values. `pnpm test` then checks that it has every key English has, no empty
message, and the same `$1` placeholders in each one — and `pnpm validate:manifest`
checks the keys Chrome reads out of the manifest itself.

`test:e2e` needs `pnpm build && pnpm package:extension` first — it loads the
packaged folder into a real browser profile. Playwright's own Chromium does not
start from every directory on Windows: the loader asks Windows for a private
assembly named after its version, and on a machine where that lookup fails under
`%LOCALAPPDATA%` the launch dies with "the side-by-side configuration is
incorrect" before any of this repository's code runs. Installing the browsers
somewhere else is the fix, and `PLAYWRIGHT_BROWSERS_PATH` is how:

```bash
PLAYWRIGHT_BROWSERS_PATH=~/playwright-browsers pnpm exec playwright install chromium
PLAYWRIGHT_BROWSERS_PATH=~/playwright-browsers pnpm test:e2e
```

The suite pins the browser's UI language to `en-US`, because an extension's
strings follow it and the assertions are written in English —
`e2e/locale.spec.ts` is the one spec that launches its own browser in another
language, and checks both Portuguese and the fallback for a language with no
catalogue.

Failing that, `RECALL_E2E_CHANNEL=chrome RECALL_E2E_HEADED=1 pnpm test:e2e` runs
against an installed browser — though a stable Chrome release no longer honours
`--load-extension`, so the extension will not be there to test.

```text
├── assets/icon.svg              # icon source; `pnpm icons` renders the PNGs
├── client/
│   ├── public/                  # manifest.json, content.js, generated icons
│   ├── src/
│   │   ├── background/          # service worker: badge, context menus, screenshots
│   │   ├── components/          # UI, including the vendored shadcn subset
│   │   ├── lib/                 # storage, URL canonicalisation, retrieval, embeddings
│   │   ├── pages/               # dashboard: library, search, settings
│   │   └── popup.tsx            # the capture popup
│   ├── index.html               # dashboard
│   └── popup.html               # popup
├── scripts/                     # icon generation, packaging, versioning, zipping
└── .github/workflows/           # CI on every PR, release on every v* tag
```

Storage goes through the `MemoryRepository` interface in
[`client/src/lib/memory.ts`](client/src/lib/memory.ts). `IndexedDbRepository` is the
only implementation today; that interface is the seam where a synced backend would
plug in without the UI knowing.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

---

## Releasing

The git tag is the source of truth for the version. CI stamps it into both
`package.json` and `manifest.json`, so a published zip can never disagree with the tag
that built it.

```bash
# update CHANGELOG.md first
git tag v1.1.0
git push origin v1.1.0
```

The workflow lints, type-checks, tests, builds, packages, validates both manifests,
then publishes a GitHub Release with the two zips — `-chromium` and `-firefox` — their
SHA-256 sums, and the matching changelog section.

---

## Roadmap

- On-device embeddings via [Google AI Edge LiteRT-LM](https://ai.google.dev/edge),
  behind an opt-in setting with the model downloaded on demand — see
  [docs/local-ai.md](docs/local-ai.md). The `AIProvider` interface is already the
  extension point; nothing is bundled, so the extension stays small. It should
  complement today's term-based correlation, not replace it: a model catches pages that
  share a subject without sharing words, while term overlap supplies the explanation.
- Optional end-to-end encrypted sync, for people who want their library on more than
  one machine.
- A signed Firefox add-on on addons.mozilla.org, and a Chrome Web Store listing.
  The packages, the listing copy, the permission justifications and the privacy
  policy are written; what is left is two developer accounts and an upload.
- More languages. The catalogue and the checks are in place; each new locale is a
  file and a translation.

The engineering plan behind these — and the findings of a December 2026 code review
that are not product features at all — is in
[docs/improvement-plan.md](docs/improvement-plan.md), in the order the work should be
done and with the reason for that order.

---

## License

[MIT](LICENSE)
