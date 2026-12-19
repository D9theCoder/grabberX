/** Whether something covers the whole app, such as the viewer. The screens under it must not change meanwhile. */
import { useEffect, useSyncExternalStore } from "react";

let open = 0;
const listeners = new Set<() => void>();

function change(by: number) {
  open += by;
  for (const listener of listeners) listener();
}

/** For what covers the app, for as long as it is mounted. */
export function useCoversApp(): void {
  useEffect(() => {
    change(1);
    return () => change(-1);
  }, []);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useAppCovered = (): boolean => useSyncExternalStore(subscribe, () => open > 0);
