# Implementation plan

This is the engineering plan for the findings of a full read of the codebase in
December 2026. Four defects from that review are already fixed; what follows is
everything else, in the order it should be built and with the reason for that
order, so the sequence survives being picked up weeks later.

It is not the product roadmap. The README's roadmap says where Recall is going;
this says what has to happen to the code on the way, and the two overlap only
where noted.

## What decides the order

Three constraints, and they settle almost everything:

1. **Nothing new goes on top of the read path until the read path is light.**
   Every context loads the whole library through `listResources()`, screenshots
   and embeddings included. Features that read more (search in the popup, page
   text) make that worse in proportion, so **A** comes first.
2. **The two sweeps that rewrite every component must happen once, together.**
   Colour tokens, translated strings and keyboard affordances all edit the same
   JSX lines in the same twelve files. Done separately they are three passes
   over one surface and three sets of conflicts with whatever UI work is in
   flight — hence **G**, alone, after the UI set is final.
3. **A test harness earns its keep before a sweep, not after.** There is no
   Chrome API double in the repository today, which is precisely why
   `popup.tsx` and `background/index.ts` have no tests at all. That gap is
   cheap now and expensive once **G** starts moving every line.

Beyond that: **D**, **E** and **B** touch nearly disjoint files and can run in
any order or in parallel. **C** and **H** both wait on **A**. **G** waits on
**F**.

---

## A. Make the read path light

**Done.** Four decisions came out differently once the code was written, and C and
H depend on them:

- **Bytes and a type, not a `Blob`.** `fake-indexeddb` returns `{}` for a stored
  Blob, and every storage test in this repository runs against it — so storing
  Blobs would have made the whole layer untestable. `lib/image.ts` converts.
- **The backup format stayed at version 2.** The file never changed: it has
  always carried both fields inline on each resource. Bumping it would have cost
  older copies of Recall the ability to read a current backup for nothing.
- **No `hasScreenshot` flag on the row.** `getAllKeys()` on the screenshot store
  is a few kilobytes and cannot drift from what is stored, which a denormalised
  boolean on every row can.
- **The retrieval threshold moved rather than the ranking.** Details in the
  CHANGELOG; the short version is that a record with no lexical match no longer
  reaches the results on its vector alone.

What follows is the plan as it was written.

**Blocks C and H. Do this first.**

The cost, measured by deserializing representative records (`structuredClone`,
which is the same algorithm IndexedDB uses to hand a row back, minus the disk
read — so these are floors, not ceilings):

| library                                   | read into memory | deserialize |
| ----------------------------------------- | ---------------- | ----------- |
| 500 records, 30% with a 180 KB screenshot | 27 MB            | ~60 ms      |
| 2000 records, 30% with a screenshot       | 109 MB           | ~306 ms     |
| 2000 records, all with a screenshot       | 355 MB           | ~1070 ms    |
| 2000 records, no screenshots or vectors   | 2.5 MB           | ~26 ms      |

The popup pays this before it draws the form — it reads the library only to
rank tag suggestions — and the dashboard pays it on load and again after every
write. `LIMITS.screenshot` allows 4 MB per record, so the top row is not the
worst case.

The constraint that dictates the fix: **IndexedDB has no projection.**
`getAll()` returns whole records, so "read less" can only mean "store the heavy
fields somewhere else".

- A `screenshots` store keyed by resource id, holding a `Blob` rather than a
  base64 string — base64 costs a third of its own size again, and a Blob is
  what both sinks want anyway.
- An `embeddings` store, same shape. `embeddingInputHash` stays on the row, so
  `putResource` can still tell a stale vector from a current one without
  reading any vector.
- `listResources()` then returns rows that are a few hundred bytes each.
  `ResourceCard` and the popup load one screenshot on demand and revoke the
  object URL on unmount; `searchMemory` loads vectors only for the candidates
  it is about to rank.

Three things that are easy to get wrong here:

- **The migration must not lose a screenshot.** Database version 6 moves each
  base64 string into the new store, and leaves the row's string in place until
  the move is confirmed — the one rule `migrateResource` already states is that
  a migration may never be data loss.
- **The guard moves with the data.** `safeImageDataUrl` exists because a
  screenshot reaches an `<img src>`; a Blob needs the equivalent check on
  `blob.type` against the same allow-list, and the data-URL guard stays for
  rows arriving from a backup.
