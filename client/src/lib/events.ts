// Cross-context notification that stored memory changed.
//
// The popup, the dashboard tab and the background service worker are three
// separate JavaScript contexts over one IndexedDB database. A DOM event only
// reaches its own document, so saving from the popup used to leave an open
// dashboard stale and would throw outright inside the worker.

import { api } from "@/lib/platform";

const CHANNEL_NAME = "recall-memory";

/**
 * The runtime message that starts the service worker. See `wakeServiceWorker`.
 */
export const MEMORY_CHANGED_MESSAGE = "recall-memory-changed";

const listeners = new Set<() => void>();

let channel: BroadcastChannel | undefined;
let subscribed = false;

function getChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel === "undefined") return undefined;
  if (!channel) channel = new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

function emit() {
  // Copied first so a listener that unsubscribes during dispatch is safe.
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (error) {
      console.error("[Recall] A memory-changed listener failed:", error);
    }
  }
}

/**
 * Starts the service worker, which a channel message cannot do.
 *
 * A BroadcastChannel only reaches contexts that are already running, and under
 * MV3 the worker usually is not: it is unloaded after about thirty seconds
 * idle. So a save from the popup reached every open dashboard and nothing else,
 * and the toolbar badge went on claiming the page was not in the library until
 * the next navigation — which is precisely the moment the badge is read.
 *
 * A runtime message does start it. Nothing waits for a reply, and no receiver
 * is the ordinary outcome rather than a fault: `sendMessage` rejects when
 * nothing is listening, which is the case in the worker itself and on any
 * extension page that registers no listener.
 */
function wakeServiceWorker() {
  if (!api.runtime?.id) return;
  try {
    void api.runtime.sendMessage({ type: MEMORY_CHANGED_MESSAGE })?.catch(() => {});
  } catch {
    // Thrown synchronously once the extension context is gone.
  }
}

export function notifyMemoryChanged() {
  // A BroadcastChannel deliberately does not deliver a message back to the
  // object that posted it, so the context that made the change has to be told
  // separately — otherwise the view you are looking at never updates.
  getChannel()?.postMessage({ type: "memory-changed", at: Date.now() });
  wakeServiceWorker();
  emit();
}

/** Subscribes to changes from any context. Returns an unsubscribe function. */
export function onMemoryChanged(listener: () => void): () => void {
  listeners.add(listener);

  const target = getChannel();
  if (target && !subscribed) {
    subscribed = true;
    target.addEventListener("message", emit);
  }

  return () => listeners.delete(listener);
}
