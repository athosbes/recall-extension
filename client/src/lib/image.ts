// The two shapes an image takes in Recall, and the conversions between them.
//
// A screenshot is *produced* as a base64 data URL — that is what
// `captureVisibleTab` and a canvas hand back, and the only thing a JSON backup
// can carry — and it is *stored* as bytes. Base64 costs a third of its own size
// again on a field that is already the largest in the library, and the sink is
// an <img> fed from an object URL, which wants bytes anyway.
//
// Blob is the obvious carrier for both and is not usable here: `fake-indexeddb`,
// which every storage test in this repository runs against, returns `{}` for a
// stored Blob. Bytes plus the type survive both that and the real engine.

import { safeImageDataUrl } from "@/lib/url";

/** An image as the store holds it. */
export interface StoredImage {
  bytes: Uint8Array;
  type: string;
}

/**
 * The types we are willing to store, which are the types `safeImageDataUrl`
 * accepts. SVG is not among them — it can carry script.
 */
const STORED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/** Decodes a data URL we would accept, or nothing. */
export function dataUrlToImage(dataUrl: string | undefined | null): StoredImage | undefined {
  const safe = safeImageDataUrl(dataUrl);
  if (!safe) return undefined;

  const type = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(safe)?.[1];
  if (!type || !STORED_IMAGE_TYPES.has(type)) return undefined;

  try {
    const binary = atob(safe.slice(safe.indexOf(",") + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { bytes, type };
  } catch {
    // Base64 that passes the pattern can still fail to decode — a length that
    // is not a multiple of four, for instance. One screenshot is not worth
    // failing the operation that carried it.
    return undefined;
  }
}

/** Re-encodes a stored image for a backup file. */
export function imageToDataUrl(image: StoredImage): string {
  let binary = "";
  // In chunks: `String.fromCharCode(...bytes)` on a megabyte exceeds the
  // argument limit and throws.
  for (let i = 0; i < image.bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...image.bytes.subarray(i, i + 0x8000));
  }
  return `data:${image.type};base64,${btoa(binary)}`;
}

/**
 * Validates a row read back out of the screenshot store.
 *
 * `ArrayBuffer.isView` rather than `instanceof Uint8Array`: a value that has
 * been through a structured clone can arrive from another realm, where the
 * identity check fails although the bytes are intact. The type is checked
 * against the allow-list because this is the value that reaches an <img>.
 */
export function asStoredImage(value: unknown): StoredImage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as { bytes?: unknown; type?: unknown };
  if (!ArrayBuffer.isView(row.bytes) || typeof row.type !== "string") return undefined;
  if (!STORED_IMAGE_TYPES.has(row.type)) return undefined;

  const view = row.bytes as ArrayBufferView;
  return {
    bytes: new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
    type: row.type,
  };
}

/**
 * A URL for an <img>. The caller owns it and must revoke it: an object URL
 * holds its blob alive for the lifetime of the document otherwise, which on a
 * library view that scrolls is every screenshot the user has ever taken.
 */
export function imageObjectUrl(image: StoredImage): string {
  return URL.createObjectURL(new Blob([image.bytes as BlobPart], { type: image.type }));
}
