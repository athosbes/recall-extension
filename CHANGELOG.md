# Changelog

All notable changes to Recall are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **A Firefox package, and everything a store submission asks for.** `pnpm
package:extension` now writes two folders from one build: `recall-chromium-extension`
  and `recall-firefox-extension`, each with the manifest its browser reads, and
  `pnpm zip` archives both. The Firefox manifest is derived from the Chrome one rather
  than kept beside it, so a permission or locale key added in one place is in both. Its
  `strict_min_version` is 128.0, which is the first ESR at or above the 126 the APIs
  actually need. Alongside it: a privacy policy at [PRIVACY.md](PRIVACY.md), the listing
  copy and a justification for every permission in
  [docs/store-listing.md](docs/store-listing.md), and `pnpm screenshots`, which drives
  the packaged extension in a real browser and writes 1280×800 store screenshots of a
  real library rather than a mock-up. **Not yet loaded in Firefox** — see "Firefox,
  honestly" in the README for what that does and does not mean.
- **Search can read the text of the page, if you let it.** **Store the text of the
  page**, off by default, keeps up to 20 KB of a captured page's readable text so that
  a search finds the paragraph you remember rather than only the fields the page labels
  itself with — the one thing search could not do before. The text lives in a store of
  its own, is never rendered anywhere, lends nothing to tag suggestions and is left out
  of the embedding; a match in it ranks below your own notes and is discounted on a
  record nobody reviewed. It is also the setting with the loudest consequence in Recall,
  so it says so where it is turned on: one paragraph of a page behind a login becomes
  the whole of it, and it travels in every export from then on. Turning it off stops the
  next capture; the settings page counts what earlier captures kept and offers to forget
  all of it in a second, deliberate click. Walking 2000 stored bodies costs about 40 ms
  and holds one of them at a time.
- **Saving a link without opening it.** Right-click any link → **Save this link to
  Recall**. The record notes which site the link was found on, since a bare address is
  not much to recognise six months later.

### Changed

- **Every extension API call goes through one namespace.** `client/src/lib/platform.ts`
  prefers `browser` — the namespace whose promise behaviour is documented in both
  engines, and which Chrome has had since 148 — and falls back to `chrome`. It replaced
  a class of guard with it: `typeof chrome !== "undefined" && chrome.storage` was asking
  two questions because reading a property of a missing global throws, and the shim
  answers the first one, so the eight sites that asked it now ask only the second. The
  end-to-end suite runs in a Chromium that exposes both namespaces, so the preferred
  path is the one a real browser exercises.
- **Notifications are sent in the shape the running browser accepts.** Chrome's
  `NotificationOptions` has ten fields; Firefox implements four and rejects the call
  outright on a fifth rather than ignoring it, so `priority`, `buttons` and
  `requireInteraction` go only where they exist. The browser is identified by asking
  whether it has an event for a notification button being clicked, which is the same
  gap from the other end rather than a guess at the engine. The backup reminder keeps
  its button in Chrome and loses it in Firefox; the body stays clickable in both.
- **Screenshots and embeddings moved off the resource row into stores of their own.**
  IndexedDB has no projection — `getAll()` returns whole records — so every context
  read every screenshot in the library to show a view that was never going to draw one.
  For 300 records of which 100 carry a 180 KB screenshot, what the popup and the
  dashboard read on open went from 24.00 MB to 0.42 MB. A database written by an earlier
  version is upgraded in place, decoding each image out of base64 on the way; a backup
  file is unchanged and still version 2, because it has always carried both fields
  inline on each resource.
- **A search reads the vectors of the records that matched, and no others.** The cosine
  used to run against every vector in the library on every keystroke. One behaviour
  changes with it: a record with no word in common with the query could previously reach
  the results on its vector alone, which in a 128-bucket hash of a bag of words is a
  collision rather than a discovery. Anything that matches a field is still ranked on
  the total, so a weak match the vector lifts over the bar is still lifted over it.

### Testing

- **A Chrome API double, and the first tests the service worker and the popup have
  ever had.** The two files with the most branches in the project had no coverage, and
  the reason was structural rather than neglect: nothing in the repository stood in for
  `chrome.*`, so neither could be imported under test at all — which is how the
  context-menu fix below came to ship without a test. `client/src/test/chrome.ts` is
  enough of `tabs`, `contextMenus`, `runtime`, `storage`, `notifications`, `action`,
  `omnibox` and `alarms` to start the worker and drive it. The suite grows by 130 tests,
  and each of the fixes below now has one; reverting the link fix fails seven of them.
  The address bar is covered too — what it offers, what it escapes, and that enter files
  the visit under the words typed rather than the address handed back.
- **Component tests** over the capture flow, the library's filters and paging, the edit
  dialog's staged links and the restore path's rejected-row count.
- **An end-to-end run** (`pnpm test:e2e`) that loads the packaged extension into a real
  browser and takes a library through restore, filtering, search, export, delete and
  restore again. It runs in CI after the packaging step, and deliberately not as part of
  `pnpm test`, which has to stay quick.

### Fixed

- **"Undo" after a delete put back less than the delete took.** It re-saved the row the
  view was holding, which left the links to that page gone for good — and, once the
  screenshot moved off the row, the image too. A delete now hands back everything it
  removed, and the undo restores all of it.