- **The backup format still has to be one JSON file.** `exportSnapshot` reads
  the blob store and inlines base64 as it does today (format version 3);
  `importSnapshot` splits it back out and keeps reading version 2 files.

**Done when:** a seeded 2000-record library opens the popup as fast as an empty
one; a version 5 database upgrades with every screenshot intact; export and
re-import of that library is byte-identical in what it restores.

## B. A net to catch the sweeps

Today's suite is 122 tests, all of them in `client/src/lib/`. The parts with no
coverage are the two with the most branches — the popup's capture flow and the
service worker — and the reason is structural: there is nothing to mock
`chrome.*` with. Today's link fix shipped without a test for the same reason.

- A Chrome API double: `tabs`, `contextMenus`, `runtime`, `storage`,
  `notifications`, `action`, `alarms`. Enough to drive `background/index.ts` as
  a module under test.
- Component tests with React Testing Library — jsdom is already configured.
  Worth covering: the popup's already-saved branch and one-click path, the
  library's filters (including the paging reset), the edit dialog's staged
  links, and the restore path's rejected-row count.
- One end-to-end run with Playwright's `launchPersistentContext` and
  `--load-extension` against the packaged folder, covering the path no unit
  test reaches: capture → the ✓ badge → search → restore a backup. It belongs
  in CI after `pnpm package:extension`, which already runs there.

**Done when:** the four fixes in the review commit each have a test, and the
suite fails if the link item saves the tab's URL again.

## C. Find it from where you are

**Needs A. Done** — `lib/omnibox.ts` with the suggestion layer, the
`chrome.omnibox` wiring in the service worker, `components/LibrarySearch.tsx`
in the popup, and `"omnibox": {"keyword": "rc"}` in the manifest.

Three things the plan did not say:

- The address bar is a markup sink. Chrome parses a suggestion's `description`
  as XML, and a saved page's name is written by the page it came from — so the
  escaping, and its tests, are the substance of `lib/omnibox.ts`.
- A suggestion's `content` had to be the page's address rather than a record id,
  because `content` is what the bar displays while a suggestion is highlighted
  _and_ what comes back on enter. The query typed to find it is kept in the
  worker, or the visit would be recorded against no search at all.
- The worker holds the library between keystrokes and drops it in
  `memoryChanged()`, next to the badge refresh. Both now hang off one function
  instead of two call sites that each knew half of what goes stale.

Not reachable with "Review before saving" turned off: that popup saves and
closes itself. The keyword is the path for those users, which is an argument for
the keyword rather than a defect in the popup.

The product's claim is "name the problem, recall the path", and searching is
currently four clicks and a page load away: popup → Library & settings → the
Search tab. Two surfaces close that.

- A search field in the popup, over the library it has already loaded (which is
  only affordable once **A** lands). Results open in a tab; Enter opens the
  first.
- `"omnibox": {"keyword": "rc"}` in the manifest. `rc <query>` in the address
  bar, with `onInputChanged` suggesting the top matches and `onInputEntered`
  opening one. No new host access, no content script — the cheapest real
  feature on this list.

**Done when:** both reach a saved page without the dashboard being opened.

## D. Getting a library in

**Independent. Done** — `lib/bookmarks.ts` with the tree walk and the import
plan, `importResources` on the repository, `"optional_permissions":
["bookmarks"]` in the manifest, and the import card in Settings.

Three things the plan did not say:

- The repository had no way to write a batch. Five hundred `putResource` calls
  are five hundred transactions and — worse — five hundred change
  notifications, each of which has every open view re-read the library. So
  `writeResource` was split: `prepareResource` does the deriving and the
  embedding, `importResources` writes the lot in one transaction and notifies
  once. There is a test that counts the notifications.
- The browser's own containers — "Bookmarks bar", "Other bookmarks" — are not
  folders anybody chose, so they do not become collections; a folder the user
  made inside one does. That is a depth rule, and it is the kind of off-by-one
  that ships silently, so it is pinned by its own tests.
- `dateAdded` becomes `createdAt`. How long you have kept something is
  information and the library sorts on it, so an import is not a thousand pages
  all saved today. A bookmark dated in the future is a wrong clock, not a fact.

The permission is handed back when the import ends. Recall needs it for the
seconds the read takes and never again, and one that stays granted is one the
user has to remember to revoke.

Recall starts empty and competes with the favourites the user has had for
years. Importing them is the one change that makes the subject layer worth
looking at on day one, because correlation needs a corpus to correlate.

