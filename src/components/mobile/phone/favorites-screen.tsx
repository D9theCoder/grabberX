"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import { favoriteSections, fileIdOf, viewerFiles } from "@/components/gallery/sections";
import type { GridSection } from "@/components/gallery/sections";
import { startPhoneDownload } from "@/components/mobile/phone/download";
import { PhoneGrid } from "@/components/mobile/phone/grid";
import type { PhoneGridHandle } from "@/components/mobile/phone/grid";
import { PC_MEDIA, pcThumbUrl } from "@/components/mobile/phone/media";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import type { PhoneTab } from "@/components/mobile/phone/tab-bar";
import { usePhoneFavorites } from "@/components/mobile/phone/use-favorites";
import { useViewerPosition } from "@/components/mobile/phone/use-viewer-position";
import { PhoneViewer } from "@/components/mobile/phone/viewer";
import { toPosts } from "@/lib/gallery";
import type { FavoriteGroup } from "@/lib/gallery";
import { formatCount } from "@/lib/format";
import { albumHref } from "@/lib/phone-routes";

const NO_FAVORITES: ReadonlySet<string> = new Set();

export interface FavoritesScreenProps {
  groups: FavoriteGroup[];
  /** Defaults to the files on the PC. */
  media?: PhoneMedia;
  offline?: { banner: ReactNode; onAccount: (account: string) => void; onTab: (tab: PhoneTab) => void };
}

export function FavoritesScreen({ groups, media = PC_MEDIA, offline }: FavoritesScreenProps) {
  const { favorites, change, problem } = usePhoneFavorites(
    groups,
    groups.flatMap(({ account, site, items }) => toPosts(items, site).map((post) => fileIdOf(account, post.key))),
    !offline,
  );
  const sections = useMemo(() => favoriteSections(groups, favorites), [groups, favorites]);
  const files = useMemo(() => viewerFiles(sections), [sections]);
  const viewer = useViewerPosition(files);
  const gridHandle = useRef<PhoneGridHandle>(null);
  const hero = useMemo(
    () => ({
      open: (file: { tile: number }) => gridHandle.current?.tileTarget(file.tile) ?? null,
      close: async (file: { tile: number }) => (await gridHandle.current?.revealTile(file.tile)) ?? null,
    }),
    [],
  );
  const durations = useMemo(
    () =>
      Object.fromEntries(
        groups.flatMap(({ account, meta }) =>
          Object.entries(meta.durations).map(([path, value]) => [fileIdOf(account, path), value]),
        ),
      ),
    [groups],
  );

  const openTile = viewer.open;
  const onOpenTile = useCallback(
    (tile: number) => openTile(files.findIndex((file) => file.tile === tile)),
    [openTile, files],
  );
  const onAccount = offline?.onAccount;
  const header = useCallback((section: GridSection) => {
    const name = <span className="min-w-0 truncate font-mono text-body">{section.title}</span>;
    return (
      <>
        {onAccount ? (
          <button type="button" className="inline-flex min-h-10 min-w-0 items-center" onClick={() => onAccount(section.id)}>
            {name}
          </button>
        ) : (
          <Link href={albumHref(section.id)} className="inline-flex min-h-10 min-w-0 items-center">
            {name}
          </Link>
        )}
        <span className="flex-none text-small text-ink-2 tabular-nums">
          {formatCount(section.tiles.length)} {section.tiles.length === 1 ? "post" : "posts"}
        </span>
      </>
    );
  }, [onAccount]);

  return (
    <main
      className={`${TAB_BAR_SPACE} ${offline ? "pt-[calc(env(safe-area-inset-top)+0.5rem)]" : "pt-[calc(env(safe-area-inset-top)+2rem)]"}`}
    >
      {offline?.banner}
      <div className="px-4 pb-1.5">
        <h1 className="m-0 text-display">Favorites</h1>
        <p className="m-0 text-small text-ink-2">The same list as on the PC</p>
        {problem ? (
          <p role="alert" className="mt-1 mb-0 text-small text-danger">
            {problem}
          </p>
        ) : null}
      </div>

      {sections.length === 0 ? (
        <p className="m-4 text-body text-ink-2">No favorites yet. Press the star on a photo or video to keep it here.</p>
      ) : (
        <PhoneGrid
          sections={sections}
          columns={3}
          media={media}
          durations={durations}
          favorites={NO_FAVORITES}
          headerTop="env(safe-area-inset-top)"
          topInset={0}
          renderHeader={header}
          handle={gridHandle}
          onOpen={onOpenTile}
        />
      )}

      <PhoneTabs current="favorites" onSelect={offline?.onTab} />

      {viewer.index >= 0 ? (
        <PhoneViewer
          files={files}
          index={viewer.index}
          media={media}
          favorites={favorites}
          onIndex={viewer.open}
          onClose={viewer.close}
          closing={viewer.closing}
          onExited={viewer.exited}
          hero={hero}
          thumbUrl={media === PC_MEDIA ? pcThumbUrl : undefined}
          onDownload={offline ? undefined : (file) => startPhoneDownload([file])}
          onFavorite={change ? (file, on) => void change(file.account, [file.postKey], on) : undefined}
        />
      ) : null}
    </main>
  );
}
