"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useStable } from "@/components/use-stable";
import { ConfirmDelete, deleteBody, deleteOneTitle } from "@/components/gallery/confirm-delete";
import { createPortal } from "react-dom";
import type { KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useContextMenu } from "@/components/context-menu";
import { openAccountFolder } from "@/components/open-folder";
import type { MenuEntry } from "@/components/context-menu";
import {
  copyImage,
  copyPaths,
  deleteSelection,
  downloadFiles,
  openWithApp,
  pathsByAccount,
  showInFolder,
} from "@/components/gallery/file-actions";
import { ExpandIcon, TrashIcon } from "@/components/gallery/gallery-icons";
import type { PostRef } from "@/components/gallery/gallery-state";
import { centreOf, heldShift, nearestInRow, rowOfIndex, tileAt, visibleRows } from "@grabberx/shared/gallery/layout";
import type { Row } from "@grabberx/shared/gallery/layout";
import { Lightbox } from "@/components/gallery/lightbox";
import type { LightboxHero } from "@/components/gallery/lightbox";
import { MonthRail } from "@/components/gallery/month-rail";
import { UndoBar, undoDeletion } from "@/components/gallery/undo-bar";
import type { Deletion } from "@/components/gallery/undo-bar";
import {
  baseName,
  fileIdOf,
  layoutSections,
  monthAt,
  pruneSections,
  shownRowStarts,
  tileIds,
  toggleIds,
  viewerFiles,
} from "@grabberx/shared/gallery/sections";
import type { GridSection, GridTile, ViewerFile } from "@grabberx/shared/gallery/sections";
import { Thumbnail, viewUrl } from "@/components/gallery/thumbnail";
import { warmImage } from "@/components/gallery/warm";
import { useFlip } from "@/components/gallery/use-flip";
import { heroTargetOf, waitForElement } from "@/components/gallery/viewer-transition";
import { useHoldSelect } from "@/components/gallery/use-hold-select";
import { SelectionBar } from "@/components/gallery/selection-bar";
import { AddToAlbumDialog } from "@/components/gallery/album-dialogs";
import type { AlbumPost } from "@grabberx/shared/lib/albums";
import type { HoldSelectDrag } from "@/components/gallery/use-hold-select";
import { CheckIcon, CopyIcon, DownloadIcon, FolderIcon, MinusIcon, OpenIcon, PictureIcon, PlusIcon, SelectIcon, StackIcon, StarIcon } from "@/components/icons";
import { useGlass } from "@/components/look-provider";
import { GlassBar } from "@/components/ui/glass";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";
import type { ResumePoint } from "@grabberx/shared/lib/gallery";
import { WHEEL_STEP_START, wheelStep } from "@/lib/motion";
import type { Rect } from "@/lib/motion";

function deleteTitle(files: readonly ViewerFile[]): string {
  return files.length === 1 ? deleteOneTitle(files[0]!.item.kind) : `Delete ${formatCount(files.length)} files?`;
}

/** Why these files can't be downloaded as one zip; null when they can. */
function zipProblemOf(files: readonly ViewerFile[], maxFiles: number, maxBytes: number): string | null {
  if (files.length <= 1) return null;
  if (files.some((file) => file.account !== files[0]!.account)) return "Choose files from one account to download them together.";
  if (files.length > maxFiles) return `Choose ${formatCount(maxFiles)} files or fewer for one zip.`;
  if (files.reduce((sum, file) => sum + file.item.size, 0) > maxBytes) return "Those files are over 4 GB together. Choose fewer.";
  return null;
}

/** The id of the file a tile shows. */
const ADDRESS_DELAY_MS = 150;
const tileId = (tile: GridTile) => fileIdOf(tile.account, tile.post.items[0]!.path);

// Matches the `space-1` token. The justified layout needs the number, so it cannot come from a class.
const GAP = 4;
const HEADER_HEIGHT = 34;
const SECTION_GAP = 28;
const OVERSCAN = 900;
const VIDEO_ASPECT = 16 / 9;
const DEFAULT_ASPECT = 3 / 2;
const NARROW_WIDTH = 520;
const NARROW_ROW_HEIGHT = 120;
const DEFAULT_MAX_ZIP_FILES = 0xfffe;
const DEFAULT_MAX_ZIP_BYTES = 0xffffffff - 64 * 1024 * 1024;

export interface MediaGridProps {
  sections: GridSection[];
  /** Keyed by file id. */
  dimensions: Record<string, [number, number]>;
  durations: Record<string, number>;
  resume: Record<string, ResumePoint>;
  /** Ids of account and post key. */
  favorites: ReadonlySet<string>;
  rowHeight: number;
  /** Ctrl+wheel and a trackpad pinch over the grid ask for a size one step larger (-1) or smaller (1). */
  onStepSize?: (direction: -1 | 1) => void;
  onFavorite: (refs: PostRef[], on: boolean) => void;
  onResume: (account: string, path: string, position: number, duration: number) => void;
  onViewingChange: (viewing: boolean) => void;
  /** Each post that comes on screen in the viewer. Must not change between renders. */
  onViewed?: (post: PostRef) => void;
  /** Where posts wait to be seen: marks these as seen. `isSeen` says which are already. */
  seen?: { isSeen: (post: PostRef) => boolean; onMark: (posts: PostRef[]) => void };
  /** The end of the grid is near. */
  onNearEnd?: () => void;
  /** The sticky bar above the grid. */
  toolbar?: (select: { selecting: boolean; toggle: () => void }) => ReactNode;
  /** Gives the grid the page's side padding, for a page that has none of its own. */
  inset?: boolean;
  sectionTitle?: (section: GridSection) => ReactNode;
  /** In Singles: the website of each file, by its path. */
  websites?: Record<string, string>;
  sectionExtra?: (section: GridSection) => ReactNode;
  /** Every tile says whose it is. */
  named?: boolean;
  /** Shown when no section has a tile. */
  empty: ReactNode;
  /** A problem from outside the grid, in the same status line as the grid's own messages. */
  notice?: string;
  monthRail?: boolean;
  /** Keep `?file=` in step with the viewer, so a reload keeps the place. */
  urlParam?: boolean;
  initialFileId?: string;
  /** Names the filter and order on screen. While it stays the same, a change of files keeps the scroll position. */
  viewKey?: string;
  maxZipFiles?: number;
  maxZipBytes?: number;
  /** In one of the user's albums: takes posts out of it. */
  onRemoveFromAlbum?: (posts: AlbumPost[]) => void;
}

