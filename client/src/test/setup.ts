// jsdom has no IndexedDB, so the storage tests run against an in-memory
// implementation with the same semantics (including versionchange upgrades).
import "fake-indexeddb/auto";

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Unmounting between cases, so a component test cannot read a tree the previous
// one left on the document.
afterEach(cleanup);

// What jsdom does not implement, and Radix calls unconditionally.
//
// These are not conveniences. Radix's Select measures and captures the pointer
// when its trigger is pressed, and jsdom throws on the methods it uses rather
// than returning a dull answer — so without them the filters in LibraryView
// cannot be opened under test at all, which is most of what a component test of
// that view is for. Each one is the inert version of what a browser does, and
// `??=` leaves a real implementation alone wherever jsdom grows one.
const element = globalThis.Element?.prototype as
  | (Element & {
      hasPointerCapture?: (pointerId: number) => boolean;
      setPointerCapture?: (pointerId: number) => void;
      releasePointerCapture?: (pointerId: number) => void;
      scrollIntoView?: () => void;
    })
  | undefined;

if (element) {
  element.hasPointerCapture ??= () => false;
  element.setPointerCapture ??= () => {};
  element.releasePointerCapture ??= () => {};
  element.scrollIntoView ??= () => {};
}

// Radix's popovers observe their trigger's size to position themselves.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom's Blob has no `text()`, and the restore path reads the file the user
// chose with exactly that. Backed by FileReader, which jsdom does implement, so
// this decodes the same bytes rather than pretending to.
if (globalThis.Blob && !Blob.prototype.text) {
  Blob.prototype.text = function text(this: Blob) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("Could not read the blob."));
      reader.readAsText(this);
    });
  };
}
