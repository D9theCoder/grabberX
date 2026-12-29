/**
 * Does `run` once the app has nothing else to do, `ms` from now at the earliest. The answer calls it off, at any time: React Native
 * crashes when it is asked to cancel something it never handed out, a 0 for "not yet" included.
 */
export function whenIdle(ms: number, run: () => void): () => void {
  let idle: ReturnType<typeof requestIdleCallback> | null = null;
  const timer = setTimeout(() => (idle = requestIdleCallback(run)), ms);
  return () => {
    clearTimeout(timer);
    if (idle !== null) cancelIdleCallback(idle);
  };
}
