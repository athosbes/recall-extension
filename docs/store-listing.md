# Store listing

Everything the Chrome Web Store and addons.mozilla.org ask for, written down once so
that a submission is a copy-and-paste rather than a round of improvisation at the
keyboard. Where a field has a length limit, the limit is stated and the text is inside
it.

Nothing here is a second source of truth: the descriptions are the README's words, the
permission justifications are the README's permission table, and the privacy answers
are [PRIVACY.md](../PRIVACY.md). When one of those changes, this changes with it.

---

## Both stores

### Single purpose

> Recall saves a page together with the context that makes it findable later — what it
> is, what it was for, the text you had selected, the note you left yourself — and
> lets you search that context instead of remembering the title.

The Chrome Web Store requires a single-purpose statement and rejects an extension whose
features do not all serve it. Every feature here serves that sentence: capture writes
the context, the library edits it, search reads it, and backup is what stops a browser
profile from being a single point of failure for all of it.

### Name

`Recall`

### Short description / summary

Chrome Web Store calls this the short description (132 characters); AMO calls it the
summary (250). The same sentence fits both:

> A bookmark that remembers why you saved it — capture the page with your own notes and
> cues, then find it again by describing the problem.

(139 characters. The Chrome field takes 132, so for Chrome use the first clause alone:
"A bookmark that remembers why you saved it. Capture a page with your notes, find it by
describing the problem." — 110 characters.)

### Detailed description

> A browser bookmark is a URL and a title. Six months later that is not enough to find
> anything.
>
> Recall captures the page and the context: what it is, what it was for, the text you
> had selected, the note you left yourself — and lets you find it again by describing
> the problem rather than remembering the title.
>
> WHAT IT DOES
>
> • Capture with context. One click fills in the title, description, type, concepts and
> tags from the page itself, and picks up any text you had selected. Edit anything
> before saving, or turn the confirmation off and save in one click.
>
> • Tells you when a page is already saved. The toolbar icon shows a check mark on
> pages already in your library, and reopens the existing record instead of quietly
> making a duplicate. Matching ignores tracking parameters, "www.", fragments and
> trailing slashes.
>
> • Search that reads more than the title. Names, tags, notes, concepts, descriptions
> and the cues you wrote yourself — weighted, so a match in your own words counts for
> more than a match in the page's. Type "rc" in the address bar to search without
> opening anything.
>
> • Optionally, search inside the pages themselves. Off by default: with it on, a
> capture also keeps up to 20 KB of the page's readable text, so a search can find the
> paragraph you remember.
>
> • A library you can work with. Browse, sort, filter by collection, tag, type or site,
> and edit any field afterwards. Deleting offers an undo.
>
> • Import the bookmarks you already have, in batches, with a preview of what will be
> created before anything is.
>
> • Back it up. Export the whole library as JSON whenever you like, or turn on a daily
> export and let it run.
>
> • English and Portuguese, light and dark, and the whole library walkable from the
> keyboard.
>
> LOCAL-FIRST, AND NOT AS A SLOGAN
>
> Recall has no server and makes no network requests at all. There is no account, no
> telemetry and no analytics. The manifest declares connect-src 'none', so the browser
> itself refuses to let any code in Recall open a connection — a restriction the
> platform enforces rather than a promise about intent.
>
> The flip side is real, and worth knowing before you rely on it: your library lives in
> your browser profile, so if the profile goes, so does the library. Recall reminds you
> to export, and can do it for you daily.
>
> Open source, MIT licensed: https://github.com/athosbes/recall-extension

### Category

Productivity. (AMO: "Bookmarks" fits better where that category is offered.)

### Privacy policy URL

`https://github.com/athosbes/recall-extension/blob/main/PRIVACY.md`

### Remote code

**No.** Nothing is loaded at runtime from outside the package: no remote script, no
`eval`, no WebAssembly fetched from anywhere. Everything that runs ships in the
package, which is what `script-src 'self'` in the manifest means.

---

## Permission justifications

The Chrome Web Store asks for one justification per permission, in that field, in the
dashboard. These are written to be pasted in as they are.

| Permission             | Justification                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `activeTab`            | Reads the title, URL and metadata of the single tab the user is capturing, at the moment they invoke the extension on it. This is what a capture is made of. No host permissions are requested, so there is no standing access. |
| `scripting`            | Injects the metadata reader into that one tab, on demand, at the moment of the capture. No content script is registered against any site, so nothing runs on a page the user did not capture.                                   |
| `storage`              | Stores the user's own preferences (confirm before saving, theme, daily backup, store page text) and the counters behind the "you have not backed up in a while" reminder. The library itself is in IndexedDB.                   |
| `contextMenus`         | Adds the right-click entries: save this page, save this link, save the selected text, and search the library for the selection.                                                                                                 |
| `alarms`               | Runs two periodic checks: the backup reminder, and the daily export when the user has turned that on. A service worker cannot keep a timer of its own, so this is the only way to schedule either.                              |
| `notifications`        | Shows those two reminders, and tells the user when an area screenshot is waiting to be collected. Nothing else notifies.                                                                                                        |
| `bookmarks` (optional) | Reads the bookmark tree once, when the user runs the bookmark import, to show what would be created. Requested at that moment and released when the import ends. Never requested at install.                                    |
| `downloads` (optional) | Writes the daily backup file, and deletes the older files the extension itself wrote. Requested when the user turns that setting on and released when they turn it off. Never requested at install.                             |

### Data usage disclosures

The Chrome Web Store's categories, and the honest answer to each. "Collect" in the
store's sense means data that leaves the user's device; nothing here does.

| Category                            | Collected | Note                                                                                                             |
| ----------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------- |
| Personally identifiable information | No        |                                                                                                                  |
| Health information                  | No        |                                                                                                                  |
| Financial and payment information   | No        |                                                                                                                  |
| Authentication information          | No        |                                                                                                                  |
| Personal communications             | No        |                                                                                                                  |
| Location                            | No        |                                                                                                                  |
| Web history                         | No        | Pages the user explicitly saves are written to IndexedDB on their own device and are never transmitted anywhere. |
| User activity                       | No        | Which saved pages the user opened is recorded locally, to rank search results. It never leaves the device.       |
| Website content                     | No        | Page metadata, and page text where the user turned that on, are stored locally only.                             |

All three certifications can be made truthfully:

- I do not sell or transfer user data to third parties, outside of the approved use
  cases.
- I do not use or transfer user data for purposes unrelated to my item's single
  purpose.
- I do not use or transfer user data to determine creditworthiness or for lending
  purposes.

---

## Screenshots

`pnpm screenshots` drives the packaged extension in a real browser and writes the files
to `dist/store-screenshots/` at 1280×800, which both stores accept. They are generated
rather than kept in the repository: a screenshot checked in is a screenshot that goes
stale, and these are of the real UI with a real library restored into it, so they are
only ever as old as the last run.

What it produces, and why these four:

| File             | What it shows                                                                           |
| ---------------- | --------------------------------------------------------------------------------------- |
| `1-library.png`  | The library with records in it, collections and subjects across the top                 |
| `2-search.png`   | A search finding a page from a description of the problem rather than its title         |
| `3-edit.png`     | The editor over a saved record: every field, changeable afterwards                      |
| `4-settings.png` | Backup & data — the local-first promise, and the flip side it states in the same breath |

**Not the capture popup, and not for want of trying.** An extension page opened in a
tab is itself the active tab, so a popup photographed by a script fills its form in
from itself: name "Recall Capture", the extension's own id as a tag. That is the same
wall the end-to-end suite runs into and documents, and it is why the third screenshot
is the editor — the same fields, over a record that has something in them. A popup shot
has to be taken by hand, on a real page, with the toolbar button.

Both stores also want a promotional tile (Chrome: 440×280 small tile). That is a design
asset rather than a screenshot and is not generated here.

---

## Firefox: the source-code submission

addons.mozilla.org requires the source code alongside the package whenever the uploaded
files were produced by a build step, which these are — Vite bundles and minifies
everything in `dist/`. A reviewer has to be able to reproduce the upload from the
source, so the submission needs these instructions:

```
Operating system: any; built and tested on Linux and Windows.
Node: 22 or newer. Package manager: pnpm 10.4.1 (see packageManager in package.json).

  pnpm install --frozen-lockfile
  pnpm build
  pnpm package:extension

The result is dist/recall-firefox-extension/, byte-for-byte what was uploaded
apart from LOAD_IN_FIREFOX.txt, which is a local note and is excluded from the
archive. `pnpm zip` produces the archive itself.

The Firefox manifest is derived from client/public/manifest.json at packaging
time by scripts/firefox-manifest.mjs, which states the two differences and why:
Firefox has no extension service workers, and Chrome does not know what
browser_specific_settings is.

No minified third-party code is vendored; every dependency is in package.json
and resolved from the lockfile.
```

---

## What is still missing before a submission

Honest list, so that nobody discovers these at the upload form:

- **A promotional tile** (440×280) for the Chrome Web Store, and the 1400×560 marquee
  if the listing is ever featured. Neither is generated here.
- **A developer account** on each store, with the Chrome Web Store's one-off
  registration fee paid and AMO's two-factor authentication set up.
- **The Firefox package has not been loaded in Firefox.** Everything about it is
  derived and validated, and the derivation is tested, but no Gecko engine has been
  asked to run it — see the note at the end of increment I in
  [improvement-plan.md](improvement-plan.md).
