// A stand-in for sonner, for the tests that assert what the user was told.
//
// Not a mock to avoid awkwardness — sonner works perfectly well in jsdom — but
// because its queue is module state that outlives a test's DOM. `cleanup`
// unmounts the `<Toaster>`, nothing is left to run the removal timer, and the
// toast stays in the store; the next case renders a fresh Toaster and the old
// message reappears in it. A `findByText` then matches the previous case's
// toast immediately and the assertion passes, or fails, for reasons that have
// nothing to do with the code under test. That is a worse failure than no
// coverage, because it is invisible.
//
// So the queue lives here and is emptied between cases. What it renders is the
// text and nothing else: a test using this is asserting that the popup said
// something, never that sonner drew it.

import { useEffect, useState } from "react";

export interface ShownToast {
  kind: "success" | "error" | "info" | "warning" | "message";
  message: string;
}

let shown: ShownToast[] = [];
const subscribers = new Set<() => void>();

function publish(kind: ShownToast["kind"], message: unknown) {
  shown = [...shown, { kind, message: String(message) }];
  for (const notify of [...subscribers]) notify();
}

const noop = () => "";

export const toast = Object.assign((message: unknown) => publish("message", message), {
  success: (message: unknown) => publish("success", message),
  error: (message: unknown) => publish("error", message),
  info: (message: unknown) => publish("info", message),
  warning: (message: unknown) => publish("warning", message),
  message: (message: unknown) => publish("message", message),
  loading: noop,
  custom: noop,
  dismiss: () => void (shown = []),
  promise: noop,
});

export function Toaster(_props: Record<string, unknown>) {
  const [, redraw] = useState(0);

  useEffect(() => {
    const notify = () => redraw((count) => count + 1);
    subscribers.add(notify);
    return () => void subscribers.delete(notify);
  }, []);

  return (
    <ol aria-label="Notifications">
      {shown.map((entry, index) => (
        <li key={`${index}-${entry.message}`} role="status" data-kind={entry.kind}>
          {entry.message}
        </li>
      ))}
    </ol>
  );
}

/** Everything said so far, oldest first. */
export const toastsShown = () => [...shown];

/** Call between cases. The queue is module state, exactly as sonner's is. */
export function resetToasts() {
  shown = [];
  for (const notify of [...subscribers]) notify();
}
