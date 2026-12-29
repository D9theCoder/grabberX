"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";
import { similarProgressAction } from "@/app/library/similar-actions";
import { BackToLibrary } from "@/components/back-link";
import { useFavorites, useGalleryMeta, useHeld, useResume, useThumbSize } from "@/components/gallery/gallery-state";
import { MediaGrid } from "@/components/gallery/media-grid";
import { PageBar } from "@/components/page-bar";
import { Button } from "@/components/ui/button";
import { fileIdOf } from "@grabberx/shared/gallery/sections";
import type { GridSection } from "@grabberx/shared/gallery/sections";
import { ROW_HEIGHT, splitPosts, toPosts } from "@grabberx/shared/lib/gallery";
import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";
import { SIMILAR_PROBLEMS, similarText } from "@grabberx/shared/lib/similar";
import type { SimilarAnswer } from "@grabberx/shared/lib/similar";
import { mediaUrl } from "@/lib/media-url";

const POLL_MS = 1500;

export interface SimilarViewProps extends SimilarAnswer {
  account: string;
  path: string;
  groups: FavoriteGroup[];
  favorites: string[];
}

/** The photos and videos that look most like one, from every account, the most alike first. */
export function SimilarView({ account, path, files, groups, favorites: starred, progress: first, problem }: SimilarViewProps) {
  const router = useRouter();
  const [progress, setProgress] = useState(first);
  const [looking, startLooking] = useTransition();
  const [viewing, setViewing] = useState(false);
  const [size, , stepSize] = useThumbSize();
  const { running } = progress;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void similarProgressAction().then(setProgress, () => undefined), POLL_MS);
    return () => window.clearInterval(timer);
  }, [running]);

  const { favorites, setFavorite, problem: favoriteProblem } = useFavorites(useMemo(() => new Set(starred), [starred]));
  const held = useHeld(groups, viewing);
  const order = useHeld(files, viewing);
  const resumeBase = useMemo(() => Object.fromEntries(held.flatMap((group) => Object.entries(group.resume).map(([at, point]) => [fileIdOf(group.account, at), point]))), [held]);
  const { resume, saveResume } = useResume(resumeBase);
  const { dimensions, durations } = useGalleryMeta(useMemo(() => held.map((group) => ({ account: group.account, meta: group.meta })), [held]));
  const sections = useMemo((): GridSection[] => {
    const tiles = new Map(held.flatMap((group) => splitPosts(toPosts(group.items, group.site)).map((post) => [fileIdOf(group.account, post.items[0]!.path), { account: group.account, site: group.site, post }] as const)));
    const found = order.flatMap((file) => tiles.get(fileIdOf(file.account, file.path)) ?? []);
    return found.length > 0 ? [{ id: "similar", title: "Most alike first", tiles: found }] : [];
  }, [held, order]);
  // What was read since the page was made changes nothing on it until it is asked for.
  const isOld = first.running && progress.done > first.done;

  return (
    <>
      <PageBar start={<BackToLibrary />}>
        {first.running ? (
          <Button loading={looking} disabled={!isOld} onClick={() => startLooking(() => router.refresh())}>
            Look again
          </Button>
        ) : null}
      </PageBar>
      <div className="flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- a thumbnail of the user's own file */}
        <img src={mediaUrl(account, "", path, 480)} alt="" className="size-20 shrink-0 rounded-md bg-sunken object-cover" />
        <div className="min-w-0 flex-1">
          <h1 className="m-0 text-display">More like this</h1>
          <p role="status" className="m-0 min-h-[1lh] text-small text-ink-2 tabular-nums">
            {problem ? SIMILAR_PROBLEMS[problem] : similarText(files.length, progress)}
          </p>
        </div>
      </div>
      {problem ? null : (
        <MediaGrid
          viewKey={fileIdOf(account, path)}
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
          notice={favoriteProblem}
          named
          empty={running ? "The first time, every picture in the library is looked at once. You can leave this page meanwhile." : "Nothing in the library looks like it."}
        />
      )}
    </>
  );
}