- **The link entry in the context menu saved the wrong page.** One menu item was
  registered for both the page and the link contexts, and the handler read the tab's own
  URL either way — so "Save this page to Recall" over a link read the wrong thing and
  then did the wrong thing, and the only way to find out was to go looking for the link
  later and get the article it was mentioned in. The two are separate items now, each
  acting on what was actually clicked. A link that is not an http(s) address is refused
  out loud rather than stored.
- **The toolbar badge kept a stale answer after a capture.** Changes travel between the
  popup, the dashboard and the service worker over a BroadcastChannel, which only
  reaches contexts that are already running — and MV3 unloads the worker after about
  thirty seconds idle. So saving from the popup left the ✓ missing until the next
  navigation, at the one moment the badge is worth reading. A runtime message now starts
  the worker so it can re-read the badge.
- **The library's paging survived a change of filter.** Pressing "Show 25 more" a few
  times and then picking a tag kept the longer page against a different, smaller set:
  the narrowed view correlated several times as many cards as the full one it replaced,
  and the button underneath offered to show more of a list that had already ended. Every
  filter now goes through one setter that resets the page, so the next filter added
  cannot forget to.

### Known issues

- **The ✓ badge does not appear on a page you saved in an earlier session.** The
  service worker asks Chrome for the current tab's address, and Chrome only answers
  with the `tabs` permission, or for a tab the user has just invoked the toolbar action
  on — and the manifest asks for neither. So the ✓ does appear immediately after a
  capture, while that grant is still live, and not on the next visit, which is the case
  the README describes. The fix is a permission decision rather than a patch: `tabs`
  would let Recall read the address of every tab you open, which is a real cost for a
  product whose case is that it reads nothing. The end-to-end run pins the current
  behaviour so that whoever takes that decision sees it.

## [1.0.0]

First open-source release.

### Added

- **Already-saved detection.** Pages are keyed by a canonical URL that ignores tracking
  parameters, `www.`, fragments, ports and trailing slashes. The toolbar icon shows a ✓
  on a page already in your library, and the popup opens in update mode rather than
  creating a duplicate — with an explicit "save as a separate entry" escape hatch.
- **Library view.** Browse everything saved, sorted and filtered by collection, tag,
  type or site, with pagination.
- **Editing.** Any field of a saved resource can be changed afterwards; deleting offers
  an undo.
- **Collections.** Group related pages; a page can belong to several. Deleting a
  collection keeps its pages.
- **Editable tags** in the capture popup.
- **Correlation between saved pages and the subjects running through them.** Each
  resource in the library lists the other pages on the same subject, with the reason
  spelled out ("both: indexeddb, migration") rather than an opaque score. A suggestion
  you keep becomes a stored link that outranks every guess from then on, and the edit
  dialog has a search picker for linking two pages Recall never connected — links are
  staged with the rest of the form, so one Save commits them and Cancel discards them.
- **Tag and collection suggestions at capture time**, taken from the pages the new one
  most resembles — so the fifth page about a subject is offered the vocabulary you chose
  for the first four instead of a fresh synonym nobody will search for.
- **Emergent subjects.** The library shows the terms running through what you saved,
  derived from the corpus rather than from the tags you typed, and each one filters the
  view. Host names are excluded: where a page lives is not what it is about.
- CI on every pull request, and releases that take their version from the git tag.

### Changed

- Search now covers names, tags, notes, concepts, descriptions and addresses, and
  reports which field matched. It previously read only the name and description.
- Embeddings are computed once when a resource is saved instead of being recomputed for
  every resource on every keystroke.
- IndexedDB stores now have key paths and indexes (schema version 3). Existing data is
  migrated in place on first run.
- Backup restore merges by page address instead of overwriting the whole database, so
  restoring cannot silently drop collections or view history.
- The area screenshot runs in the service worker, so it survives the popup closing when
  you click the page, and the crop accounts for device pixel ratio.
- The metadata reader is injected on demand rather than running on every page you visit.
- Documentation is in English throughout.

### Fixed

- The extension now loads in Chrome at all: icons are PNG, not SVG, which Chrome
  rejects.
- The dashboard no longer crashes on records saved without a `source` field.
- The backup reminder notification now appears; it referenced an SVG icon that Chrome
  could not load. Clicking it also does something: notifications are created with
  explicit ids and handled by `chrome.notifications.onClicked`, so the reminder opens
  the backup settings instead of dismissing silently.
- "Search Recall for …" in the context menu now actually runs the search.
- Fixed `Math.abs` called with two arguments in the screenshot selection code.
- Fixed the packaging error message printing its own source text instead of the
  offending filenames.
- Guarded a division by zero in the storage usage meter.

### Removed

- The unused Express + tRPC + Drizzle/MySQL backend, the OAuth login flow, the vendor
  telemetry collector and the demo pages inherited from the project scaffold. The
  dashboard no longer bundles an API client pointing at an endpoint that cannot exist
  inside an extension.

[Unreleased]: https://github.com/athosbes/recall-extension/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/athosbes/recall-extension/releases/tag/v1.0.0
