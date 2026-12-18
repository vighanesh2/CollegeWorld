"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

/**
 * Client-only value that is null on the server and during the first paint
 * hydration pass, then resolves once on the client without an effect.
 */
export function useClientValue<T>(getValue: () => T): T | null {
  const valueRef = useRef<T | null>(null);
  const getSnapshot = useCallback(() => {
    if (valueRef.current === null) {
      valueRef.current = getValue();
    }
    return valueRef.current;
  }, [getValue]);

  return useSyncExternalStore(emptySubscribe, getSnapshot, () => null);
}
