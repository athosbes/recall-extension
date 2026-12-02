import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMORY_CHANGED_MESSAGE, notifyMemoryChanged, onMemoryChanged } from "./events";

describe("onMemoryChanged", () => {
  it("notifies the context that made the change", () => {
    // A BroadcastChannel does not deliver to the sender, so without an explicit
    // local dispatch the view that saved a resource never refreshes itself.
    const listener = vi.fn();
    const unsubscribe = onMemoryChanged(listener);

    notifyMemoryChanged();
    expect(listener).toHaveBeenCalledTimes(1);

    notifyMemoryChanged();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    notifyMemoryChanged();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps notifying the others when one listener throws", () => {
    const failing = vi.fn(() => {
      throw new Error("boom");
    });
    const healthy = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const unsubscribeFailing = onMemoryChanged(failing);
    const unsubscribeHealthy = onMemoryChanged(healthy);

    expect(() => notifyMemoryChanged()).not.toThrow();
    expect(healthy).toHaveBeenCalledTimes(1);

    unsubscribeFailing();
    unsubscribeHealthy();
    error.mockRestore();
  });

  it("survives a listener unsubscribing during dispatch", () => {
    const second = vi.fn();
    const unsubscribeSecond = onMemoryChanged(() => second());
    const unsubscribeFirst = onMemoryChanged(() => unsubscribeSecond());

    expect(() => notifyMemoryChanged()).not.toThrow();
    unsubscribeFirst();
    unsubscribeSecond();
  });
});

describe("notifyMemoryChanged", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts the service worker, which a channel message cannot do", () => {
    // MV3 unloads the worker after about thirty seconds idle, and a
    // BroadcastChannel message does not bring it back — so the toolbar badge
    // kept the answer it had before the save that just happened.
    const sendMessage = vi.fn(() => Promise.resolve());
    vi.stubGlobal("chrome", { runtime: { id: "recall-test", sendMessage } });

    notifyMemoryChanged();

    expect(sendMessage).toHaveBeenCalledWith({ type: MEMORY_CHANGED_MESSAGE });
  });

  it("treats no receiver as the ordinary case", () => {
    // sendMessage rejects when nothing is listening, which is what happens in
    // the worker itself and on an extension page with no listener. Neither is
    // a fault, and neither may take the local dispatch down with it.
    const sendMessage = vi.fn(() => Promise.reject(new Error("no receiving end")));
    vi.stubGlobal("chrome", { runtime: { id: "recall-test", sendMessage } });

    const listener = vi.fn();
    const unsubscribe = onMemoryChanged(listener);

    expect(() => notifyMemoryChanged()).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("stays silent where there is no extension at all", () => {
    // The dashboard runs under vitest and in a plain page during development;
    // reaching for chrome.runtime there must not throw.
    vi.stubGlobal("chrome", undefined);

    expect(() => notifyMemoryChanged()).not.toThrow();
  });
});
