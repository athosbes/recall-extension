# Changelog

All notable changes to Recall are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Saving a link without opening it.** Right-click any link → **Save this link to
  Recall**. The record notes which site the link was found on, since a bare address is
  not much to recognise six months later.

### Fixed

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