- `chrome.bookmarks` as an **optional** permission, requested when the import
  is run rather than at install: a permission nobody has used yet is a
  permission that should not be in the install prompt.
- Dedup on `normalizedUrl`, exactly as capture does.
- Imported records are `reviewed: false`. That is not a formality — a bookmark's
  title is the page's own words, and the existing rule is that such text does
  not lend vocabulary to the corpus until a person has looked at it.
- A bookmark folder maps to a collection; a nested folder flattens to its leaf
  name.

**Done when:** importing 500 bookmarks produces 500 records, no duplicates
against what was already saved, and no new vocabulary in the subject list until
records are opened.

## E. Not losing it

**Independent. Done** — `lib/backup.ts` holds the rules, the service worker owns
the schedule and the export, `downloads` is optional, and the switch lives in
**Backup & data**. Off by default; the reminder stays for everyone who leaves it
off.

Three things the plan did not say:

- **The folder cannot be the user's choice.** `chrome.downloads` writes only
  under the browser's own download directory, and the one API that does let
  someone pick a folder — `showDirectoryPicker` — hands back a handle that needs
  a document and a fresh user gesture to use again. A backup that has to ask
  permission every day is not a scheduled backup, so the price of running
  unattended is a fixed `Recall backups` subfolder.
- **A service worker cannot make a blob URL.** Chrome does not expose
  `URL.createObjectURL` for a Blob there, so the download is pointed at a base64
  data URL built by hand — and the JSON cannot go straight into `btoa`, which
  takes bytes: one accented character in a page title throws, and every library
  has one.
- **The pruning is the dangerous half, not the writing.** A backup exported by
  hand carries exactly the name this feature writes, one directory up, so a
  match on the file name alone would have this delete the user's own backups.
  The folder is the only thing separating ours from theirs, which is why
  `isScheduledBackup` is strict about it and why the ids come back oldest first.
  The scheduled run also has to write the same two storage keys the manual
  export writes, or the weekly reminder goes on nagging the one person who
  automated the problem away.

The README says it plainly: if the profile goes, the library goes. The defence
today is a reminder and a manual click, which fails exactly when someone is
busy. A scheduled export fixes that, and it is the first thing Recall would
write outside its own profile — so it is also the first thing that needs saying
out loud.

- `downloads` as an optional permission; an alarm-driven export to a folder the
  user picks once, keeping the last _n_ files.
- SECURITY.md and the README's data section gain a paragraph: what is written,
  where, how often, and that an unencrypted export of the whole library now
  exists on disk by default when the setting is on.
- Off by default. The reminder stays for everyone who leaves it off.

**Done when:** turning it on produces a file without further interaction, and
turning it off leaves nothing scheduled.

## F. Decide the fields that promise nothing

**Before G, because G sweeps whatever UI exists. Done** — four of the five are
now read by something and the fifth is gone: `lib/history.ts` and the library's
**Recently opened** row, `components/CueField.tsx` in both forms with
`whenToRemember` weighted in `lib/retrieval.ts`, a type picker on every link
row, `feedback` dropped, `queryResources` removed.

Three things the plan did not say:

- **`feedback` was the one to drop, and the reason is that the signal already
  exists.** The plan offered wiring it to a "this was the one" control.
  `recordResourceView` has been writing a view count and the query that found
  the page since the first version, and `searchMemory` reads neither — so a
  thumbs-up control would have added a second, weaker, manual signal next to a
  better automatic one that nothing uses yet. Whoever ranks on usage should
  start from the history, not from a new control.
- **Exposing `whenToRemember` is two changes, and the field is the smaller
  one.** A box nothing searches is decoration, so the field only means
  something once `lib/retrieval.ts` weights it — just under the title, exempt
  from the length cap and from the unreviewed discount, because it is the one
  piece of text in a record that no page can write.
- **A parse that trims cannot be the source of what is on screen.** Spelling
  the cue box as `value={formatCues(record.whenToRemember)}` sent every
  keystroke out through the trim and back without the space just typed: "next
  time" reached the store as "nexttime". `CueField` owns its text and hands the
  record the parse, which is why it is a component rather than two inputs. A
  test caught this, not a review.

Typed links needed a third list in the diff. A link can change without
appearing or disappearing, and add/remove had no way to say so — expressing it
as a removal and an addition would have lost the row's id and the date the link
was made, which is the only history a link has.

