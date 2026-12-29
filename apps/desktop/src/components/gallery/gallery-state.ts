"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { saveResumeAction, setFavoriteAction } from "@/app/library/gallery-actions";
import { fileIdOf, resumePointFor } from "@grabberx/shared/gallery/sections";
import { FAVORITE_BATCH } from "@grabberx/shared/lib/gallery";
import type { GalleryMeta, ResumePoint, ThumbSize } from "@grabberx/shared/lib/gallery";

export interface PostRef {
  account: string;
  key: string;
}

/**
 * Favorite posts as ids of account and post key: what the server sent, with this page's own toggles on top so
 * a star answers at once and a refresh that is already out of date cannot undo it.
 */
export function useFavorites(base: ReadonlySet<string>) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [problem, setProblem] = useState("");

  const favorites = useMemo(() => {
    const next = new Set(base);
    for (const [id, on] of overrides) {
      if (on) next.add(id);
      else next.delete(id);
    }
    return next;
  }, [base, overrides]);

  const setFavorite = useCallback((refs: readonly PostRef[], on: boolean) => {
    setProblem("");
    setOverrides((current) => {
      const next = new Map(current);
      for (const ref of refs) next.set(fileIdOf(ref.account, ref.key), on);
      return next;
    });
    const byAccount = new Map<string, string[]>();
    for (const ref of refs) {
      let keys = byAccount.get(ref.account);
      if (!keys) byAccount.set(ref.account, (keys = []));
      keys.push(ref.key);
    }
    for (const [account, all] of byAccount) {
      for (let from = 0; from < all.length; from += FAVORITE_BATCH) {
        const keys = all.slice(from, from + FAVORITE_BATCH);
        const revert = (error: string) => {
          setOverrides((current) => {
            const next = new Map(current);
            for (const key of keys) next.delete(fileIdOf(account, key));
            return next;
          });
          setProblem(error);
        };
        setFavoriteAction(account, keys, on).then(
          (result) => {
            if (!result.ok) revert(result.error);
          },
          () => revert("Favorites couldn't be saved."),
        );
      }
    }
  }, []);

  return { favorites, setFavorite, problem };
}

/** `value` as it was when `hold` began, so a list does not move under an open viewer. */
export function useHeld<T>(value: T, hold: boolean): T {
  const [held, setHeld] = useState(value);
  if (!hold && held !== value) setHeld(value);
  return hold ? held : value;
}

/** Resume points keyed by file id, updated at once when the viewer saves one. */
export function useResume(base: Record<string, ResumePoint>) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, ResumePoint | null>>(new Map());

  const resume = useMemo(() => {
    const next = { ...base };
    for (const [id, point] of overrides) {
      if (point) next[id] = point;
      else delete next[id];
    }
    return next;
  }, [base, overrides]);

  const saveResume = useCallback((account: string, path: string, position: number, duration: number) => {
    setOverrides((current) => new Map(current).set(fileIdOf(account, path), resumePointFor(position, duration)));
    void saveResumeAction(account, path, position, duration).catch(() => {});
  }, []);

  return { resume, saveResume };
}

export interface AccountMeta {
  account: string;
  meta: GalleryMeta;
}

function addMeta(target: GalleryMeta, account: string, meta: Partial<GalleryMeta>) {
  for (const [path, size] of Object.entries(meta.dimensions ?? {})) target.dimensions[fileIdOf(account, path)] = size;
  for (const [path, seconds] of Object.entries(meta.durations ?? {})) target.durations[fileIdOf(account, path)] = seconds;
}

/**
 * Sizes and lengths keyed by file id. The page's own are there for the first layout; the sizes the index is
 * still missing are asked for once per account and laid on top.
 */
export function useGalleryMeta(sources: readonly AccountMeta[]): GalleryMeta {
  const [fetched, setFetched] = useState<Record<string, Partial<GalleryMeta>>>({});
  const accounts = JSON.stringify(sources.map((source) => source.account));
  const here = useRef(false);
  /** Asked for already. A page that grows brings new accounts, and only those are asked for. */
  const asked = useRef(new Set<string>());

  useEffect(() => {
    here.current = true;
    const own = asked.current;
    return () => {
      here.current = false;
      own.clear();
    };
  }, []);

  useEffect(() => {
    for (const account of JSON.parse(accounts) as string[]) {
      if (asked.current.has(account)) continue;
      asked.current.add(account);
      const params = new URLSearchParams({ account, all: "1" });
      void fetch(`/api/media/dims?${params.toString()}`)
        .then((response) => (response.ok ? (response.json() as Promise<Partial<GalleryMeta>>) : null))
        .then((body) => {
          if (here.current && body) setFetched((current) => ({ ...current, [account]: body }));
        })
        .catch(() => {});
    }
  }, [accounts]);

  return useMemo(() => {
    const merged: GalleryMeta = { dimensions: {}, durations: {} };
    for (const source of sources) {
      addMeta(merged, source.account, source.meta);
      addMeta(merged, source.account, fetched[source.account] ?? {});
    }
    return merged;
  }, [sources, fetched]);
}

const SIZE_KEY = "grabberx.gallery.thumb-size";
const sizeListeners = new Set<() => void>();
// Blocked site data makes storage throw; the choice then lasts as long as the page.
let memorySize: ThumbSize | null = null;

function readSize(): ThumbSize {
  if (memorySize) return memorySize;
  try {
    const stored = window.localStorage.getItem(SIZE_KEY);
    return stored === "s" || stored === "l" ? stored : "m";
  } catch {
    return "m";
  }
}

function subscribeSize(listener: () => void): () => void {
  sizeListeners.add(listener);
  return () => {
    sizeListeners.delete(listener);
  };
}

function chooseSize(size: ThumbSize) {
  memorySize = size;
  try {
    window.localStorage.setItem(SIZE_KEY, size);
  } catch {
    /* kept in memory */
  }
  for (const listener of sizeListeners) listener();
}

const SIZE_ORDER: ThumbSize[] = ["s", "m", "l"];

/** The chosen tile size, a way to choose it, and one step larger (-1) or smaller (1). */
export function useThumbSize() {
  const size = useSyncExternalStore(subscribeSize, readSize, () => "m" as const);
  const stepSize = useCallback(
    (direction: -1 | 1) => chooseSize(SIZE_ORDER[Math.max(0, Math.min(SIZE_ORDER.length - 1, SIZE_ORDER.indexOf(size) - direction))]!),
    [size],
  );
  return [size, chooseSize, stepSize] as const;
}
