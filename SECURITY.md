# Security policy

## Supported versions

The latest release is supported. Older versions are not patched.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Use [GitHub's private vulnerability reporting](https://github.com/athosbes/recall-extension/security/advisories/new),
or email <athosbes@gmail.com>. A first response should arrive within a week.

Include what an attacker could do, how to reproduce it, and the version affected.

## What is in scope

Recall runs entirely in the browser and stores everything locally, so the interesting
surfaces are:

- Anything that lets a visited web page read, modify or exfiltrate the local library —
  the content script and the extension's message handlers are the boundary here.
- Anything that causes silent data loss (a migration, an import, or a delete path that
  destroys records it should not).
- Anything that causes data to leave the device. Recall makes no network requests; a
  path that does is a vulnerability, not a feature. The manifest declares
  `connect-src 'none'` and `img-src 'self' data:` for extension pages, so this is
  enforced by the browser rather than by review — if you are adding something that
  needs the network, that policy is the conversation to have first, and
  `scripts/validate-manifest.mjs` will fail the build until it happens — for both
  packages, since there are now two. The Firefox manifest is derived from the Chrome
  one at packaging time rather than maintained beside it, so a tightening of the policy
  cannot reach one package and miss the other; `scripts/firefox-manifest.mjs` states
  every field that differs, and a test asserts that nothing else does.
- Anything that writes the library outside the browser profile other than the two
  paths meant to: the **Export full backup** button, and the **Export a backup every
  day** setting, which is off until it is turned on. Both write unencrypted JSON, to
  the download directory and nowhere else. The scheduled one also deletes files — only
  in its own `Recall backups` folder, only ones matching the name it writes, and only
  after a new one has landed; a path that lets it delete anything else is a bug of the
  worst kind here. See `lib/backup.ts`.
- Anything that stores the text of a page without the **Store the text of the page**
  setting having been turned on. That setting is off by default, a capture asks the
  page for its body only when the message says to, and a storage read that fails
  answers "off" — so a path that reads a page's text without that chain is a
  vulnerability. The text is capped at 20 KB, lives in a store of its own, is never
  rendered anywhere, and never reaches the subject corpus or the embedding; it is
  read by search, by a backup, and by nothing else. See `lib/settings.ts`,
  `client/public/content.js` and `lib/memory.ts`.
- Content injected into the dashboard or popup from captured page metadata.
- Anything that lets a visited page decide what your library says about itself.
  Titles, descriptions, keywords and headings are page-supplied and are used as
  search and suggestion input, so length caps, the weighting of unreviewed
  records, and what feeds the subject corpus are all load-bearing — see
  `lib/retrieval.ts` and `lib/relatedness.ts`.

## What is not in scope

- An attacker who already has access to the browser profile. Local storage is not
  encrypted at rest, and Recall does not claim it is.
- Backup files, exported by hand or written by the daily setting. They are plain JSON
  and contain everything you saved, the text of pages included where that setting was
  on — protect them accordingly. With the setting on,
  such a file exists on disk by default, is replaced daily, and is readable by anything
  that can read your downloads folder.