The five, as the plan found them:

- **`whenToRemember`** — the product's own idea, with no surface anywhere.
  Recommendation: expose it. One line in the capture form ("when would you want
  this back?") is the field that makes the retrieval story true.
- **`feedback`** — zeroed at creation, never incremented. Recommendation:
  either wire it to a "this was the one" control in search results and give
  `searchMemory` a usage signal, or drop it. Half of it is worse than neither.
- **`view_history` and `lastViewedAt`** — written on every open, exported,
  never shown. Recommendation: a "recently opened" list in the library. It is
  the cheapest of the five.
- **Typed relationships** — `alternative_to`, `used_with`, `solves`, `part_of`
  are in the schema and validated; the UI only ever writes `related_to`. The
  README lists this as roadmap; half of it already exists. Recommendation: a
  type picker in the link row.
- **`queryResources`** — indexed, implemented, and called by nothing, while the
  views filter in memory. Recommendation: remove it. It reads as though reads
  are indexed when they are not, and **A** changes what the right shape would
  be anyway.

Whatever is removed stays _readable_ in `migrateResource` and `parseSnapshot`:
old backups still contain it.

## G. One sweep: colour, language, keyboard

**After F. Alone — nothing else should be editing components. Done** — the
palette is 18 tokens in `index.css` with a light and a dark set, `lib/theme.ts`
decides which, Settings offers the three choices, `_locales/en` and
`_locales/pt_BR` hold every string the UI reads, and the list is walkable with
the arrow keys.

Four things the plan did not say:

- **The sweep had to invent paired tokens, and that is the bug dark mode was
  hiding.** One `#597c62` was doing two jobs: a green background carrying white
  text, and green _as_ text on paper. Those move in opposite directions when the
  scheme flips — the background has to stay dark enough for white, the text has
  to become light enough to read — so a single value cannot serve both and the
  sweep produced `moss`/`moss-ink` and `ember`/`ember-ink`. `text-white` stayed
  a literal, because it only ever sits on those backgrounds and on a scrim, none
  of which flip. `client/src/test/palette.test.ts` is the check that would have
  caught the original state: no literal left in a component, every token defined
  in both schemes and exposed as a utility.
- **The class has to be written before the stylesheet paints, which rules out
  React.** An effect runs after the first paint, so a dark profile got one white
  frame on every popup open. `applyStoredTheme()` runs at module scope in both
  entry points — and because an MV3 page cannot carry an inline script (the CSP
  forbids it), even that is a module and therefore deferred. So the tokens also
  give the dark palette to `:root:not(.light)` under `prefers-color-scheme`,
  including the template's `--background` and `--foreground`, which is what the
  body is painted with before anything runs.
- **`chrome.i18n` means the language is not ours to choose.** Chrome picks the
  catalogue from its UI language and an extension cannot override it, so there
  is no language picker and the plan's "strings are English only" is fixed by
  translating, not by adding a control. Two things follow: `getMessage` answers
  with an empty string for a key the locale lacks, so `lib/i18n.ts` falls back
  to the English catalogue rather than rendering nothing; and both packaging
  scripts had to learn that `_locales` is one of the two underscore names Chrome
  reserves _for_ you rather than against you — they rejected it until now.
- **A catalogue rots quietly, so the checks are part of the work.**
  TypeScript refuses an unknown key, which leaves four holes it cannot see:
  the second catalogue, the manifest's `__MSG_` fields, the content script's
  plain JavaScript, and a key nothing uses any more. `lib/i18n.test.ts` covers
  all four, and `client/src/test/strings.test.ts` fails on a sentence written
  into a component — because every component test reads English through the
  fallback, so a half-translated UI would otherwise pass the whole suite.

- **Dark mode does not exist**, despite a `ThemeProvider`. It is wired with
  `switchable: false` and every colour in the app is a literal (`#FBF8F1`,
  `#597c62`, `#D85A3E`) repeated across twelve files. The work is CSS custom
  properties with a `prefers-color-scheme` default and a stored override — not
  a switch.
- **Strings are English only**, in a project whose stop-word list already
  assumes a mixed English/Portuguese library. `chrome.i18n` with
  `_locales/en` and `_locales/pt_BR`, and `default_locale` in the manifest.
- **Keyboard and focus.** The card's title is a clickable `<h3>` with no role
  and no key handler; the row actions and the link toggle appear on
  `group-hover` with no `focus-visible` equivalent, so a keyboard user cannot
  see what is focused; the list has no arrow-key navigation.

**Done when:** the whole UI renders correctly in both schemes with no literal
colours left in component files, `pnpm build` produces a `_locales` tree, and
every action is reachable and visible from the keyboard alone.

**Not verified:** that both schemes look right. The palette is checked by test
for completeness, not for contrast, and nobody has opened the dark window — the
e2e suite does not screenshot. The keyboard path is covered by tests for what
the DOM does; that the focus ring is _visible_ against `wash` and `ember` is a
judgement a test cannot make either.

## H. The text of the page

**Done.** Five things came out differently once it was built:

- **It cannot be length-normalised, which is what the plan asked for.**
  `TYPICAL_LENGTH` asks "is this field longer than a person would write?" and
  divides a match down by the excess. A page body is fifty times longer than
  that by definition, so the rule would have scored every honest match at a
  fortieth of its weight — under the threshold, invisible, a field costing 20 KB
  a record that could never surface anything. What takes its place is a sharper
  rule in the same spirit: the query has to appear whole, or every one of its
  terms has to, rather than earning partial credit for one word in twenty
  thousand; and a query under four characters does not look at a body at all.
- **The loader had to be inverted.** A vector is loaded _for_ the records that
  already matched, so `EmbeddingLoader` takes ids. The body is read to find out
  _which_ records match — that is the whole point of the field — so there are no
  ids to ask with. `scanPageText` takes the scorer instead and walks the store
  with a cursor, handing each body to it in place: no caller ever holds a page's
  text, and the peak is one record's body rather than the library's. Measured
  the way the table in A was: 2000 records all carrying 20 KB is 39 MB walked in
  about 40 ms, none of it retained.
- **The screenshot's rule could not be reused.** For an image, a save with none
  showing means "remove the one that was there", because the form shows it. The
  form does not show the body of the page, so the same rule would have meant
  every rename quietly forgot the text. `putPortableResource` writes it when it
  is there and leaves it alone when it is not — and because four places now pull
  a portable record apart, and TypeScript does not object to a field left on the
  row through a spread, there is one `splitPortable` rather than four
  destructurings that have to agree.
- **An opt-in that cannot be undone is not one.** The plan asked for a setting.
  A setting governs the _next_ capture and says nothing about the hundred pages
  already read, and deleting them from under a toggle would be its own surprise
  — so the settings page counts what is stored and offers to forget it in a
  second, deliberate click, and the capture form offers the same for one page at
  the moment of saving.
- **The context menu gets no page text.** It builds a record from `info` and the
  tab's own title and never injects the content script. Injecting one there
  would mean a right-click reading the body of a page you only wanted a link
  from, which is the opposite of what this setting is for. Capturing through the
  popup is what stores the text.

**Not verified:** that the extract is good on real pages. `innerText` is the
layout engine's answer and jsdom does not have one, so every test here feeds the
scorer a string someone typed; how much navigation chrome comes along on a page
that marks neither `<article>` nor `<main>`, and how much of the 20 KB a long
article actually uses, are questions only a browser can answer. The e2e suite
does not turn the setting on.

What follows is the plan as it was written.

**Needs A.**

Search reads name, tags, notes, concepts, description and address — not the
page. "Search that reads more than the title" is true and still leaves out the
paragraph someone actually remembers.

- A readable extract at capture time (the content script already walks the DOM
  for a snippet), capped — 20 KB is generous for prose and nothing next to a
  screenshot.
- Its own store, by **A**'s rule, and its own weight in `retrieval.ts`: below
  `notes`, which the user wrote, and length-normalised like the other page
  fields in `TYPICAL_LENGTH`.
- **This needs an explicit opt-in and a louder note than the current one.** The
  README already warns that a capture on a page behind a login stores that
  page's first paragraph. Storing the body makes that warning several orders of
  magnitude larger, and it travels in exports. The setting should be off until
  someone turns it on having read that sentence.

## I. Firefox, then the store

**Done, with one honest hole in it.** What came out differently:

- **The blockers were not the ones listed, and the audit found them.** Every API
  this code calls was checked against MDN's compatibility data rather than
  recalled. `chrome.action.openPopup`, `chrome.storage.session` and
  `chrome.scripting` — the three the plan named — are all supported in Gecko
  (109, 115, 102) and none of them needed anything. What did need something was
  not on the list: `notifications`, where Firefox implements four of Chrome's
  ten option fields and **rejects the call outright on a fifth** rather than
  ignoring it, so the backup reminder would have been lost entirely rather than
  arriving without its button. And `omnibox`, which the audit was expected to
  rule out, turned out to be supported since Firefox 52 — the `rc` keyword
  ships.
- **The namespace shim is a preference, not a branch.** The plan says "a
  `browser`/`chrome` shim" as though the two were alternatives per engine. They
  are not: Firefox answers to both, and Chrome has had `browser` since 148. The
  question worth deciding is which one to _ask_, and the answer is `browser` —
  what MDN documents about Firefox's `chrome` namespace is that it accepts
  callbacks, and it does not say what a call returns with no callback passed.
  Every call here is awaited, so the namespace with a written-down promise
  contract is the one to use. It is a Proxy rather than a captured value because
  the unit suite installs its double per test, long after import.
- **It deleted a guard rather than adding one.** Eight sites asked
  `typeof chrome !== "undefined" && chrome.storage?.local`, two questions because
  reading a property of a missing global throws. `api.storage` does not throw;
  it is `undefined`, which is what the second question wanted anyway. The shim
  made those sites shorter, which is not what a compatibility layer usually does
  to a codebase.
- **`strict_min_version` is a derived number, and the validator checks it as
  one.** The floor is 126 — `tabs.captureVisibleTab` with nothing but
  `activeTab` granted, the alternative being `<all_urls>`, which the README
  promises Recall will not ask for. 128 is the first ESR at or above it. The
  packaged manifest is checked against the floor rather than against the
  constant, so "is this constant equal to that constant?" — which passes however
  wrong both are — is not what is being asserted.
- **Two manifests, one of them derived.** Chrome does not know
  `browser_specific_settings` and Firefox has no service worker, so one shared
  file was never going to work. Two hand-written ones would drift, and the one
  that drifts is the one nobody loads — so `scripts/firefox-manifest.mjs` states
  the two differences and a test asserts the complement: everything else comes
  through untouched, whatever it happens to be.
- **The screenshots are generated, and the capture popup is not among them.** An
  extension page opened in a tab _is_ the active tab, so a popup driven by a
  script fills its form in from itself — name "Recall Capture", the extension's
  own id as a tag. That is the same wall `e2e/capture.spec.ts` documents. The
  third screenshot is the editor instead: the same fields over a record that has
  something in them, which is both the truer picture and the better one. A popup
  shot has to be taken by hand.

**Not verified: the Firefox package has never been loaded in Firefox.** Playwright
does not load extensions in Gecko, so there is no way to add it to the suite
here; what exists instead is a manifest validator that knows both engines'
rules, a test over the derivation, and an audit against MDN's compatibility
data. All three agree it should work, and none of them is Firefox saying so. The
specific things that are supported on paper and unproven in practice: the event
page starting at all, the `rc` keyword, the context menu, `captureVisibleTab`
with only `activeTab`, and whether Gecko accepts this CSP — `style-src
'unsafe-inline'` and `worker-src 'self'` are the two directives whose treatment
in a Firefox MV3 extension was not confirmed. Also unverified: the store
listings themselves, since neither has been submitted.

What follows is the plan as it was written.

Both are reach, not capability, which is why they are last.

- **Firefox:** `browser_specific_settings` with an id and a minimum version, a
  `browser`/`chrome` namespace shim, and a second packaging target. The
  blockers are real but shallow: `chrome.action.openPopup`,
  `chrome.storage.session` and `chrome.scripting` all need checking against
  Gecko's support, and MV3 service workers differ there.
- **Chrome Web Store:** a listing, screenshots, a privacy policy page, and a
  justification for each permission — the README's permission table is already
  most of that text. Until then "load unpacked" is the ceiling on who will ever
  run this.

## Deliberately not doing

- **Link-rot checking.** Finding dead entries means requesting them, and
  "Recall makes no network requests at all" is the product's central claim and
  the reason `connect-src 'none'` is in the manifest. Not worth trading for a
  nice-to-have, even behind a setting.
- **Hosted sync.** The repository's roadmap has end-to-end encrypted sync, and
  the `MemoryRepository` interface is the seam for it. Nothing in this plan
  should be designed around it; **A** happens to make it easier by separating
  the large fields from the small ones.
