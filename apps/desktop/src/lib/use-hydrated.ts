import { useSyncExternalStore } from "react";

const never = () => () => {};

/** False on the server and while hydrating, so what only the browser knows can't make the two differ. */
export const useHydrated = (): boolean => useSyncExternalStore(never, () => true, () => false);
