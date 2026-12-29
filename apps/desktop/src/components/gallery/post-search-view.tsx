"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { BackToLibrary } from "@/components/back-link";
import { useFavorites, useGalleryMeta, useHeld, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { CaptionFillRow } from "@/components/caption-fill-row";
import { PageBar } from "@/components/page-bar";
import { Group } from "@/components/ui/group";
import { SearchField } from "@/components/ui/search-field";
import { favoriteSections, fileIdOf } from "@grabberx/shared/gallery/sections";
import { formatCount } from "@grabberx/shared/lib/format";
import { ROW_HEIGHT } from "@grabberx/shared/lib/gallery";
import type { PostSearch } from "@/lib/post-search";

const TYPING_MS = 350;
/** How soon to look again while captions are read for the first time. */
const READING_MS = 4000;
const NOTHING: PostSearch = { groups: [], ids: [], favorites: [], posts: 0, cut: false, reading: false, noCaptions: false };

/** Posts of every account by the words in their caption or the time they were made, one section per account. */
export function PostSearchView({ query, result, grouped }: { query: string; result: PostSearch | null; grouped?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState(query);
  const [, startSearch] = useTransition();
  const [viewing, setViewing] = useState(false);
  const [size, , stepSize] = useThumbSize();
  const { groups, ids, favorites: starred, posts, cut, reading, noCaptions } = result ?? NOTHING;

  useEffect(() => {
    if (text.trim() === query.trim()) return;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ view: "search", ...(text.trim() ? { q: text.trim() } : {}) });
      startSearch(() => router.replace(`/library?${params.toString()}`, { scroll: false }));
    }, TYPING_MS);
    return () => clearTimeout(timer);
  }, [text, query, router]);

  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => startSearch(() => router.refresh()), READING_MS);
    return () => clearInterval(timer);
  }, [reading, router]);

  const { favorites, setFavorite, problem } = useFavorites(useMemo(() => new Set(starred), [starred]));
  const held = useHeld(groups, viewing);
  const heldIds = useHeld(ids, viewing);
  const resumeBase = useMemo(
    () => Object.fromEntries(groups.flatMap(({ account, resume }) => Object.entries(resume).map(([path, point]) => [fileIdOf(account, path), point]))),
    [groups],
  );
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(useMemo(() => held.map(({ account, meta }) => ({ account, meta })), [held]));
  const sections = useMemo(() => favoriteSections(held, new Set(heldIds), grouped), [held, heldIds, grouped]);

  const count = cut ? `The newest ${formatCount(posts)} posts. Add a word or a date to see others.` : `${formatCount(posts)} ${posts === 1 ? "post" : "posts"}`;
  const status = result === null ? "Words from the caption, or a date like 2025-03 or march 2025." : reading ? `${count}. Still reading captions…` : count;

  return (
    <>
      <PageBar
        start={
          <>
            <BackToLibrary />
            <SearchField label="Find posts" value={text} onChange={setText} className="min-w-0 flex-1 sm:max-w-96" />
          </>
        }
      />
      <div>
        <h1 className="m-0 text-display">Find posts</h1>
        <p role="status" className="m-0 mt-0.5 text-small text-ink-2 tabular-nums">
          {status}
        </p>
      </div>
      {noCaptions ? (
        <Group>
          <CaptionFillRow />
        </Group>
      ) : null}
      {result === null ? null : (
        <MediaGrid
          viewKey={query}
          sections={sections}
          dimensions={dimensions}
          durations={durations}
          resume={resume}
          favorites={favorites}
          rowHeight={ROW_HEIGHT[size]}
          onStepSize={stepSize}
          onFavorite={setFavorite}
          onResume={saveResume}
          onViewingChange={setViewing}
          notice={problem}
          empty={
            noCaptions
              ? "No captions are saved yet. New downloads save them. Dates work for every post."
              : "No post matches."
          }
          sectionTitle={(section) => (
            <Link href={`/library/${encodeURIComponent(section.id)}`} className="rounded-sm hover:underline">
              {section.title}
            </Link>
          )}
        />
      )}
    </>
  );
}
