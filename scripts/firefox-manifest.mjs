// The Firefox manifest, derived from the Chrome one rather than kept beside it.
//
// Two hand-written manifests would be two places to remember: every new
// permission, command, icon size and locale key would have to be added twice,
// and the copy that drifts is always the one nobody loads. So this file states
// the differences — there are two — and everything else comes from
// client/public/manifest.json, whatever happens to be in it.

/**
 * The add-on id, which has to be in the manifest and has to never change.
 *
 * Firefox stopped requiring it in 48, but without one an add-on's id is derived
 * from the signature, so the same extension installed from two different builds
 * is two different extensions with two different profiles' worth of data. It is
 * an identifier in email shape, not an address: nothing resolves it, and
 * addons.mozilla.org only requires that it is unique and that it is yours.
 */
export const GECKO_ID = "recall@athosbes.github.io";

/**
 * The oldest Firefox this extension actually works in, which is not a guess.
 *
 * Four things set the floor, and the last one sets it:
 *
 *   - `action` and Manifest V3 at all: Firefox 109.
 *   - `background.type: "module"`, which the bundle needs because the worker
 *     entry imports a shared chunk: Firefox 112.
 *   - `storage.session`, where a pending screenshot crop waits for the popup to
 *     collect it: Firefox 115.
 *   - `tabs.captureVisibleTab` with nothing but `activeTab` granted: Firefox
 *     126. Before that it wanted `<all_urls>`, which this extension will not
 *     ask for — the README's promise is that there are no host permissions, and
 *     a screenshot is not worth trading it for.
 *
 * So the floor is 126, and this says 128 because that is the first Extended
 * Support Release at or above it: an institution pinned to an ESR gets a
 * version that works rather than a refusal at install, and nobody is kept out
 * who would have had a working extension at 126.
 */
export const STRICT_MIN_VERSION = "128.0";

/**
 * The oldest Firefox the APIs above can run in at all, which is the floor the
 * packaged manifest is checked against. Stated separately from
 * `STRICT_MIN_VERSION` so that the check is "does the shipped manifest keep out
 * the versions that would break?" rather than "is this constant equal to that
 * constant?", which would pass however wrong both were.
 */
export const API_FLOOR = "126.0";

/**
 * The Chrome manifest as Firefox needs it.
 *
 * Pure: it returns a new object and does not touch the one it was given, so the
 * Chrome package is built from the file on disk either way round.
 */
export function toFirefoxManifest(manifest) {
  const firefox = structuredClone(manifest);

  // Firefox has no extension service workers (bug 1573659). Its Manifest V3
  // background is an event page: the same script, loaded when something it
  // listens for happens and unloaded when idle, which is close enough to a
  // service worker's lifecycle that nothing in `background/index.ts` cares —
  // it already assumes it can be stopped between events.
  //
  // `service_worker` is dropped rather than left beside `scripts`. Carrying
  // both is the right answer for one shared manifest, and from Firefox 121 the
  // event page starts anyway; but this is a separate package, so there is no
  // reason to keep a key the browser it is built for will only warn about.
  firefox.background = { scripts: ["background.js"], type: "module" };

  // Chrome does not know this key and says so in chrome://extensions, which is
  // the other half of why there are two packages.
  firefox.browser_specific_settings = {
    gecko: { id: GECKO_ID, strict_min_version: STRICT_MIN_VERSION },
  };

  return firefox;
}
