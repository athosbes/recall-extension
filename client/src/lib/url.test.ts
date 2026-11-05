import { describe, expect, it } from "vitest";
import { domainOf, normalizeUrl, safeHttpUrl, safeImageDataUrl } from "./url";

describe("normalizeUrl", () => {
  it("collapses links that open the same page", () => {
    const canonical = normalizeUrl("https://example.com/article");
    expect(normalizeUrl("https://www.example.com/article")).toBe(canonical);
    expect(normalizeUrl("https://EXAMPLE.com/article")).toBe(canonical);
    expect(normalizeUrl("https://example.com/article/")).toBe(canonical);
    expect(normalizeUrl("https://example.com/article#section-2")).toBe(canonical);
    expect(normalizeUrl("https://example.com:443/article")).toBe(canonical);
  });

  // The key decides which saved record a capture writes on top of, so a page
  // served over http:// must not land on the https:// entry for the same path:
  // whoever is on the network path chooses what the http:// page says.
  it("keeps the scheme, so a plaintext page cannot merge onto an HTTPS entry", () => {
    expect(normalizeUrl("https://example.com/article")).toBe("https://example.com/article");
    expect(normalizeUrl("http://example.com/article")).toBe("http://example.com/article");
    expect(normalizeUrl("http://example.com/article")).not.toBe(normalizeUrl("https://example.com/article"));
  });

  it("drops parameters that identify the visitor", () => {
    expect(normalizeUrl("https://example.com/a?utm_source=twitter&utm_medium=social")).toBe(
      "https://example.com/a",
    );
    expect(normalizeUrl("https://example.com/a?fbclid=xyz&gclid=abc")).toBe("https://example.com/a");
    expect(normalizeUrl("https://example.com/a?id=7&utm_campaign=x")).toBe("https://example.com/a?id=7");
  });

  // These three were treated as tracking. They are not: each one can select
  // which page you get, and dropping them merged distinct pages into one
  // record — the same widening the scheme used to cause.
  it("keeps parameters that select content", () => {
    expect(normalizeUrl("https://example.com/search?q=recall")).toBe("https://example.com/search?q=recall");
    expect(normalizeUrl("https://example.com/a?ref=docs")).toBe("https://example.com/a?ref=docs");
    expect(normalizeUrl("https://example.com/a?source=chatgpt")).toBe("https://example.com/a?source=chatgpt");
    expect(normalizeUrl("https://example.com/a?si=xyz")).toBe("https://example.com/a?si=xyz");
    expect(normalizeUrl("https://example.com/a?ref=docs")).not.toBe(normalizeUrl("https://example.com/a"));
  });

  it("orders parameters so their order does not create a second entry", () => {
    expect(normalizeUrl("https://example.com/a?b=2&a=1")).toBe(normalizeUrl("https://example.com/a?a=1&b=2"));
  });

  it("keeps distinct pages distinct", () => {
    expect(normalizeUrl("https://example.com/a")).not.toBe(normalizeUrl("https://example.com/b"));
    expect(normalizeUrl("https://example.com/")).toBe("https://example.com/");
  });

  it("returns an empty key for anything it cannot key on", () => {
    expect(normalizeUrl("chrome://extensions")).toBe("");
    expect(normalizeUrl("about:blank")).toBe("");
    expect(normalizeUrl("not a url")).toBe("");
    expect(normalizeUrl(undefined)).toBe("");
    expect(normalizeUrl("")).toBe("");
  });
});

describe("safeImageDataUrl", () => {
  it("passes a base64 image we could have produced", () => {
    const crop = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
    expect(safeImageDataUrl(crop)).toBe(crop);
    expect(safeImageDataUrl("data:image/jpeg;base64,/9j/4AAQSkZJRg")).toBeTruthy();
    expect(safeImageDataUrl("data:image/webp;base64,UklGRg")).toBeTruthy();
  });

  // The finding: a screenshot field holding a remote URL makes the library
  // issue that request on render, one per record, from the extension's context.
  it("refuses anything that would reach the network", () => {
    expect(safeImageDataUrl("https://evil.example/beacon.png?id=victim")).toBeUndefined();
    expect(safeImageDataUrl("http://evil.example/b.png")).toBeUndefined();
    expect(safeImageDataUrl("//evil.example/b.png")).toBeUndefined();
    expect(safeImageDataUrl("blob:chrome-extension://abc/123")).toBeUndefined();
  });

  it("refuses data URLs that are not a plain raster image", () => {
    // SVG is an image that can carry script.
    expect(safeImageDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBeUndefined();
    expect(safeImageDataUrl("data:text/html;base64,PHNjcmlwdD4=")).toBeUndefined();
    expect(safeImageDataUrl("data:image/png,notbase64")).toBeUndefined();
    // No smuggling a second payload after the image.
    expect(safeImageDataUrl("data:image/png;base64,aaa,data:text/html;base64,bbb")).toBeUndefined();
  });

  it("refuses what is not a string at all", () => {
    expect(safeImageDataUrl("")).toBeUndefined();
    expect(safeImageDataUrl(undefined)).toBeUndefined();
    expect(safeImageDataUrl(null)).toBeUndefined();
  });
});

describe("domainOf", () => {
  it("strips the scheme and www", () => {
    expect(domainOf("https://www.example.com/a/b")).toBe("example.com");
    expect(domainOf("garbage")).toBe("");
  });
});

describe("safeHttpUrl", () => {
  it("passes web addresses through", () => {
    expect(safeHttpUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHttpUrl("http://example.com/")).toBe("http://example.com/");
  });

  it("refuses every scheme we will not navigate to", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl("JavaScript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(safeHttpUrl("file:///C:/Windows/win.ini")).toBeUndefined();
    expect(safeHttpUrl("chrome://settings")).toBeUndefined();
    expect(safeHttpUrl("search-ms:query=secret")).toBeUndefined();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeUndefined();
  });

  it("refuses what is not a URL at all", () => {
    expect(safeHttpUrl("not a url")).toBeUndefined();
    expect(safeHttpUrl("")).toBeUndefined();
    expect(safeHttpUrl(undefined)).toBeUndefined();
    expect(safeHttpUrl(null)).toBeUndefined();
  });
});
