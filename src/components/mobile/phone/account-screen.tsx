"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AlbumEnter } from "@/components/gallery/album-transition";
import { accountSections, fileIdOf, tileIds, viewerFiles } from "@/components/gallery/sections";
import { TrashIcon } from "@/components/gallery/gallery-icons";
import { BackIcon, DownloadIcon, MoreIcon, StarIcon } from "@/components/icons";
import { PhoneConfirm, PhonePrompt } from "@/components/mobile/phone/confirm";
import { startPhoneDownload, zipProblem } from "@/components/mobile/phone/download";
import { PhoneGrid } from "@/components/mobile/phone/grid";
import type { PhoneGridHandle } from "@/components/mobile/phone/grid";
import { COLUMN_CHOICES } from "@/components/mobile/phone/grid-layout";
import { PC_MEDIA, pcThumbUrl } from "@/components/mobile/phone/media";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { PhoneMenu } from "@/components/mobile/phone/menu";
import { PhoneTabs, TAB_BAR_SPACE } from "@/components/mobile/phone/tab-bar";
import type { PhoneTab } from "@/components/mobile/phone/tab-bar";
import { useBackLayer } from "@/components/mobile/phone/use-back-layer";
import { phoneAct, usePhoneAccess } from "@/components/mobile/phone/use-phone-access";
import { usePhoneFavorites } from "@/components/mobile/phone/use-favorites";
import { useStored } from "@/components/mobile/phone/use-stored";
import { useViewerPosition } from "@/components/mobile/phone/use-viewer-position";
import { PhoneViewer } from "@/components/mobile/phone/viewer";
import type { GalleryFilter, GalleryItem, GallerySort } from "@/lib/gallery";
import { formatBytes, formatCount } from "@/lib/format";
import { cn } from "@/lib/cn";
import { PHONE_DELETE_BATCH, PHONE_PERMISSION_LABEL } from "@/lib/mobile-actions";
import type { PhonePermission } from "@/lib/mobile-actions";
import { siteDef } from "@/lib/sites";
import type { SiteId } from "@/lib/spec";
import { albumHref } from "@/lib/phone-routes";

export const TEXT_BUTTON =
  "inline-flex min-h-11 items-center gap-0.5 px-3 text-body text-accent transition-opacity duration-120 active:opacity-50 disabled:cursor-not-allowed disabled:text-ink-3";
export const HEADER_BUTTON =
  "inline-flex size-11 items-center justify-center rounded-full text-accent transition-opacity duration-120 active:opacity-50";
export const PHONE_HEADER =
  "sticky top-0 z-20 flex min-h-[calc(env(safe-area-inset-top)+3.25rem)] items-center gap-1 bg-paper px-1 pt-[env(safe-area-inset-top)]";
export const BELOW_HEADER = "calc(env(safe-area-inset-top) + 3.25rem)";
const TOOL_BUTTON =
  "flex min-h-13 flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-opacity duration-120 active:opacity-50 disabled:cursor-not-allowed disabled:text-ink-3";

const FILTERS: { value: GalleryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "photos", label: "Photos" },
  { value: "videos", label: "Videos" },
  { value: "favorites", label: "Favorites" },
];
const SORTS: { value: GallerySort; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
];

export interface AccountScreenProps {
  account: string;
  site?: SiteId;
  items: GalleryItem[];
  /** Keyed by item path. */
  durations: Record<string, number>;
  favoriteKeys: string[];
  /** Defaults to the files on the PC. */
  media?: PhoneMedia;
  maxZipFiles: number;
  maxZipBytes: number;
  /** The offline view: no downloading or changing favorites, and navigation stays on the page. */
  offline?: { banner: ReactNode; onBack: () => void; onTab: (tab: PhoneTab) => void };
  /** Whether automatic updates skip this account. */
  paused?: boolean;
}

