"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { fileIdOf } from "@/components/gallery/sections";
import { FAVORITE_BATCH } from "@/lib/gallery";

const FAILED = "Favorites couldn't be saved. Check that your PC is on.";

// Back restores a screen from the router's cache with the favorites it had then, so each page's data
// remembers how many changes had been saved when it was first shown.
const shownAt = new WeakMap<object, number>();
let saved = 0;

/**
 * Favorite posts as `fileIdOf(account, postKey)`. A phone changes them only while the PC allows it; `change`
 * is undefined until then. `source` is the page's data: new data replaces the favorites held here.
 */
export function usePhoneFavorites(source: object, initial: readonly string[], online = true) {
  const router = useRouter();
  const [state, setState] = useState(() => ({ source, favorites: new Set(initial) }));
  if (state.source !== source) setState({ source, favorites: new Set(initial) });
  const [allowed, setAllowed] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const before = shownAt.get(source);
    if (before === undefined) shownAt.set(source, saved);
    else if (online && before !== saved) router.refresh();
  }, [source, online, router]);

  useEffect(() => {
    if (!online) return;
    fetch("/m/api/favorites", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? (res.json() as Promise<{ canFavorite?: boolean }>) : null))
      .then((body) => setAllowed(body?.canFavorite === true))
      .catch(() => {});
  }, [online]);

  const change = useCallback(async (account: string, keys: readonly string[], on: boolean) => {
    const apply = (set: boolean) =>
      setState((current) => {
        const favorites = new Set(current.favorites);
        for (const key of keys) {
          if (set) favorites.add(fileIdOf(account, key));
          else favorites.delete(fileIdOf(account, key));
        }
        return { ...current, favorites };
      });
    setProblem("");
    apply(on);
    try {
      for (let at = 0; at < keys.length; at += FAVORITE_BATCH) {
        const res = await fetch("/m/api/favorites", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ account, keys: keys.slice(at, at + FAVORITE_BATCH), on }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? FAILED);
        }
        saved += 1;
      }
    } catch (error) {
      apply(!on);
      setProblem(error instanceof Error && !(error instanceof TypeError) ? error.message : FAILED);
    }
  }, []);

  const favorites: ReadonlySet<string> = state.favorites;
  return { favorites, change: allowed ? change : undefined, problem };
}
