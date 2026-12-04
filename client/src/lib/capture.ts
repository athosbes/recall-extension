import type { PortableResource, ResourceType } from "@/types/memory";
import { plural, t } from "@/lib/i18n";
import { clampText, createId, LIMITS } from "@/lib/memory";
import { api } from "@/lib/platform";
import { domainOf, normalizeUrl } from "@/lib/url";

export interface PageMetadata {
  title: string;
  url: string;
  domain: string;
  description: string;
  selection: string;
  type: ResourceType;
  concepts: string[];
  tags: string[];
  /**
   * The page's readable text, or an empty string.
   *
   * Empty whenever it was not asked for, which is the normal case: the setting
   * is off by default and the request carries the answer, so a page that was
   * not asked is never read. See `readCapturePageText`.
   */
  pageText: string;
}

const RESTRICTED_SCHEMES = [
  "chrome://",
  "chrome-extension://",
  "edge://",
  "about:",
  "devtools://",
  "view-source:",
];

export const canInjectInto = (url: string | undefined): url is string =>
  Boolean(url) && !RESTRICTED_SCHEMES.some((scheme) => url!.startsWith(scheme));

/**
 * Asks the page for its metadata, injecting the content script first if it is
 * not already there. Returns undefined on pages the browser will not let us
 * touch — the caller falls back to what the tab itself reports.
 *
 * `includeText` is the page-text setting, passed down rather than read here:
 * the content script cannot read `chrome.storage`, and whether the body is read
 * at all is a decision that belongs to the capture path that knows whether a
 * person is watching. Default false, so a caller that has not thought about it
 * does not store a page's body by omission.
 */
export async function readPageMetadata(
  tab: chrome.tabs.Tab,
  { includeText = false }: { includeText?: boolean } = {},
): Promise<PageMetadata | undefined> {
  if (tab.id === undefined || !canInjectInto(tab.url)) return undefined;
  const request = { type: "EXTRACT_PAGE_METADATA", includeText };

  try {
    return (await api.tabs.sendMessage(tab.id, request)) as PageMetadata;
  } catch {
    try {
      await api.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      return (await api.tabs.sendMessage(tab.id, request)) as PageMetadata;
    } catch {
      return undefined;
    }
  }
}

/**
 * Builds a complete resource from a tab and whatever the page told us.
 *
 * Every string with `metadata` behind it is page-controlled, so each one is cut to
 * the same length the import path enforces. The import caps existed already;
 * this path had none, which left `description` unbounded — a page could write a
 * megabyte of chosen vocabulary into a record and from there into the subject
 * corpus. A title or a description long enough to hit these caps is not a
 * title or a description.
 *
 * The draft is marked unreviewed. Whoever shows it to the user flips that; a
 * path that forgets then errs towards treating page text as page text, which
 * is the direction that costs nothing.
 */
export function buildResourceDraft(
  tab: chrome.tabs.Tab,
  metadata: PageMetadata | undefined,
): PortableResource {
  const now = new Date().toISOString();
  const url = metadata?.url || tab.url || "";
  const domain = metadata?.domain || domainOf(url);
  const title = clampText(metadata?.title || tab.title || url || "Untitled", LIMITS.name);

  const pageTags = (metadata?.tags ?? []).slice(0, LIMITS.entries).map((tag) => clampText(tag, LIMITS.entry));
  const tags = pageTags.length ? pageTags : domain ? [domain.split(".")[0]] : [];
  const selection = metadata?.selection ? clampText(metadata.selection, LIMITS.description) : "";

  return {
    id: createId("res"),
    name: title,
    type: metadata?.type ?? "page",
    url: url || undefined,
    normalizedUrl: normalizeUrl(url),
    description: clampText(metadata?.description || title, LIMITS.description),
    whenToRemember: [],
    concepts: (metadata?.concepts ?? [])
      .slice(0, LIMITS.entries)
      .map((concept) => clampText(concept, LIMITS.entry)),
    tags,
    collectionIds: [],
    notes: selection ? `Selected text: "${selection}"` : "",
    reviewed: false,
    // Present only when the caller asked the page for it, and cut to the same
    // ceiling the store enforces — the content script caps it too, so this is
    // the second of two, not the only one.
    pageText: metadata?.pageText ? clampText(metadata.pageText, LIMITS.pageText) : undefined,
    source: {
      title,
      url,
      domain,
      selection: selection || undefined,
      savedAt: now,
    },
    createdAt: now,
    updatedAt: now,
    viewCount: 0,
  };
}

/**
 * The cue field, between the array it is stored as and the text it is typed in.
 *
 * One cue per line, which is the only mapping that survives a round trip: a
 * comma-separated box would turn "when I set up Postgres, properly" into two
 * cues and never give it back. The capture form offers one line and the edit
 * dialog a box, and both go through here so they cannot disagree about what a
 * blank line means.
 */
export function parseCues(text: string): string[] {
  return text
    .split("\n")
    .map((line) => clampText(line.trim(), LIMITS.entry))
    .filter(Boolean)
    .slice(0, LIMITS.entries);
}

export function formatCues(cues: string[]): string {
  return cues.join("\n");
}

/** "3 days ago" style label for a timestamp. */
export function relativeTime(iso: string): string {
  const elapsed = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(elapsed)) return t("timeRecently");

  const minutes = Math.round(elapsed / 60000);
  if (minutes < 1) return t("timeJustNow");
  if (minutes < 60) return plural(minutes, "timeMinutesOne", "timeMinutesMany");

  const hours = Math.round(minutes / 60);
  if (hours < 24) return plural(hours, "timeHoursOne", "timeHoursMany");

  const days = Math.round(hours / 24);
  if (days < 30) return plural(days, "timeDaysOne", "timeDaysMany");

  const months = Math.round(days / 30);
  if (months < 12) return plural(months, "timeMonthsOne", "timeMonthsMany");

  return plural(Math.round(months / 12), "timeYearsOne", "timeYearsMany");
}

/** Downloads a JSON payload as a file. */
export function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Revoking immediately can cancel the download in some builds.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
