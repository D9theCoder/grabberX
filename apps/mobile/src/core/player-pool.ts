/**
 * Video players made, and filled, before they are needed: making one and fetching the first moment of a video is
 * most of what opening a video waits for. Apart from the players themselves, so it can be tested.
 */
export interface Pooled<S> {
  replaceAsync: (source: S) => Promise<void>;
  release: () => void;
}

export interface PlayerPool<S, P> {
  /** Starts loading `source` in a player nobody is showing. */
  preload: (source: S) => void;
  /** A player for `source`, with whatever it has loaded already. It is the caller's until given back. */
  take: (source: S) => P;
  /** For a player that has been on screen. It is released, not reused: the view it drew on is gone. */
  give: (player: P) => void;
  /** Releases the ones waiting. */
  drain: () => void;
}

export function createPlayerPool<S extends { uri: string }, P extends Pooled<S>>(
  create: () => P,
  {
    spares,
    later,
    before,
  }: {
    spares: number;
    later: (task: () => void) => void;
    /** Readies a player for `source` just before it loads it. */
    before?: (player: P, source: S) => void;
  },
): PlayerPool<S, P> {
  // Longest unwanted first. `uri` is null while a player has nothing loaded.
  let waiting: { player: P; uri: string | null }[] = [];
  let drains = 0;

  /** The one that has `source`, else an empty one, else the longest unwanted when there is no room for another. */
  function pick(source: S) {
    let at = waiting.findIndex((slot) => slot.uri === source.uri);
    if (at < 0) at = waiting.findIndex((slot) => slot.uri === null);
    if (at < 0 && waiting.length >= spares) at = 0;
    const slot = at < 0 ? { player: create(), uri: null as string | null } : waiting.splice(at, 1)[0]!;
    if (slot.uri !== source.uri) {
      slot.uri = source.uri;
      before?.(slot.player, source);
      slot.player.replaceAsync(source).catch(() => {
        if (slot.uri === source.uri) slot.uri = null;
      });
    }
    return slot;
  }

  return {
    preload(source) {
      waiting.push(pick(source));
    },
    take: (source) => pick(source).player,
    give(player) {
      player.release();
      const before = drains;
      // Not at once: the screen the player has just left is still animating.
      later(() => {
        if (before !== drains || waiting.length >= spares || waiting.some((slot) => slot.uri === null)) return;
        waiting.push({ player: create(), uri: null });
      });
    },
    drain() {
      drains += 1;
      for (const slot of waiting) slot.player.release();
      waiting = [];
    },
  };
}
