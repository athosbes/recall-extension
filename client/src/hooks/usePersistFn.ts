import { useRef } from "react";

/**
 * Any function at all, as a constraint.
 *
 * `never[]` rather than `unknown[]`: parameters are contravariant, so a handler
 * that takes a KeyboardEvent is not assignable to one taking `unknown`, and the
 * constraint would reject every caller this hook has. `never` is assignable to
 * each of them, which is what makes it the honest spelling of "we do not look
 * at the arguments".
 */
type AnyFunction = (...args: never[]) => unknown;

/**
 * usePersistFn instead of useCallback to reduce cognitive load
 */
export function usePersistFn<T extends AnyFunction>(fn: T) {
  const fnRef = useRef<T>(fn);
  fnRef.current = fn;

  const persistFn = useRef<T>(null);
  if (!persistFn.current) {
    persistFn.current = function (this: unknown, ...args: Parameters<T>) {
      return fnRef.current!.apply(this, args);
    } as T;
  }

  return persistFn.current!;
}
