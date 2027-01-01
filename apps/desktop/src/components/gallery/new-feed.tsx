"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { markAllSeenAction, markPostsSeenAction, newPostsAction, undoAllSeenAction } from "@/app/library/gallery-actions";
import { useFavorites, useGalleryMeta, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import type { PostRef } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { PageBar } from "@/components/page-bar";
import { Button, LinkButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Segmented } from "@/components/ui/segmented";
import { useTasks } from "@/components/use-tasks";
import { favoriteSections, fileIdOf, tilesOfGroups, timeSections } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import { ROW_HEIGHT, toPosts } from "@grabberx/shared/lib/gallery";
import { newerPosts } from "@/lib/new-posts";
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
function useSeenPosts() {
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

interface NewFeedProps {
  first: NewPosts;
  grouped?: boolean;
  now: number;
}

/** A run that ended may have brought posts. The page keeps its own until they are asked for (`NewFeed`). */
function useReadAfterRuns() {
  const router = useRouter();
  const going = useTasks().length;
  const before = useRef(0);
  useEffect(() => {
    if (going < before.current) startTransition(() => router.refresh());
    before.current = going;
  }, [going, router]);
}

/**
 * What came in and nobody saw yet, from every account in one stream. A post counts as seen once it was opened in the viewer,
 * became a favorite or was marked as seen; scrolling past it says nothing. It stays where it is until the page is opened
 * again, which then lists only what is still new.
 */
export function NewFeed({ first, ...rest }: NewFeedProps) {
  useReadAfterRuns();
  // Kept from the first render on: what the server lists later leaves out what was just seen. An empty page has nothing to keep.
  const [kept, setKept] = useState(first);
  const [shown, setShown] = useState(0);
  if (kept.total === 0 && first.total > 0) setKept(first);
  function showNewer() {
    setKept(first);
    setShown(shown + 1);
    window.scrollTo(0, 0);
  }
  return <Feed key={kept.total === 0 ? "empty" : shown} first={kept} newer={newerPosts(kept, first)} onShowNewer={showNewer} {...rest} />;
}

function Feed({ first, grouped, now, newer, onShowNewer }: NewFeedProps & { newer: number; onShowNewer: () => void }) {
  const [groups, setGroups] = useState(first.groups);
  const [starred, setStarred] = useState(first.favorites);
  const [next, setNext] = useState(first.next);
  const [arranged, setArranged] = useState<"date" | "account">("date");
  const [size, , stepSize] = useThumbSize();
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [cleared, setCleared] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const loading = useRef(false);
  const { see, send } = useSeenPosts();

  const markSeen = useCallback(
    (posts: readonly PostRef[]) => {
      setSeen((before) => {
        const ids = posts.map(({ account, key }) => fileIdOf(account, key)).filter((id) => !before.has(id));
        return ids.length === 0 ? before : new Set([...before, ...ids]);
      });
      see(posts.map(({ account, key }) => ({ account, keys: [key] })));
    },
    [see],
  );
  const onViewed = useCallback((post: PostRef) => markSeen([post]), [markSeen]);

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
    if (!undone) return setProblem("That can't be undone anymore.");
    setCleared(null);
  }

  const { favorites, setFavorite, problem: favoriteProblem } = useFavorites(useMemo(() => new Set(starred), [starred]));
  function onFavorite(posts: PostRef[], on: boolean) {
    setFavorite(posts, on);
    if (on) markSeen(posts);
  }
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

  const left = Math.max(0, first.total - seen.size);
  // Before the last page is here, nobody knows which accounts have more to come.
  const accounts = next === null ? groups.filter(({ account, site, items }) => toPosts(items, site).some(({ key }) => !seen.has(fileIdOf(account, key)))).length : first.accounts;
  return (
    <>
      {first.total > 0 ? (
        <PageBar
          start={
            newer > 0 ? (
              <Button variant="primary" onClick={onShowNewer}>
                Show {formatCount(newer)} newer {newer === 1 ? "post" : "posts"}
              </Button>
            ) : undefined
          }
        >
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
          <Button disabled={cleared !== null || left === 0} onClick={() => void markAll()}>
            Mark all seen
          </Button>
        </PageBar>
      ) : null}
      <div>
        <h1 className="m-0 text-display">New</h1>
        <p role="status" className="m-0 mt-0.5 min-h-[1lh] text-ink-2 tabular-nums">
          {cleared !== null ? (
            <>
              Everything is marked as seen.{" "}
              <button type="button" onClick={() => void undoAll()} className="rounded-sm text-link hover:underline">
                Undo
              </button>
            </>
          ) : left === 0 ? (
            ""
          ) : (
            `${formatCount(left)} new ${left === 1 ? "post" : "posts"} from ${formatCount(accounts)} ${accounts === 1 ? "account" : "accounts"}`
          )}
        </p>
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
        onFavorite={onFavorite}
        onResume={saveResume}
        onViewingChange={ignore}
        onViewed={onViewed}
        seen={{ isSeen: ({ account, key }) => cleared !== null || seen.has(fileIdOf(account, key)), onMark: markSeen }}
        onNearEnd={more}
        named={arranged === "date"}
        notice={problem || favoriteProblem}
        empty={
          <EmptyState title="Nothing new" action={<LinkButton href="/library">Open the library</LinkButton>}>
            Posts that your updates bring in show up here until you have seen them.
          </EmptyState>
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
