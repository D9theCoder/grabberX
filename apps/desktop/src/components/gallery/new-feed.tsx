"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { markAllSeenAction, markPostsSeenAction, newPostsAction, undoAllSeenAction } from "@/app/library/gallery-actions";
import { useFavorites, useGalleryMeta, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { favoriteSections, fileIdOf, tilesOfGroups, timeSections } from "@grabberx/shared/gallery/sections";
import type { GridTile } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import { ROW_HEIGHT } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";
import type { NewPosts } from "@/server/gallery-media";

const SAVE_MS = 800;

/** Two pages of posts as one, account by account. */
export function joinGroups(before: readonly FavoriteGroup[], more: readonly FavoriteGroup[]): FavoriteGroup[] {
  const joined = new Map(before.map((group) => [group.account, group]));
  for (const group of more) {
    const own = joined.get(group.account);
    if (!own) {
      joined.set(group.account, group);
      continue;
    }
    const here = new Set(own.items.map((item) => item.path));
    joined.set(group.account, {
      ...own,
      items: [...own.items, ...group.items.filter((item) => !here.has(item.path))],
      meta: { dimensions: { ...own.meta.dimensions, ...group.meta.dimensions }, durations: { ...own.meta.durations, ...group.meta.durations } },
      resume: { ...own.resume, ...group.resume },
    });
  }
  return [...joined.values()];
}

/** Saves which posts were seen, some at a time, and what is left when the page goes. */
export function useSeenPosts() {
  const waiting = useRef(new Map<string, Set<string>>());
  const timer = useRef<number | undefined>(undefined);
  const send = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    const seen = [...waiting.current].map(([account, keys]) => ({ account, keys: [...keys] }));
    waiting.current = new Map();
    if (seen.length === 0) return Promise.resolve();
    // One that failed is new again next time, which loses nothing.
    return markPostsSeenAction(seen).then(() => {}, () => {});
  }, []);
  const see = useCallback(
    (posts: readonly { account: string; keys: readonly string[] }[]) => {
      for (const { account, keys } of posts) {
        const own = waiting.current.get(account) ?? new Set();
        for (const key of keys) own.add(key);
        waiting.current.set(account, own);
      }
      timer.current ??= window.setTimeout(() => void send(), SAVE_MS);
    },
    [send],
  );
  useEffect(() => {
    const leave = () => void send();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [send]);
  return { see, send };
}

/**
 * What came in since it was last seen, from every account in one stream. A post counts as seen once it was scrolled past or
 * opened. It stays where it is until the page is opened again, which then begins with the first post not seen yet.
 */
export function NewFeed({ first, grouped, now }: { first: NewPosts; grouped?: boolean; now: number }) {
  // Kept from the first render on: what the server lists later leaves out what was just seen.
  const [groups, setGroups] = useState(first.groups);
  const [starred, setStarred] = useState(first.favorites);
  const [next, setNext] = useState(first.next);
  const [arranged, setArranged] = useState<"date" | "account">("date");
  const [size, , stepSize] = useThumbSize();
  const [seenCount, setSeenCount] = useState(0);
  const [cleared, setCleared] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const loading = useRef(false);
  const { see, send } = useSeenPosts();

  const onSeen = useCallback(
    (tiles: GridTile[]) => {
      setSeenCount((count) => count + tiles.length);
      see(tiles.map(({ account, post }) => ({ account, keys: [post.key] })));
    },
    [see],
  );

  const more = useCallback(() => {
    if (next === null || loading.current) return;
    loading.current = true;
    void newPostsAction(next)
      .catch(() => null)
      .then((page) => {
        loading.current = false;
        if (!page) return setProblem("More posts couldn't be read. Scroll again to retry.");
        setProblem("");
        setGroups((before) => joinGroups(before, page.groups));
        setStarred((before) => [...before, ...page.favorites]);
        setNext(page.next);
      });
  }, [next]);

  async function markAll() {
    setProblem("");
    await send();
    const at = await markAllSeenAction().catch(() => null);
    if (at === null) return setProblem("The posts couldn't be marked as seen.");
    setCleared(at);
  }

  async function undoAll() {
    if (cleared === null) return;
    const undone = await undoAllSeenAction(cleared).catch(() => false);
    if (!undone) return setProblem("That can't be undone any more.");
    setCleared(null);
  }

  const { favorites, setFavorite, problem: favoriteProblem } = useFavorites(useMemo(() => new Set(starred), [starred]));
  const resumeBase = useMemo(
    () => Object.fromEntries(groups.flatMap(({ account, resume }) => Object.entries(resume).map(([path, point]) => [fileIdOf(account, path), point]))),
    [groups],
  );
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(useMemo(() => groups.map(({ account, meta }) => ({ account, meta })), [groups]));
  const sections = useMemo(() => {
    const tiles = tilesOfGroups(groups);
    return arranged === "date" ? timeSections(tiles, now, grouped) : favoriteSections(groups, new Set(tiles.map(({ account, post }) => fileIdOf(account, post.key))), grouped);
  }, [groups, arranged, now, grouped]);

  const left = Math.max(0, first.total - seenCount);
  return (
    <>
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="m-0 text-display">New</h1>
          <p role="status" className="m-0 mt-0.5 min-h-[1lh] text-ink-2 tabular-nums">
            {cleared !== null ? (
              <>
                Everything is marked as seen.{" "}
                <button type="button" onClick={() => void undoAll()} className="rounded-sm text-link hover:underline">
                  Undo
                </button>
              </>
            ) : first.total === 0 ? (
              "You have seen everything."
            ) : (
              `${formatCount(left)} new ${left === 1 ? "post" : "posts"} from ${formatCount(first.accounts)} ${first.accounts === 1 ? "account" : "accounts"}`
            )}
          </p>
        </div>
        {first.total > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Arrange by"
              size="sm"
              value={arranged}
              onChange={(value) => setArranged(value as "date" | "account")}
              options={[
                { value: "date", label: "Date" },
                { value: "account", label: "Account" },
              ]}
            />
            <Link href="/new?view=sort" className="rounded-sm px-2 text-link hover:underline">
              Quick sort
            </Link>
            <Button size="sm" disabled={cleared !== null} onClick={() => void markAll()}>
              Mark all seen
            </Button>
          </div>
        ) : null}
      </div>
      <MediaGrid
        viewKey={arranged}
        sections={sections}
        dimensions={dimensions}
        durations={durations}
        resume={resume}
        favorites={favorites}
        rowHeight={ROW_HEIGHT[size]}
        onStepSize={stepSize}
        onFavorite={setFavorite}
        onResume={saveResume}
        onViewingChange={ignore}
        onSeen={onSeen}
        onNearEnd={more}
        named={arranged === "date"}
        notice={problem || favoriteProblem}
        empty={
          <>
            Posts that your updates bring in show up here until you have seen them.{" "}
            <Link href="/library" className="text-link hover:underline">
              Open the library
            </Link>
          </>
        }
        sectionTitle={(section) =>
          arranged === "account" ? (
            <Link href={`/library/${encodeURIComponent(section.id)}`} className="rounded-sm hover:underline">
              {section.title}
            </Link>
          ) : (
            section.title
          )
        }
      />
    </>
  );
}

function ignore() {}
