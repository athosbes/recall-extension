// Recall — content script.
//
// Injected on demand by the popup or the service worker (there is no static
// content_scripts registration, so nothing runs on pages you never capture).
// Kept dependency-free plain JavaScript so it can be injected as a classic
// script without a bundling step.

(() => {
  // executeScript may run this file again on a tab that already has it.
  if (window.__recallContentScriptLoaded) return;
  window.__recallContentScriptLoaded = true;

  /**
   * A string from the extension's catalogue, in the browser's language.
   *
   * `chrome.i18n` is available to a content script, but `lib/i18n.ts` is not —
   * this file is injected as a classic script with no bundling step, which is
   * the whole reason it is plain JavaScript. The key itself is the fallback:
   * `getMessage` answers with an empty string for a key the loaded locale does
   * not have, and an empty string renders as nothing at all.
   */
  const message = (key) => chrome.i18n?.getMessage(key) || key;

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    switch (request?.type) {
      case "RECALL_PING":
        sendResponse({ ok: true });
        return false;

      case "EXTRACT_PAGE_METADATA":
        // The body comes only when the message asks for it. The setting that
        // decides lives in chrome.storage and is read by the caller, which is
        // what makes "off" mean the text is never read rather than read and
        // thrown away.
        sendResponse(extractMetadata({ includeText: request.includeText === true }));
        return false;

      case "START_AREA_SELECTION":
        startSelection(sendResponse);
        return true; // responds after the user finishes dragging

      default:
        return false;
    }
  });

  function extractMetadata({ includeText }) {
    return {
      title: (document.title || "").trim(),
      url: window.location.href,
      domain: window.location.hostname.replace(/^www\./, ""),
      description: getMetaContent("description") || getMetaContent("og:description") || extractSnippet(),
      selection: (window.getSelection()?.toString() || "").trim().slice(0, 2000),
      type: detectPageType(),
      concepts: extractConcepts(),
      tags: extractTags(),
      pageText: includeText ? extractPageText() : "",
    };
  }

  /**
   * How much of the page is worth keeping, and the number this file cannot
   * import.
   *
   * It is `LIMITS.pageText` in lib/memory.ts, written out again because this is
   * a classic script with no bundling step — the same reason `message` above
   * exists. A unit test holds the two to the same figure, since a cap that
   * disagreed with the one the store enforces would mean a capture whose text
   * is silently cut on the way in.
   */
  const PAGE_TEXT_LIMIT = 20 * 1024;

  /**
   * The page as a person reads it.
   *
   * `innerText` rather than `textContent`: the layout engine leaves out what is
   * hidden, and `<script>`, `<style>` and `<template>` with it — a list of
   * selectors here would always be missing one, and the one it missed would be
   * minified JavaScript stored as if it were prose. The cost is a reflow, paid
   * once, at the moment of a capture the user asked for.
   *
   * `article` then `main` before `body`, which is the same precedence
   * `extractSnippet` uses: on a page that marks neither, the navigation and the
   * footer come along, and that is the honest outcome rather than a guess at
   * which <div> is the content.
   */
  function extractPageText() {
    const container = document.querySelector("article") || document.querySelector("main") || document.body;
    const text = container?.innerText ?? "";
    return (
      text
        // Runs of spaces and tabs collapse; newlines survive, because a paragraph
        // break is the one piece of structure plain text keeps.
        .replace(/[^\S\n]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, PAGE_TEXT_LIMIT)
    );
  }

  // Compared in JavaScript instead of being built into a selector.
  //
  // The selector used to be assembled by interpolation —
  // `meta[name="${name}"], …` — and every caller passes a literal, which is the
  // only reason it was never exploitable. It is still the wrong shape: the day
  // an argument is derived from the page, a quote inside it either breaks the
  // query or widens it to match a tag the page picked. Walking the meta tags
  // has no such edge and keeps the original precedence exactly — first match in
  // document order, whichever of the four attribute spellings it used.
  function getMetaContent(name) {
    const asName = new Set([name, `twitter:${name}`]);
    const asProperty = new Set([name, `og:${name}`]);

    for (const element of document.querySelectorAll("meta")) {
      const attributeName = element.getAttribute("name");
      const attributeProperty = element.getAttribute("property");
      if (
        (attributeName && asName.has(attributeName)) ||
        (attributeProperty && asProperty.has(attributeProperty))
      ) {
        const content = element.getAttribute("content");
        return content ? content.trim() : "";
      }
    }
    return "";
  }

  function extractSnippet() {
    for (const selector of ["article p", "main p", ".content p", "p"]) {
      const element = document.querySelector(selector);
      const text = element?.innerText?.trim();
      if (text && text.length > 40) return `${text.slice(0, 240)}…`;
    }
    return "";
  }

  function detectPageType() {
    const path = window.location.pathname.toLowerCase();
    if (path.endsWith(".pdf")) return "document";

    // Headings and the URL are cheap and far more reliable than scanning the
    // whole page body, which the previous version did on every capture.
    const signals = [
      window.location.hostname,
      path,
      document.title || "",
      document.querySelector("h1")?.innerText || "",
    ]
      .join(" ")
      .toLowerCase();

    if (/\b(docs?|documentation|api|reference|manual|guide)\b/.test(signals)) return "documentation";
    if (/\b(github|gitlab|gist|npm|pypi|snippet|source)\b/.test(signals)) return "script";
    if (/\b(tool|app|generator|converter|calculator|playground|editor)\b/.test(signals)) return "tool";
    return "page";
  }

  function extractConcepts() {
    const headings = [
      document.querySelector("h1"),
      ...Array.from(document.querySelectorAll("h2")).slice(0, 3),
    ];
    return dedupe(
      headings
        .map((element) => element?.innerText?.trim() ?? "")
        .filter((text) => text.length > 2 && text.length < 60),
    ).slice(0, 5);
  }

  function extractTags() {
    const tags = [];
    const keywords = getMetaContent("keywords");
    if (keywords) tags.push(...keywords.split(",").map((keyword) => keyword.trim().toLowerCase()));

    for (const element of Array.from(document.querySelectorAll('meta[property="article:tag"]')).slice(0, 5)) {
      const value = element.getAttribute("content");
      if (value) tags.push(value.trim().toLowerCase());
    }

    const parts = window.location.hostname.replace(/^www\./, "").split(".");
    if (parts.length > 1) tags.push(parts[0]);

    return dedupe(tags.filter((tag) => tag.length > 1 && tag.length < 30)).slice(0, 6);
  }

  function dedupe(values) {
    return Array.from(new Set(values));
  }

  // --- area selection -------------------------------------------------------

  let host = null;

  // This script has its own world, so the page cannot read these variables —
  // but it shares the page's DOM, which is where the overlay has to live. Three
  // things follow from that, and all three used to be unhandled:
  //
  //  1. Geometry is tracked here, from the pointer events, and never read back
  //     out of a node with getBoundingClientRect(). A node in the page's DOM is
  //     a node the page can restyle, and the crop was measured from one.
  //  2. The chrome goes in a closed shadow root, so page selectors and page CSS
  //     do not reach it.
  //  3. The host's own layout is set !important inline — the strongest
  //     author-level declaration there is — so no page rule can move, resize or
  //     hide the thing the user is aiming with.
  //
  // What remains, and cannot be fixed from in here, is that the page can see the
  // host appear and infer that a screenshot is being taken. That is worth far
  // less to an attacker than deciding what the screenshot contains.
  const HOST_STYLE = [
    "position:fixed !important",
    "inset:0 !important",
    "margin:0 !important",
    "padding:0 !important",
    "border:0 !important",
    "display:block !important",
    "visibility:visible !important",
    "opacity:1 !important",
    "transform:none !important",
    "clip-path:none !important",
    "pointer-events:auto !important",
    "z-index:2147483647 !important",
  ].join(";");

  function startSelection(respond) {
    if (host) {
      respond({ success: false, error: message("errorSelectionInProgress") });
      return;
    }

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      respond(result);
    };

    host = document.createElement("div");
    host.style.cssText = HOST_STYLE;
    const root = host.attachShadow({ mode: "closed" });

    const overlay = document.createElement("div");
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.3);cursor:crosshair;";

    const box = document.createElement("div");
    box.style.cssText =
      "position:absolute;border:2px solid #D85A3E;background:rgba(216,90,62,0.1);display:none;";
    overlay.appendChild(box);

    const hint = document.createElement("div");
    hint.textContent = message("selectionHint");
    hint.style.cssText =
      "position:absolute;top:20px;left:50%;transform:translateX(-50%);background:#314239;color:#fff;" +
      "padding:8px 16px;border-radius:20px;font:12px system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,0.2);";
    overlay.appendChild(hint);

    root.appendChild(overlay);
    document.body.appendChild(host);

    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;

    const onMouseMove = (event) => {
      lastX = event.clientX;
      lastY = event.clientY;
      // Only to draw the box. Nothing is ever measured back off it.
      box.style.left = `${Math.min(startX, lastX)}px`;
      box.style.top = `${Math.min(startY, lastY)}px`;
      box.style.width = `${Math.abs(lastX - startX)}px`;
      box.style.height = `${Math.abs(lastY - startY)}px`;
    };

    const onMouseUp = (event) => {
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseup", onMouseUp, true);

      if (event) {
        lastX = event.clientX;
        lastY = event.clientY;
      }

      // Clamped to the viewport, because that is what captureVisibleTab returns
      // and a drag can end outside it.
      const clampX = (value) => Math.max(0, Math.min(value, window.innerWidth));
      const clampY = (value) => Math.max(0, Math.min(value, window.innerHeight));
      const left = clampX(Math.min(startX, lastX));
      const right = clampX(Math.max(startX, lastX));
      const top = clampY(Math.min(startY, lastY));
      const bottom = clampY(Math.max(startY, lastY));

      const area = {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        devicePixelRatio: window.devicePixelRatio || 1,
      };

      // The overlay must be gone before the tab is captured.
      cleanup();

      if (area.width > 5 && area.height > 5) finish({ success: true, area });
      else finish({ success: false, error: message("errorAreaTooSmall") });
    };

    const onMouseDown = (event) => {
      event.preventDefault();
      startX = event.clientX;
      startY = event.clientY;
      lastX = startX;
      lastY = startY;
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.width = "0px";
      box.style.height = "0px";
      box.style.display = "block";
      document.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mouseup", onMouseUp, true);
    };

    const onKeyDown = (event) => {
      if (event.key === "Escape") finish({ success: false, error: message("errorCancelled") });
    };

    function cleanup() {
      host?.remove();
      host = null;
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousemove", onMouseMove, true);
      document.removeEventListener("mouseup", onMouseUp, true);
    }

    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("keydown", onKeyDown, true);
  }
})();