export function AccountScreen({
  account,
  site,
  items,
  durations,
  favoriteKeys,
  media = PC_MEDIA,
  maxZipFiles,
  maxZipBytes,
  offline,
  paused = false,
}: AccountScreenProps) {
  const router = useRouter();
  const { access } = usePhoneAccess(!offline);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [sheet, setSheet] = useState<"rename" | "delete" | null>(null);
  const [note, setNote] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Files deleted from this phone leave at once; the page's next read from the PC agrees.
  const shownItems = useMemo(() => (removed.size === 0 ? items : items.filter((item) => !removed.has(item.path))), [items, removed]);
  const [filter, setFilter] = useState<GalleryFilter>("all");
  const [sort, setSort] = useState<GallerySort>("newest");
  const [columns, setColumns] = useStored<number>("gather-m-columns", 3, COLUMN_CHOICES);
  const [menu, setMenu] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const { favorites, change, problem } = usePhoneFavorites(
    items,
    favoriteKeys.map((key) => fileIdOf(account, key)),
    !offline,
  );

  const keys = useMemo(
    () => new Set([...favorites].map((id) => id.slice(account.length + 1))),
    [favorites, account],
  );
  const sections = useMemo(
    () =>
      accountSections({
        account,
        site,
        items: shownItems,
        filter,
        sort,
        favorites: keys,
        // The phone only reads what the PC has marked as seen, so it has no "new" section of its own.
        seenAt: Number.MAX_SAFE_INTEGER,
      }),
    [account, site, shownItems, filter, sort, keys],
  );
  const files = useMemo(() => viewerFiles(sections), [sections]);
  const tiles = useMemo(() => sections.flatMap((section) => section.tiles), [sections]);
  const viewer = useViewerPosition(files);
  const gridHandle = useRef<PhoneGridHandle>(null);
  const hero = useMemo(
    () => ({
      open: (file: { tile: number }) => gridHandle.current?.tileTarget(file.tile) ?? null,
      close: async (file: { tile: number }) => (await gridHandle.current?.revealTile(file.tile)) ?? null,
    }),
    [],
  );
  const idDurations = useMemo(
    () => Object.fromEntries(Object.entries(durations).map(([path, value]) => [fileIdOf(account, path), value])),
    [account, durations],
  );

  const openTile = viewer.open;
  const onOpenTile = useCallback(
    (tile: number) => openTile(files.findIndex((file) => file.tile === tile)),
    [openTile, files],
  );
  const startSelecting = useCallback(() => setSelecting(true), []);
  const selection = useMemo(
    () => ({ selecting, selected, start: startSelecting, change: setSelected }),
    [selecting, selected, startSelecting],
  );

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);
  useBackLayer(selecting, stopSelecting);

  // A file that left the view leaves the selection too.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const shown = new Set(files.map((file) => file.id));
      const kept = [...current].filter((id) => shown.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [files]);

  const chosenTiles = tiles.filter((tile) => tileIds(tile).every((id) => selected.has(id)));
  const chosenFiles = files.filter((file) => selected.has(file.id));
  const tooBig = zipProblem(
    chosenFiles.map((file) => file.item),
    maxZipFiles,
    maxZipBytes,
  );
  const bytes = shownItems.reduce((sum, item) => sum + item.size, 0);
  const lacking = (permission: PhonePermission) => (access[permission] ? undefined : `Needs "${PHONE_PERMISSION_LABEL[permission]}".`);

  async function deleteFiles(paths: string[]) {
    setBusy(true);
    setNote(null);
    const gone: string[] = [];
    let failed = 0;
    for (let start = 0; start < paths.length; start += PHONE_DELETE_BATCH) {
      const result = await phoneAct({ action: "files.delete", account, paths: paths.slice(start, start + PHONE_DELETE_BATCH) });
      if (!result.ok) {
        setNote({ tone: "danger", text: result.error });
        failed += paths.length - start - gone.length;
        break;
      }
      gone.push(...(result.deleted ?? []));
      failed += result.failed?.length ?? 0;
    }
    setBusy(false);
    if (gone.length > 0) {
      setRemoved((current) => new Set([...current, ...gone]));
      router.refresh();
    }
    if (failed > 0) setNote({ tone: "danger", text: `${formatCount(failed)} ${failed === 1 ? "file" : "files"} couldn't be deleted. Close anything using them on the PC and try again.` });
    else if (gone.length > 0) setNote({ tone: "info", text: `Moved ${formatCount(gone.length)} ${gone.length === 1 ? "file" : "files"} to the Recycle Bin on the PC.` });
  }

  async function accountAction(run: () => ReturnType<typeof phoneAct>, done: string) {
    setBusy(true);
    setNote(null);
    const result = await run();
    setBusy(false);
    setNote(result.ok ? { tone: "info", text: done } : { tone: "danger", text: result.error });
    if (result.ok) router.refresh();
  }
  const back = (
    <>
      <BackIcon className="size-6" />
      Library
    </>
  );

  return (
    <main className={selecting ? "pb-[calc(env(safe-area-inset-bottom)+5rem)]" : TAB_BAR_SPACE}>
      <div className={`${PHONE_HEADER} justify-between`}>
        {selecting ? (
          <div key="selecting" className="motion-fade-in grid w-full grid-cols-[1fr_auto_1fr] items-center">
            <button type="button" className={`${TEXT_BUTTON} justify-self-start`} onClick={stopSelecting}>
              Cancel
            </button>
            <span aria-live="polite" className="text-body font-semibold tabular-nums">
              {chosenTiles.length === 0 ? "Select items" : `${formatCount(chosenTiles.length)} selected`}
            </span>
            <button
              type="button"
              className={`${TEXT_BUTTON} justify-self-end`}
              onClick={() => setSelected(new Set(files.map((file) => file.id)))}
            >
              Select all
            </button>
          </div>
        ) : (
          <div key="browsing" className="motion-fade-in flex w-full items-center justify-between">
            {offline ? (
              <button type="button" className={TEXT_BUTTON} onClick={offline.onBack}>
                {back}
              </button>
            ) : (
              <Link href="/m" className={TEXT_BUTTON}>
                {back}
              </Link>
            )}
            <span className="flex">
              <button type="button" className={TEXT_BUTTON} onClick={() => setSelecting(true)} disabled={files.length === 0}>
                Select
              </button>
              <button
                type="button"
                aria-label="Filter and sort"
                onClick={() => setMenu(true)}
                className={HEADER_BUTTON}
              >
                <MoreIcon className="size-6" strokeWidth={3} />
              </button>
            </span>
          </div>
        )}
      </div>

      <AlbumEnter account={account}>
        <div className="px-4 pb-1.5">
          <h1 className="m-0 text-display">
            <span className="min-w-0 truncate">{account}</span>
          </h1>
          <p className="m-0 flex flex-wrap gap-x-3 text-small text-ink-2 tabular-nums">
            {site ? <span>{siteDef(site).label}</span> : null}
            <span>
              {formatCount(shownItems.length)} {shownItems.length === 1 ? "file" : "files"}
            </span>
            <span>{formatBytes(bytes)}</span>
            {paused && !offline ? <span>Automatic updates paused</span> : null}
          </p>
          {note ? (
            <p role="status" className={cn("mt-1 mb-0 text-small", note.tone === "danger" ? "text-danger" : "text-ink-2")}>
              {note.text}
            </p>
          ) : null}
          {problem ? (
            <p role="alert" className="mt-1 mb-0 text-small text-danger">
              {problem}
            </p>
          ) : null}
        </div>
        {offline?.banner}

        {shownItems.length === 0 ? (
          <p className="m-4 text-body text-ink-2">No files here yet.</p>
        ) : files.length === 0 ? (
          <p className="m-4 text-body text-ink-2">Nothing matches this filter. Choose All to see every file.</p>
        ) : (
          <PhoneGrid
            sections={sections}
            columns={columns}
            onColumns={setColumns}
            handle={gridHandle}
            media={media}
            durations={idDurations}
            favorites={favorites}
            headerTop={BELOW_HEADER}
            onOpen={onOpenTile}
            selection={selection}
          />
        )}
      </AlbumEnter>

      <div
        role="toolbar"
        aria-label="Selection"
        aria-hidden={!selecting || undefined}
        inert={!selecting}
        className={cn(
          "fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper px-2 pt-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] transition-transform duration-250 ease-out",
          !selecting && "translate-y-full",
        )}
      >
        {tooBig ? (
          <p role="alert" className="mt-1 mb-0 text-center text-small text-danger">
            {tooBig}
          </p>
        ) : null}
        <div className="grid auto-cols-fr grid-flow-col">
          <button
            type="button"
            className={`${TOOL_BUTTON} text-accent`}
            disabled={Boolean(offline) || chosenFiles.length === 0 || tooBig !== ""}
            onClick={() => startPhoneDownload(chosenFiles)}
          >
            <DownloadIcon className="size-6" />
            Download
          </button>
          <button
            type="button"
            className={`${TOOL_BUTTON} text-accent`}
            disabled={!change || chosenTiles.length === 0}
            onClick={() => {
              void change?.(
                account,
                chosenTiles.map((tile) => tile.post.key),
                true,
              );
              stopSelecting();
            }}
          >
            <StarIcon className="size-6" />
            Favorite
          </button>
          {offline ? null : (
            <button
              type="button"
              className={`${TOOL_BUTTON} text-danger`}
              disabled={!access.canManageFiles || chosenFiles.length === 0 || busy}
              onClick={() => setSheet("delete")}
            >
              <TrashIcon className="size-6" />
              Delete
            </button>
          )}
        </div>
      </div>
      <PhoneTabs current="library" onSelect={offline?.onTab} hidden={selecting} />

      {menu ? (
        <PhoneMenu
          label="Filter and sort"
          onClose={() => setMenu(false)}
          groups={[
            {
              title: "Show",
              items: FILTERS.map(({ value, label }) => ({ label, on: filter === value, press: () => setFilter(value) })),
            },
            {
              title: "Sort by",
              items: SORTS.map(({ value, label }) => ({ label, on: sort === value, press: () => setSort(value) })),
            },
            {
              title: "Across the screen",
              items: COLUMN_CHOICES.map((value) => ({
                label: `${value} across`,
                on: columns === value,
                press: () => setColumns(value),
              })),
            },
            {
              title: "Account",
              items: offline
                ? []
                : [
                    {
                      label: "Check for new files",
                      disabled: busy || !access.canDownload,
                      hint: lacking("canDownload"),
                      press: () =>
                        void accountAction(() => phoneAct({ action: "account.update", account }), "Queued an update. Follow it in History."),
                    },
                    {
                      label: paused ? "Resume automatic updates" : "Pause automatic updates",
                      disabled: busy || !access.canChangeSettings,
                      hint: lacking("canChangeSettings"),
                      press: () =>
                        void accountAction(
                          () => phoneAct({ action: "account.pause", account, paused: !paused }),
                          paused ? "Automatic updates include this account again." : "Automatic updates skip this account now.",
                        ),
                    },
                    {
                      label: "Rename folder",
                      disabled: busy || !access.canManageFiles,
                      hint: lacking("canManageFiles"),
                      press: () => setSheet("rename"),
                    },
                  ],
            },
          ]}
        />
      ) : null}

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
          onDelete={!offline && access.canManageFiles ? (file) => void deleteFiles([file.item.path]) : undefined}
        />
      ) : null}

      {sheet === "delete" ? (
        <PhoneConfirm
          title={`Delete ${formatCount(chosenFiles.length)} ${chosenFiles.length === 1 ? "file" : "files"}?`}
          body="They go to the Recycle Bin on the PC, so you can restore them there. A later update won't download them again."
          action="Delete"
          onClose={() => setSheet(null)}
          onConfirm={() => {
            void deleteFiles(chosenFiles.map((file) => file.item.path));
            stopSelecting();
          }}
        />
      ) : null}
      {sheet === "rename" ? (
        <PhonePrompt
          title="Rename folder"
          label="Folder name on the PC"
          initial={account}
          action="Rename"
          hint="Favorites and download history move with it."
          onClose={() => setSheet(null)}
          onSubmit={(to) =>
            void (async () => {
              setBusy(true);
              setNote(null);
              const result = await phoneAct({ action: "account.rename", account, to });
              setBusy(false);
              if (result.ok) router.replace(albumHref(result.folder ?? to));
              else setNote({ tone: "danger", text: result.error });
            })()
          }
        />
      ) : null}
    </main>
  );
}