interface Marquee {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type FileRef = Pick<ViewerFile, "id" | "account" | "item" | "postKey">;

/** Tiles whose box touches the rectangle, from the layout alone, so tiles scrolled out of the DOM still count. */
function tilesIn(rows: readonly Row[], rect: Marquee): number[] {
  const left = Math.min(rect.x0, rect.x1);
  const right = Math.max(rect.x0, rect.x1);
  const hits: number[] = [];
  for (const row of visibleRows(rows, Math.min(rect.y0, rect.y1), Math.max(rect.y0, rect.y1))) {
    let x = 0;
    row.widths.forEach((width, offset) => {
      if (x < right && x + width > left) hits.push(row.start + offset);
      x += width + GAP;
    });
  }
  return hits;
}

/** Adds the folders that went to the Recycle Bin with their last file. */
function withFolders(folders: readonly string[]): string {
  if (folders.length === 0) return "";
  return folders.length === 1 ? ` and the empty folder ${folders[0]}` : ` and ${formatCount(folders.length)} empty folders`;
}

/** The page's own toolbar, drawn as a component so what it is given is used only when it is pressed. */
function GridToolbar({ draw, selecting, toggle }: { draw: (select: { selecting: boolean; toggle: () => void }) => ReactNode; selecting: boolean; toggle: () => void }) {
  return draw({ selecting, toggle });
}

/** How much of the window's top stays covered as the page scrolls: by the grid's own bar, or by the page's, which floats in Liquid Glass. */
function coveredTop(): number {
  const bars = document.querySelectorAll<HTMLElement>("[data-toolbar]");
  return Math.max(0, ...Array.from(bars, (bar) => (getComputedStyle(bar).position === "sticky" ? bar.offsetHeight : 0)));
}

export function MediaGrid({
  sections,
  dimensions,
  durations,
  resume,
  favorites,
  rowHeight,
  onStepSize,
  onFavorite,
  onResume,
  onViewingChange,
  onViewed,
  seen,
  onNearEnd,
  toolbar,
  inset = false,
  sectionTitle,
  websites,
  sectionExtra,
  named,
  empty,
  notice,
  monthRail = false,
  urlParam = false,
  initialFileId,
  viewKey = "",
  maxZipFiles = DEFAULT_MAX_ZIP_FILES,
  maxZipBytes = DEFAULT_MAX_ZIP_BYTES,
  onRemoveFromAlbum,
}: MediaGridProps) {
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [width, setWidth] = useState(0);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const [range, setRange] = useState({ from: -OVERSCAN, to: 1200 + OVERSCAN });
  const [currentMonth, setCurrentMonth] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [openId, setOpenId] = useState<string | null>(initialFileId ?? null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const glass = useGlass();
  // False on the server and while hydrating, where there is no body to move anything to.
  const inBrowser = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [deletion, setDeletion] = useState<Deletion | null>(null);
  /** The posts the album picker is open for. */
  const [albumPick, setAlbumPick] = useState<AlbumPost[] | null>(null);

  const router = useRouter();
  const menu = useContextMenu();
  const container = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const wantFocus = useRef(false);
  const heroArmed = useRef(false);
  const wheelState = useRef(WHEEL_STEP_START);
  const anchor = useRef<number | null>(null);
  const sweep = useRef<{
    base: ReadonlySet<string>;
    remove: boolean;
    start: number | null;
    /** Where the rectangle is anchored, in grid coordinates; null for a range in tile order. */
    origin: { x: number; y: number } | null;
  } | null>(null);
  const hasToolbar = toolbar !== undefined;

  const pruned = useMemo(() => pruneSections(sections, removed), [sections, removed]);
  const files = useMemo(() => viewerFiles(pruned), [pruned]);
  const filesById = useMemo(() => new Map(files.map((file) => [file.id, file])), [files]);
  // A file that left the view (filter, delete) leaves the selection too.
  const [selectedOf, setSelectedOf] = useState(filesById);
  if (selectedOf !== filesById) {
    setSelectedOf(filesById);
    const kept = [...selected].filter((id) => filesById.has(id));
    if (kept.length !== selected.size) setSelected(new Set(kept));
  }

  const targetHeight = width < NARROW_WIDTH ? NARROW_ROW_HEIGHT : rowHeight;
  const layout = useMemo(
    () =>
      layoutSections(pruned, {
        aspectOf: (tile) => {
          const size = dimensions[tileId(tile)];
          if (size) return size[0] / size[1];
          return tile.post.items[0]!.kind === "video" ? VIDEO_ASPECT : DEFAULT_ASPECT;
        },
        width,
        rowHeight: targetHeight,
        gap: GAP,
        headerHeight: HEADER_HEIGHT,
        sectionGap: SECTION_GAP,
      }),
    [pruned, dimensions, width, targetHeight],
  );
  const { tiles, rows, blocks } = layout;

  const filesOf = (ids: Iterable<string>) => Array.from(ids).flatMap((id) => filesById.get(id) ?? []);
  const isFavorite = (file: Pick<ViewerFile, "account" | "postKey">) => favorites.has(fileIdOf(file.account, file.postKey));

  // Memoised: a drag-select or a scroll re-renders the grid often, and these walk the whole selection.
  const selectedFiles = useMemo(() => Array.from(selected).flatMap((id) => filesById.get(id) ?? []), [selected, filesById]);
  const selectedBytes = useMemo(() => selectedFiles.reduce((sum, file) => sum + file.item.size, 0), [selectedFiles]);
  const zipProblem = useMemo(() => zipProblemOf(selectedFiles, maxZipFiles, maxZipBytes), [selectedFiles, maxZipFiles, maxZipBytes]);

  const months = useMemo(
    () =>
      pruned.flatMap((section) =>
        section.month ? [{ id: section.id, ...section.month, posts: section.tiles.length }] : [],
      ),
    [pruned],
  );

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      setToolbarHeight(coveredTop());
    });
    observer.observe(element);
    if (bar.current) observer.observe(bar.current);
    setWidth(element.clientWidth);
    setToolbarHeight(coveredTop());
    return () => observer.disconnect();
  }, [hasToolbar]);

  // Scrolling re-renders only when the rows near the viewport or the month in view change, not on every frame.
  const updateRange = useCallback(() => {
    const element = container.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const from = -top - OVERSCAN;
    const to = -top + window.innerHeight + OVERSCAN;
    const shownNow = visibleRows(rows, from, to);
    const firstNow = shownNow[0]?.start ?? -1;
    const lastNow = shownNow[shownNow.length - 1]?.start ?? -1;
    setRange((current) => {
      const before = visibleRows(rows, current.from, current.to);
      const firstBefore = before[0]?.start ?? -1;
      const lastBefore = before[before.length - 1]?.start ?? -1;
      return firstBefore === firstNow && lastBefore === lastNow ? current : { from, to };
    });
    setCurrentMonth(monthAt(blocks, -top + coveredTop() + HEADER_HEIGHT));
  }, [rows, blocks]);

  const nearEnd = rows.length > 0 && range.to >= layout.height;
  useEffect(() => {
    if (nearEnd) onNearEnd?.();
  }, [nearEnd, layout.height, onNearEnd]);

  useEffect(() => {
    let frame = 0;
    function onScroll() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateRange);
    }
    updateRange();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [updateRange]);

  // Files that arrive or leave above what is on screen, and sizes that load late, must not move what is being looked
  // at. At the top of the grid they are meant to be seen, so nothing is held there. Runs before useFlip.
  const held = useRef<{ key: string; rows: typeof rows; ids: string[] } | null>(null);
  useLayoutEffect(() => {
    const before = held.current;
    const key = `${viewKey}|${width}|${targetHeight}`;
    const next = { key, rows, ids: tiles.map(tileId) };
    held.current = next;
    const element = container.current;
    if (!element || !before || before.key !== key || before.rows === rows) return;
    const viewTop = -element.getBoundingClientRect().top + coveredTop();
    if (viewTop <= 0) return;
    const shift = heldShift(before, next, viewTop);
    if (!shift) return;
    window.scrollBy(0, shift);
    const top = element.getBoundingClientRect().top;
    setRange({ from: -top - OVERSCAN, to: -top + window.innerHeight + OVERSCAN });
  }, [rows, tiles, viewKey, width, targetHeight]);

  const shown = useMemo(() => shownRowStarts(rows, range.from, range.to), [rows, range]);
  const drawn = useMemo(() => {
    const rects = new Map<string, Rect>();
    const byRow = new Map<number, { id: string; index: number; tile: GridTile; rect: Rect }[]>();
    for (const row of rows) {
      if (!shown.has(row.start)) continue;
      let left = 0;
      const entries = row.widths.flatMap((tileWidth, offset) => {
        const index = row.start + offset;
        const tile = tiles[index];
        const x = left;
        left += tileWidth + GAP;
        if (!tile) return [];
        const id = tileId(tile);
        const rect = { left: x, top: row.top, width: tileWidth, height: row.height };
        rects.set(id, rect);
        return [{ id, index, tile, rect }];
      });
      byRow.set(row.start, entries);
    }
    return { rects, byRow };
  }, [rows, shown, tiles]);
  useFlip(container, drawn.rects, { resetKey: width, anchorKey: targetHeight });

  const tileElement = useCallback((index: number) => {
    const button = container.current?.querySelector<HTMLElement>(`button[data-index="${index}"]`);
    return (button?.closest("[data-tile-id]") as HTMLElement | null) ?? null;
  }, []);
  const clampedActive = Math.min(active, Math.max(0, tiles.length - 1));
  // One tile takes Tab. While the active one is scrolled out of the DOM, the first one drawn stands in.
  const activeRow = rowOfIndex(rows, clampedActive);
  const tabbable = activeRow && shown.has(activeRow.start) ? clampedActive : Math.min(...shown);
  const openIndex = openId === null ? -1 : files.findIndex((file) => file.id === openId);
  const viewing = openIndex >= 0;

  useEffect(() => {
    onViewingChange(viewing);
  }, [viewing, onViewingChange]);

  const openTile = viewing ? tiles[files[openIndex]!.tile] : undefined;
  useEffect(() => {
    if (openTile) onViewed?.({ account: openTile.account, key: openTile.post.key });
  }, [openTile, onViewed]);

  useEffect(() => {
    if (!wantFocus.current) return;
    const tile = container.current?.querySelector<HTMLElement>(`[data-index="${clampedActive}"]`);
    if (tile) {
      tile.focus({ preventScroll: true });
      wantFocus.current = false;
    }
  }, [clampedActive, shown, viewing]);

  const addressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (addressTimer.current) clearTimeout(addressTimer.current);
    },
    [],
  );
  const open = useCallback(
    (id: string | null) => {
      if (id !== null) heroArmed.current = true;
      setOpenId(id);
      if (!urlParam) return;
      const address = () => {
        const url = new URL(window.location.href);
        if (id === null) url.searchParams.delete("file");
        else url.searchParams.set("file", id.slice(id.indexOf("/") + 1));
        window.history.replaceState(window.history.state, "", url);
      };
      if (addressTimer.current) clearTimeout(addressTimer.current);
      // The router redraws the page for a new address, so files going by fast leave only the last one there.
      if (id === null) address();
      else addressTimer.current = setTimeout(address, ADDRESS_DELAY_MS);
    },
    [urlParam],
  );

  function gridTop(): number {
    return (container.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
  }

  /** Scrolls the page to the tile's row if the sticky bar or the window's edge cuts it off. */
  function reveal(index: number, behavior?: ScrollBehavior) {
    const row = rowOfIndex(rows, index);
    if (!row) return;
    const covered = coveredTop();
    const top = gridTop() + row.top;
    if (top < window.scrollY + covered + 8 || top + row.height > window.scrollY + window.innerHeight - 8) {
      window.scrollTo({ top: top - Math.max(covered + 8, window.innerHeight / 3), behavior });
    }
  }

  function moveTo(next: number) {
    const target = Math.max(0, Math.min(tiles.length - 1, next));
    reveal(target);
    wantFocus.current = true;
    setActive(target);
  }

  function jumpToMonth(id: string) {
    const block = blocks.find((entry) => entry.section.id === id);
    if (!block) return;
    window.scrollTo({ top: gridTop() + block.top - coveredTop() - 8 });
  }

  const startSelecting = useCallback((ids: Iterable<string> = []) => {
    setSelecting(true);
    setSelected(new Set(ids));
    setMessage("");
  }, []);

  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
    anchor.current = null;
  }, []);

  function toggleTile(tile: GridTile) {
    setSelected((current) => toggleIds(current, tileIds(tile)));
  }

  function selectRange(from: number, to: number) {
    const [low, high] = from < to ? [from, to] : [to, from];
    setSelected((current) => new Set([...current, ...tiles.slice(low, high + 1).flatMap(tileIds)]));
  }

  // Every tile gets these four. They change with the selection and the favorites, but only read them on a click,
  // so the tiles get stable ones: otherwise a drag-select re-renders every drawn tile on every pointer move.
  const onPress = useStable((index: number, event: ReactMouseEvent) => {
    const tile = tiles[index];
    if (!tile) return;
    const modified = event.ctrlKey || event.metaKey || event.shiftKey;
    if (!selecting && !modified) {
      open(tileIds(tile)[0]!);
      return;
    }
    if (!selecting) setSelecting(true);
    if (event.shiftKey && anchor.current !== null) selectRange(anchor.current, index);
    else toggleTile(tile);
    anchor.current = index;
  });

  const onToggleFavorite = useStable((index: number) => {
    const tile = tiles[index];
    if (tile) onFavorite([{ account: tile.account, key: tile.post.key }], !favorites.has(fileIdOf(tile.account, tile.post.key)));
  });

  // ---- Drag to select -------------------------------------------------------------------------------

  function contentPoint(clientX: number, clientY: number) {
    const rect = container.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function selectSwept(indexes: Iterable<number>) {
    const state = sweep.current;
    if (!state) return;
    const next = new Set(state.base);
    for (const index of indexes) {
      const tile = tiles[index];
      if (!tile) continue;
      for (const id of tileIds(tile)) {
        if (state.remove) next.delete(id);
        else next.add(id);
      }
    }
    setSelected(next);
  }

  function startSweep(drag: HoldSelectDrag) {
    const start = drag.startIndex;
    const startTile = start === null ? undefined : tiles[start];
    // A mouse draws a rectangle; so does a pen once select mode is on. A finger sweeps tiles in order.
    const rectangle = drag.pointerType === "mouse" || (drag.pointerType === "pen" && drag.selecting);
    sweep.current = {
      base: selected,
      // Starting on a tile that is already selected drags to deselect, the way photo apps do.
      remove: startTile !== undefined && tileIds(startTile).every((id) => selected.has(id)),
      start,
      origin: rectangle ? contentPoint(drag.startPageX - window.scrollX, drag.startPageY - window.scrollY) : null,
    };
    if (!drag.selecting) {
      setSelecting(true);
      setMessage("");
    }
    if (start === null) return;
    anchor.current = start;
    selectSwept([start]);
  }

  function moveSweep(drag: HoldSelectDrag) {
    const state = sweep.current;
    if (!state) return;
    const point = contentPoint(drag.x, drag.y);
    if (state.origin) {
      const rect = { x0: state.origin.x, y0: state.origin.y, x1: point.x, y1: point.y };
      setMarquee(rect);
      selectSwept(tilesIn(rows, rect));
      return;
    }
    const target = tileAt(rows, point.x, point.y, GAP);
    if (state.start === null || target === null) return;
    const low = Math.min(state.start, target);
    selectSwept(Array.from({ length: Math.abs(target - state.start) + 1 }, (_, offset) => low + offset));
  }

  const holdRef = useHoldSelect({
    selecting,
    startOffTiles: true,
    topInset: toolbarHeight,
    onDragStart: startSweep,
    onDragMove: moveSweep,
    onDragEnd: () => setMarquee(null),
  });

  // Stable, so a render in the middle of a drag does not detach the gesture and drop it.
  const gridRef = useCallback(
    (node: HTMLDivElement | null) => {
      container.current = node;
      const detach = holdRef(node);
      return () => {
        detach?.();
        container.current = null;
      };
    },
    [holdRef],
  );

  // ---- Actions ----------------------------------------------------------------------------------------

  function favoriteAll(ids: readonly string[], on: boolean) {
    const refs = new Map(filesOf(ids).map((file) => [fileIdOf(file.account, file.postKey), { account: file.account, key: file.postKey }]));
    onFavorite([...refs.values()], on);
  }

  /** Each post of these files once, as an album keeps it. */
  function postsOf(ids: readonly string[]): AlbumPost[] {
    return [...new Map(filesOf(ids).map((file) => [fileIdOf(file.account, file.postKey), { account: file.account, key: file.postKey }])).values()];
  }

  function markSeen(ids: readonly string[]) {
    if (!seen) return;
    const posts = postsOf(ids).filter((post) => !seen.isSeen(post));
    if (posts.length === 0) return;
    seen.onMark(posts);
    setMessage(posts.length === 1 ? "Marked 1 post as seen." : `Marked ${formatCount(posts.length)} posts as seen.`);
  }
  const allSeen = (ids: readonly string[]) => seen === undefined || postsOf(ids).every(seen.isSeen);

  function removeFromAlbum(ids: readonly string[]) {
    if (!onRemoveFromAlbum) return;
    onRemoveFromAlbum(postsOf(ids));
    setSelected((current) => new Set([...current].filter((id) => !ids.includes(id))));
  }

  function download(ids: readonly string[]) {
    const chosen = filesOf(ids);
    const problem = zipProblemOf(chosen, maxZipFiles, maxZipBytes);
    if (problem) return setMessage(problem);
    for (const [account, paths] of pathsByAccount(chosen)) downloadFiles(account, paths);
  }

  function run(label: string, task: () => Promise<unknown>) {
    void task().catch((error: unknown) => {
      console.error(error);
      setMessage(`${label} didn't work.`);
    });
  }

  function copyPathsOf(ids: readonly string[]) {
    run("Copying the paths", async () => {
      const count = await copyPaths(filesOf(ids));
      setMessage(count === 1 ? "Path copied" : `${formatCount(count)} paths copied`);
    });
  }

  function requestDelete(ids: readonly string[]) {
    setConfirm([...ids]);
  }

  /** The menu of one tile or of the viewer's file; `ids` are every file the download, copy and delete items cover. */
  function fileEntries(file: FileRef, ids: string[], inViewer: boolean): MenuEntry[] {
      const desktop = Boolean(window.gatherShell);
      const { account, item } = file;
      const favorite = isFavorite(file);
      const many = ids.length > 1;
      const count = `${formatCount(ids.length)} files`;
      const isSelected = selecting && ids.every((id) => selected.has(id));
      const entries: MenuEntry[] = [];
      if (!inViewer) entries.push({ label: "Open", icon: <ExpandIcon />, shortcut: "Enter", onSelect: () => open(file.id) });
      entries.push(
        {
          label: favorite ? "Remove from favorites" : "Add to favorites",
          icon: <StarIcon fill={favorite ? "currentColor" : "none"} />,
          shortcut: inViewer ? "L" : undefined,
          onSelect: () => favoriteAll([file.id], !favorite),
        },
        { label: "Add to album…", icon: <StackIcon />, onSelect: () => setAlbumPick(postsOf(ids)) },
      );
      // What the viewer shows was seen by opening it.
      if (seen && !inViewer) entries.push({ label: "Mark as seen", icon: <CheckIcon />, disabled: allSeen(ids), onSelect: () => markSeen(ids) });
      if (!item.remote) {
        entries.push({
          label: "More like this",
          icon: <PictureIcon />,
          onSelect: () => router.push(`/library?${new URLSearchParams({ view: "similar", account, path: item.path }).toString()}`),
        });
      }
      if (onRemoveFromAlbum) entries.push({ label: "Remove from album", icon: <StackIcon />, onSelect: () => removeFromAlbum(ids) });
      entries.push("separator");
      if (!item.remote || !desktop) {
        entries.push({
          label: desktop ? "Open with default app" : "Open in new tab",
          icon: <OpenIcon />,
          onSelect: () => run("Opening the file", () => openWithApp(account, item.path)),
        });
      }
      if (!item.remote) {
        entries.push({
          label: desktop ? "Show in folder" : "Open account folder",
          icon: <FolderIcon />,
          onSelect: () => run("Opening the folder", () => showInFolder(account, item.path)),
        });
      }
      entries.push({ label: many ? `Download ${count}` : "Download", icon: <DownloadIcon />, onSelect: () => download(ids) });
      if (item.kind === "image") {
        entries.push({
          label: "Copy image",
          icon: <CopyIcon />,
          onSelect: () => run("Copying the image", async () => {
            await copyImage(account, item.path);
            setMessage("Image copied");
          }),
        });
      }
      if (!item.remote) {
        entries.push({
          label: many ? `Copy ${formatCount(ids.length)} paths` : "Copy path",
          icon: <CopyIcon />,
          onSelect: () => copyPathsOf(ids),
        });
      }
      if (!inViewer) {
        entries.push({
          label: isSelected ? "Deselect" : "Select",
          icon: <SelectIcon />,
          shortcut: "Space",
          onSelect: () => (selecting ? setSelected((current) => toggleIds(current, ids)) : startSelecting(ids)),
        });
        if (ids.length > 0) {
          entries.push("separator", {
            label: many ? `Delete ${count}` : "Delete",
            icon: <TrashIcon />,
            shortcut: "Del",
            danger: true,
            onSelect: () => requestDelete(ids),
          });
        }
      }
      return entries;
  }

  function bulkEntries(ids: string[]): MenuEntry[] {
      const count = formatCount(ids.length);
      const entries: MenuEntry[] = [
        { label: `Add ${count} to favorites`, icon: <StarIcon />, onSelect: () => favoriteAll(ids, true) },
        { label: `Add ${count} to an album…`, icon: <StackIcon />, onSelect: () => setAlbumPick(postsOf(ids)) },
        ...(seen ? [{ label: `Mark ${count} as seen`, icon: <CheckIcon />, disabled: allSeen(ids), onSelect: () => markSeen(ids) }] : []),
        ...(onRemoveFromAlbum ? [{ label: `Remove ${count} from album`, icon: <StackIcon />, onSelect: () => removeFromAlbum(ids) }] : []),
        { label: `Download ${count} files`, icon: <DownloadIcon />, onSelect: () => download(ids) },
      ];
      if (ids.length > 0) {
        entries.push({ label: `Copy ${count} paths`, icon: <CopyIcon />, onSelect: () => copyPathsOf(ids) });
      }
      entries.push({ label: "Clear selection", icon: <SelectIcon />, onSelect: () => setSelected(new Set()) });
      if (ids.length > 0) {
        entries.push("separator", {
          label: `Delete ${count} ${ids.length === 1 ? "file" : "files"}`,
          icon: <TrashIcon />,
          shortcut: "Del",
          danger: true,
          onSelect: () => requestDelete(ids),
        });
      }
      return entries;
  }

  const onTileMenu = useStable((index: number, event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const tile = tiles[index];
      if (!tile) return;
      const ids = tileIds(tile);
      const first = filesById.get(ids[0]!);
      if (!first) return;
      setActive(index);
      if (selecting && selected.size > 1 && ids.every((id) => selected.has(id))) {
        menu.open(event, `${selected.size} selected files`, bulkEntries([...selected]));
      } else {
        menu.open(event, first.item.name, fileEntries(first, ids, false));
      }
  });

  function onGridMenu(event: ReactMouseEvent) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    const ids = files.map((file) => file.id);
    const accounts = [...new Set(files.map((file) => file.account))];
    const entries: MenuEntry[] = [
      { label: "Select all", icon: <SelectIcon />, shortcut: "Ctrl+A", onSelect: () => startSelecting(ids) },
      selecting
        ? { label: "Leave select mode", icon: <SelectIcon />, shortcut: "Esc", onSelect: stopSelecting }
        : { label: "Select files", icon: <SelectIcon />, shortcut: "S", onSelect: () => startSelecting() },
      "separator",
      ...(onStepSize
        ? ([
            { label: "Larger thumbnails", icon: <PlusIcon />, shortcut: "Ctrl+wheel", onSelect: () => onStepSize(-1) },
            { label: "Smaller thumbnails", icon: <MinusIcon />, onSelect: () => onStepSize(1) },
            "separator",
          ] satisfies MenuEntry[])
        : []),
      { label: "Download all", icon: <DownloadIcon />, disabled: ids.length === 0, onSelect: () => download(ids) },
    ];
    if (accounts.length === 1) {
      entries.push({
        label: "Open account folder",
        icon: <FolderIcon />,
        onSelect: () =>
          void openAccountFolder(accounts[0]!).then((problem) => {
            if (problem) setMessage(problem);
          }),
      });
    }
    menu.open(event, "Gallery", entries);
  }

  async function confirmDelete() {
    if (!confirm) return;
    setBusy(true);
    try {
      const deleted: string[] = [];
      const binned: Deletion["files"] = [];
      let problem: string | undefined;
      const folders: string[] = [];
      for (const [account, paths] of pathsByAccount(filesOf(confirm))) {
        const outcome = await deleteSelection(account, paths);
        for (const path of outcome.deleted) {
          const id = fileIdOf(account, path);
          deleted.push(id);
          if (outcome.recycled) binned.push({ account, path, id });
        }
        if (outcome.folderRemoved) folders.push(account);
        problem = outcome.error ?? problem;
      }
      if (deleted.length > 0) {
        setRemoved((current) => new Set([...current, ...deleted]));
        const gone = new Set(deleted);
        setSelected((current) => new Set([...current].filter((id) => !gone.has(id))));
        router.refresh();
      }
      const done = `${deleted.length === 1 ? `Deleted ${baseName(deleted[0]!)}` : `Deleted ${formatCount(deleted.length)} files`}${withFolders(folders)}`;
      // What went to the Recycle Bin gets an Undo; the status line keeps only a problem then, so it isn't said twice.
      setDeletion(binned.length > 0 ? { text: done, files: binned } : null);
      setMessage(problem ?? (binned.length > 0 ? "" : done));
    } catch (error) {
      console.error(error);
      setMessage("Deleting didn't work.");
    } finally {
      setConfirm(null);
      setBusy(false);
    }
  }

  function onGridKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (tiles.length === 0 || event.altKey) return;
    const current = tiles[clampedActive];
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      startSelecting(files.map((file) => file.id));
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && selecting) {
      event.preventDefault();
      stopSelecting();
      return;
    }
    if (event.key.toLowerCase() === "s" && !event.shiftKey) {
      event.preventDefault();
      if (selecting) stopSelecting();
      else startSelecting();
      return;
    }
    // The star and Mark all seen are buttons of their own: Space and the arrows stay theirs.
    if (!(event.target as Element).closest("button[data-index]")) return;
    if (event.key === " " && current) {
      event.preventDefault();
      if (!selecting) startSelecting(tileIds(current));
      else toggleTile(current);
      anchor.current = clampedActive;
      return;
    }
    if (event.key === "Delete" && current) {
      event.preventDefault();
      requestDelete(selecting && selected.size > 0 ? [...selected] : tileIds(current));
      return;
    }
    const row = rowOfIndex(rows, clampedActive);
    if (!row) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = clampedActive + 1;
    else if (event.key === "ArrowLeft") next = clampedActive - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tiles.length - 1;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const target = rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)];
      if (target) next = nearestInRow(target, centreOf(row, clampedActive, GAP), GAP);
    }
    if (next === null) return;
    event.preventDefault();
    if (event.shiftKey && selecting) {
      const target = Math.max(0, Math.min(tiles.length - 1, next));
      selectRange(anchor.current ?? clampedActive, target);
    }
    moveTo(next);
  }

  useEffect(() => {
    const element = container.current;
    if (!element || !onStepSize) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const result = wheelStep(wheelState.current, event, performance.now());
      wheelState.current = result.state;
      if (result.step !== 0) onStepSize(result.step);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [onStepSize]);

  const hero: LightboxHero = {
    open: (file) => {
      if (!heroArmed.current) return null;
      const target = heroTargetOf(tileElement(file.tile));
      if (!target || target.rect.top + target.rect.height < 0 || target.rect.top > window.innerHeight) return null;
      return target;
    },
    close: async (file) => {
      // The page's scrollbar comes back when the viewer lets go of it, which moves the tiles; let that settle first.
      await waitForElement(() => null, 2);
      reveal(file.tile, "instant");
      return heroTargetOf(await waitForElement(() => tileElement(file.tile)));
    },
  };

  function closeViewer() {
    const file = files[openIndex];
    if (file) moveTo(file.tile);
    open(null);
  }

  async function undoDelete() {
    const undoing = deletion;
    if (!undoing) return;
    setDeletion(null);
    try {
      const { restored, text } = await undoDeletion(undoing);
      if (restored.size > 0) {
        setRemoved((current) => new Set([...current].filter((id) => !restored.has(id))));
        router.refresh();
      }
      setMessage(text);
    } catch (error) {
      console.error(error);
      setMessage("The files couldn't be brought back. Restore them from the Recycle Bin.");
    }
  }

  function onDeleted(id: string, recycled: boolean, folderRemoved: boolean) {
    const position = files.findIndex((file) => file.id === id);
    const file = files[position];
    setDeletion(recycled && file ? { text: `Deleted ${baseName(file.item.path)}${withFolders(folderRemoved ? [file.account] : [])}`, files: [{ account: file.account, path: file.item.path, id }] } : null);
    setRemoved((current) => new Set(current).add(id));
    const remaining = files.filter((file) => file.id !== id);
    open(remaining[Math.min(position, remaining.length - 1)]?.id ?? null);
    router.refresh();
  }

  return (
    <div className="flex flex-col">
      {toolbar ? (
        <div
          ref={bar}
          data-toolbar
          className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-line bg-paper px-4 py-2 sm:px-6"
        >
          <GlassBar>
            <GridToolbar draw={toolbar} selecting={selecting} toggle={() => (selecting ? stopSelecting() : startSelecting())} />
          </GlassBar>
        </div>
      ) : null}

      <div className="flex items-start">
        <div className={cn("flex min-w-0 flex-1 flex-col gap-3", inset && "px-4 pt-5 sm:px-6")}>
          {tiles.length === 0 ? <div className="text-body text-ink-2">{empty}</div> : null}

          <div
            ref={gridRef}
            role="group"
            aria-label={`${files.length} files`}
            onKeyDown={onGridKeyDown}
            onContextMenu={onGridMenu}
            // The press comes well before the click lands, which is time enough to decode the photo it will open.
            onPointerDown={(event) => {
              if (selecting || event.button !== 0) return;
              const pressed = (event.target as Element).closest<HTMLElement>("button[data-index]");
              const tile = pressed ? tiles[Number(pressed.dataset.index)] : undefined;
              const item = tile?.post.items[0];
              if (tile && item?.kind === "image") warmImage(viewUrl(tile.account, item));
            }}
            className="relative touch-pan-y touch-pinch-zoom select-none [-webkit-touch-callout:none] [overflow-anchor:none]"
            style={{ height: layout.height }}
          >
            {blocks.map((block) => {
              const visible = block.rows.filter((row) => shown.has(row.start));
              // A library of years has dozens of sections; only those near the screen are in the page. Every
              // block is placed from the layout, so leaving one out moves nothing.
              const headerNear = block.top + HEADER_HEIGHT >= range.from && block.top <= range.to;
              if (visible.length === 0 && !headerNear) return null;
              return (
                // No box of its own: all in it is placed against the grid, so a box would have no height, and the glass
                // above the grid, which leaves a box that lies outside it out of its picture, would see none of the tiles.
                <section key={block.section.id} aria-label={block.section.title} className="contents">
                  <div className="absolute inset-x-0 flex h-6 items-center gap-3" style={{ top: block.top }}>
                    <h2 className="m-0 truncate text-title">
                      {sectionTitle ? sectionTitle(block.section) : block.section.title}
                    </h2>
                    {sectionExtra?.(block.section)}
                  </div>
                  {visible
                    .flatMap((row) => drawn.byRow.get(row.start) ?? [])
                    .map(({ id, index, tile, rect }) => {
                      const first = tile.post.items[0]!;
                      const point = resume[id];
                      return (
                        <Thumbnail
                          key={id}
                          file={first}
                          account={tile.account}
                          index={index}
                          x={rect.left}
                          y={rect.top}
                          width={rect.width}
                          height={rect.height}
                          active={index === tabbable}
                          selecting={selecting}
                          selected={
                            selecting &&
                            tile.post.items.every((item) => selected.has(fileIdOf(tile.account, item.path)))
                          }
                          count={tile.post.items.length}
                          duration={durations[id]}
                          website={websites?.[first.path]}
                          named={named}
                          progress={point ? Math.min(1, point.position / point.duration) : undefined}
                          favorite={favorites.has(fileIdOf(tile.account, tile.post.key))}
                          onPress={onPress}
                          onActivate={setActive}
                          onMenu={onTileMenu}
                          onToggleFavorite={onToggleFavorite}
                        />
                      );
                    })}
                </section>
              );
            })}
            {marquee ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute z-10 border border-ink bg-ink/8"
                style={{
                  left: Math.min(marquee.x0, marquee.x1),
                  top: Math.min(marquee.y0, marquee.y1),
                  width: Math.abs(marquee.x1 - marquee.x0),
                  height: Math.abs(marquee.y1 - marquee.y0),
                }}
              />
            ) : null}
          </div>

          {selecting ? (
            <SelectionBar
              count={selected.size}
              bytes={selectedBytes}
              zipProblem={zipProblem}
              onSelectAll={() => setSelected(new Set(files.map((file) => file.id)))}
              onClear={() => setSelected(new Set())}
              onFavorite={() => favoriteAll([...selected], true)}
              onAddToAlbum={() => setAlbumPick(postsOf([...selected]))}
              onMarkSeen={seen ? () => markSeen([...selected]) : undefined}
              allSeen={allSeen([...selected])}
              onRemoveFromAlbum={onRemoveFromAlbum ? () => removeFromAlbum([...selected]) : undefined}
              onDownload={() => download([...selected])}
              onDelete={() => requestDelete([...selected])}
              onDone={stopSelecting}
            />
          ) : null}

          <p role="status" aria-live="polite" className="m-0 min-h-[18px] pb-8 text-small text-ink-2">
            {notice || message}
          </p>
        </div>

        {monthRail && months.length > 1 ? (
          <MonthRail months={months} current={currentMonth} top={toolbarHeight} onPick={jumpToMonth} />
        ) : null}
      </div>

      <AddToAlbumDialog
        posts={albumPick}
        onDone={(said) => {
          setAlbumPick(null);
          if (said) setMessage(said);
        }}
      />

      <ConfirmDelete
        open={confirm !== null}
        title={confirm ? deleteTitle(filesOf(confirm)) : ""}
        body={confirm ? deleteBody(confirm.length, Boolean(window.gatherShell), filesOf(confirm).filter((file) => file.item.remote).length) : ""}
        busy={busy}
        tone="page"
        onCancel={() => setConfirm(null)}
        onConfirm={() => void confirmDelete()}
      />

      <UndoBar deletion={deletion} onUndo={() => void undoDelete()} onDismiss={() => setDeletion(null)} />

      {viewing
        ? atTopOfPage(
            // The kit pictures what is behind its glass by walking the page, and misses a viewer nested in the
            // page's column for the buttons that hang over the sidebar.
            glass && inBrowser,
            <Lightbox
              files={files}
              index={openIndex}
              dimensions={dimensions}
              onIndexChange={(position) => open(files[position]?.id ?? null)}
              onClose={closeViewer}
              hero={hero}
              onDeleted={onDeleted}
              isFavorite={isFavorite}
              onToggleFavorite={(file) => favoriteAll([file.id], !isFavorite(file))}
              resumeOf={(file) => resume[file.id]}
              onResume={(file, position, duration) => onResume(file.account, file.item.path, position, duration)}
              menuEntries={(file) => fileEntries(file, [file.id], true)}
            />,
          )
        : null}
    </div>
  );
}

function atTopOfPage(move: boolean, node: ReactNode): ReactNode {
  return move ? createPortal(node, document.body) : node;
}

const subscribeToNothing = () => () => {};
