"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { KeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { useContextMenu } from "@/components/context-menu";
import type { MenuEntry } from "@/components/context-menu";
import {
  copyImage,
  copyPaths,
  deleteSelection,
  downloadFiles,
  openWithApp,
  showInFolder,
} from "@/components/gallery/file-actions";
import { ExpandIcon, TrashIcon } from "@/components/gallery/gallery-icons";
import type { PostRef } from "@/components/gallery/gallery-state";
import { centreOf, heldShift, nearestInRow, rowOfIndex, tileAt, visibleRows } from "@grabberx/shared/gallery/layout";
import type { Row } from "@grabberx/shared/gallery/layout";
import { Lightbox } from "@/components/gallery/lightbox";
import type { LightboxHero } from "@/components/gallery/lightbox";
import { MonthRail } from "@/components/gallery/month-rail";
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
import type { HoldSelectDrag } from "@/components/gallery/use-hold-select";
import { CopyIcon, DownloadIcon, FolderIcon, OpenIcon, SelectIcon, StarIcon } from "@/components/icons";
import { useGlass } from "@/components/look-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { GlassBar } from "@/components/ui/glass";
import { usePresence } from "@/components/use-presence";
import { cn } from "@/lib/cn";
import { formatCount } from "@grabberx/shared/lib/format";
import type { ResumePoint } from "@grabberx/shared/lib/gallery";
import { WHEEL_STEP_START, wheelStep } from "@/lib/motion";
import type { Rect } from "@/lib/motion";

function deleteTitle(ids: readonly string[]): string {
  return ids.length === 1 ? `Delete ${baseName(ids[0]!)}?` : `Delete ${formatCount(ids.length)} files?`;
}

function deleteBody(count: number): string {
  const one = count === 1;
  const fate = typeof window !== "undefined" && window.gatherShell
    ? one ? "It moves to the Recycle Bin." : "They move to the Recycle Bin."
    : one ? "It is deleted for good." : "They are deleted for good.";
  const them = one ? "it" : "them";
  return `${fate} grabberX still remembers ${them} in the archive, so a later update will not download ${them} again.`;
}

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
  /** The sticky bar above the grid. */
  toolbar?: (select: { selecting: boolean; toggle: () => void }) => ReactNode;
  /** Gives the grid the page's side padding, for a page that has none of its own. */
  inset?: boolean;
  sectionTitle?: (section: GridSection) => ReactNode;
  sectionExtra?: (section: GridSection) => ReactNode;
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
  toolbar,
  inset = false,
  sectionTitle,
  sectionExtra,
  empty,
  notice,
  monthRail = false,
  urlParam = false,
  initialFileId,
  viewKey = "",
  maxZipFiles = DEFAULT_MAX_ZIP_FILES,
  maxZipBytes = DEFAULT_MAX_ZIP_BYTES,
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
  const confirmRef = useRef<HTMLDivElement>(null);
  const { shown: confirmShown } = usePresence(confirm, confirmRef);
  const glass = useGlass();
  // False on the server and while hydrating, where there is no body to move anything to.
  const inBrowser = useSyncExternalStore(subscribeToNothing, () => true, () => false);
  // The last files asked about, so the glass dialog keeps its words while it leaves.
  const [asked, setAsked] = useState<string[]>([]);
  if (confirm && confirm !== asked) setAsked(confirm);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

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

  const targetHeight = width < NARROW_WIDTH ? NARROW_ROW_HEIGHT : rowHeight;
  const layout = useMemo(
    () =>
      layoutSections(pruned, {
        aspectOf: (tile) => {
          const first = tile.post.items[0]!;
          const size = dimensions[fileIdOf(tile.account, first.path)];
          if (size) return size[0] / size[1];
          return first.kind === "video" ? VIDEO_ASPECT : DEFAULT_ASPECT;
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

  const selectedBytes = useMemo(() => {
    let sum = 0;
    for (const id of selected) sum += filesById.get(id)?.item.size ?? 0;
    return sum;
  }, [selected, filesById]);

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
      setToolbarHeight(bar.current?.offsetHeight ?? 0);
    });
    observer.observe(element);
    if (bar.current) observer.observe(bar.current);
    setWidth(element.clientWidth);
    setToolbarHeight(bar.current?.offsetHeight ?? 0);
    return () => observer.disconnect();
  }, [hasToolbar]);

  // Scrolling re-renders only when the rows near the viewport or the month in view change, not on every frame.
  const updateRange = useCallback(() => {
    const element = container.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const from = -top - OVERSCAN;
    const to = -top + window.innerHeight + OVERSCAN;
    const shownNow = shownRowStarts(rows, from, to);
    setRange((current) => {
      const before = shownRowStarts(rows, current.from, current.to);
      const same = before.size === shownNow.size && [...before].every((start) => shownNow.has(start));
      return same ? current : { from, to };
    });
    setCurrentMonth(monthAt(blocks, -top + (bar.current?.offsetHeight ?? 0) + HEADER_HEIGHT));
  }, [rows, blocks]);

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
    const next = { key, rows, ids: tiles.map((tile) => fileIdOf(tile.account, tile.post.items[0]!.path)) };
    held.current = next;
    const element = container.current;
    if (!element || !before || before.key !== key || before.rows === rows) return;
    const viewTop = -element.getBoundingClientRect().top + (bar.current?.offsetHeight ?? 0);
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
        const id = fileIdOf(tile.account, tile.post.items[0]!.path);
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

  useEffect(() => {
    if (!wantFocus.current) return;
    const tile = container.current?.querySelector<HTMLElement>(`[data-index="${clampedActive}"]`);
    if (tile) {
      tile.focus({ preventScroll: true });
      wantFocus.current = false;
    }
  }, [clampedActive, shown, viewing]);

  // A file that left the view (filter, delete) leaves the selection too.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const kept = [...current].filter((id) => filesById.has(id));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [filesById]);

  const open = useCallback(
    (id: string | null) => {
      if (id !== null) heroArmed.current = true;
      setOpenId(id);
      if (!urlParam) return;
      const url = new URL(window.location.href);
      if (id === null) url.searchParams.delete("file");
      else url.searchParams.set("file", id.slice(id.indexOf("/") + 1));
      window.history.replaceState(window.history.state, "", url);
    },
    [urlParam],
  );

  function gridTop(): number {
    return (container.current?.getBoundingClientRect().top ?? 0) + window.scrollY;
  }

  function moveTo(next: number) {
    const target = Math.max(0, Math.min(tiles.length - 1, next));
    const row = rowOfIndex(rows, target);
    const covered = bar.current?.offsetHeight ?? 0;
    if (row) {
      const top = gridTop() + row.top;
      if (top < window.scrollY + covered + 8 || top + row.height > window.scrollY + window.innerHeight - 8) {
        window.scrollTo({ top: top - Math.max(covered + 8, window.innerHeight / 3) });
      }
    }
    wantFocus.current = true;
    setActive(target);
  }

  function jumpToMonth(id: string) {
    const block = blocks.find((entry) => entry.section.id === id);
    if (!block) return;
    window.scrollTo({ top: gridTop() + block.top - (bar.current?.offsetHeight ?? 0) - 8 });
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

  const onPress = useCallback(
    (index: number, event: ReactMouseEvent) => {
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
    },
    // selectRange and toggleTile only touch state setters and `tiles`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tiles, selecting, open],
  );

  const toggleFavoriteNow = useCallback(
    (index: number) => {
      const tile = tiles[index];
      if (!tile) return;
      const ref = { account: tile.account, key: tile.post.key };
      onFavorite([ref], !favorites.has(fileIdOf(ref.account, ref.key)));
    },
    [tiles, favorites, onFavorite],
  );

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

  const say = useCallback((text: string) => setMessage(text), []);

  const filesOf = useCallback(
    (ids: readonly string[]) => ids.flatMap((id) => filesById.get(id) ?? []),
    [filesById],
  );

  const byAccount = useCallback(
    (ids: readonly string[]) => {
      const groups = new Map<string, string[]>();
      for (const file of filesOf(ids)) {
        let paths = groups.get(file.account);
        if (!paths) groups.set(file.account, (paths = []));
        paths.push(file.item.path);
      }
      return groups;
    },
    [filesOf],
  );

  const favoriteAll = useCallback(
    (ids: readonly string[], on: boolean) => {
      const refs = new Map(
        filesOf(ids).map((file) => [
          fileIdOf(file.account, file.postKey),
          { account: file.account, key: file.postKey },
        ]),
      );
      onFavorite([...refs.values()], on);
    },
    [filesOf, onFavorite],
  );

  const zipProblemFor = useCallback(
    (ids: readonly string[]): string | null => {
      if (ids.length <= 1) return null;
      if (byAccount(ids).size > 1) return "Choose files from one account to download them together.";
      if (ids.length > maxZipFiles) return `Choose ${formatCount(maxZipFiles)} files or fewer for one zip.`;
      const bytes = filesOf(ids).reduce((sum, file) => sum + file.item.size, 0);
      if (bytes > maxZipBytes) return "Those files are over 4 GB together. Choose fewer.";
      return null;
    },
    [byAccount, filesOf, maxZipFiles, maxZipBytes],
  );

  const download = useCallback(
    (ids: readonly string[]) => {
      const problem = zipProblemFor(ids);
      if (problem) {
        say(problem);
        return;
      }
      for (const [account, paths] of byAccount(ids)) downloadFiles(account, "", paths);
    },
    [byAccount, say, zipProblemFor],
  );

  const run = useCallback(
    (label: string, task: () => Promise<unknown>) => {
      void task().catch((error: unknown) => {
        console.error(error);
        say(`${label} didn't work.`);
      });
    },
    [say],
  );

  const copyPathsOf = useCallback(
    (ids: readonly string[]) =>
      run("Copying the paths", async () => {
        const count = await copyPaths(filesOf(ids).map((file) => ({ account: file.account, path: file.item.path })));
        say(count === 1 ? "Path copied" : `${formatCount(count)} paths copied`);
      }),
    [filesOf, run, say],
  );

  const requestDelete = useCallback(
    (ids: readonly string[]) => {
      const localOnly = ids.filter((id) => !filesById.get(id)?.item.remote);
      if (localOnly.length === 0) {
        say("Drive-only files aren't on this PC and aren't deleted.");
        return;
      }
      setConfirm(localOnly);
    },
    [filesById, say],
  );

  /** The menu of one tile or of the viewer's file; `ids` are every file the download, copy and delete items cover. */
  const fileEntries = useCallback(
    (file: FileRef, ids: string[], inViewer: boolean): MenuEntry[] => {
      const desktop = Boolean(window.gatherShell);
      const { account, item } = file;
      const favorite = favorites.has(fileIdOf(account, file.postKey));
      const many = ids.length > 1;
      const count = `${formatCount(ids.length)} files`;
      const isSelected = selecting && ids.every((id) => selected.has(id));
      const anyLocal = ids.some((id) => !filesById.get(id)?.item.remote);
      const entries: MenuEntry[] = [];
      if (!inViewer) entries.push({ label: "Open", icon: <ExpandIcon />, shortcut: "Enter", onSelect: () => open(file.id) });
      entries.push(
        {
          label: favorite ? "Remove from favorites" : "Add to favorites",
          icon: <StarIcon fill={favorite ? "currentColor" : "none"} />,
          shortcut: inViewer ? "L" : undefined,
          onSelect: () => favoriteAll([file.id], !favorite),
        },
        "separator",
      );
      if (!item.remote || !desktop) {
        entries.push({
          label: desktop ? "Open with default app" : "Open in new tab",
          icon: <OpenIcon />,
          onSelect: () => run("Opening the file", () => openWithApp(account, "", item.path)),
        });
      }
      if (!item.remote) {
        entries.push({
          label: desktop ? "Show in folder" : "Open account folder",
          icon: <FolderIcon />,
          onSelect: () => run("Opening the folder", () => showInFolder(account, "", item.path)),
        });
      }
      entries.push({ label: many ? `Download ${count}` : "Download", icon: <DownloadIcon />, onSelect: () => download(ids) });
      if (item.kind === "image") {
        entries.push({
          label: "Copy image",
          icon: <CopyIcon />,
          onSelect: () => run("Copying the image", async () => {
            await copyImage(account, "", item.path);
            say("Image copied");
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
        if (anyLocal) {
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
    },
    [favorites, selecting, selected, filesById, open, favoriteAll, run, download, copyPathsOf, say, startSelecting, requestDelete],
  );

  const bulkEntries = useCallback(
    (ids: string[]): MenuEntry[] => {
      const count = formatCount(ids.length);
      const localCount = ids.filter((id) => !filesById.get(id)?.item.remote).length;
      const entries: MenuEntry[] = [
        { label: `Add ${count} to favorites`, icon: <StarIcon />, onSelect: () => favoriteAll(ids, true) },
        { label: `Download ${count} files`, icon: <DownloadIcon />, onSelect: () => download(ids) },
      ];
      if (localCount > 0) {
        entries.push({ label: `Copy ${count} paths`, icon: <CopyIcon />, onSelect: () => copyPathsOf(ids) });
      }
      entries.push({ label: "Clear selection", icon: <SelectIcon />, onSelect: () => setSelected(new Set()) });
      if (localCount > 0) {
        entries.push("separator", {
          label: `Delete ${formatCount(localCount)} ${localCount === 1 ? "file" : "files"}`,
          icon: <TrashIcon />,
          shortcut: "Del",
          danger: true,
          onSelect: () => requestDelete(ids),
        });
      }
      return entries;
    },
    [filesById, favoriteAll, download, copyPathsOf, requestDelete],
  );

  const tileMenuNow = useCallback(
    (index: number, event: ReactMouseEvent) => {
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
    },
    [tiles, filesById, selecting, selected, menu, bulkEntries, fileEntries],
  );

  // Every tile gets these two. They change with the selection and the favorites, but only read them on a click,
  // so the tiles get stable wrappers: otherwise a drag-select re-renders every drawn tile on every pointer move.
  const tileHandlers = useRef({ tileMenuNow, toggleFavoriteNow });
  useLayoutEffect(() => {
    tileHandlers.current = { tileMenuNow, toggleFavoriteNow };
  }, [tileMenuNow, toggleFavoriteNow]);
  const onTileMenu = useCallback(
    (index: number, event: ReactMouseEvent) => tileHandlers.current.tileMenuNow(index, event),
    [],
  );
  const onToggleFavorite = useCallback((index: number) => tileHandlers.current.toggleFavoriteNow(index), []);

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
      { label: "Download all", icon: <DownloadIcon />, disabled: ids.length === 0, onSelect: () => download(ids) },
    ];
    if (accounts.length === 1) {
      entries.push({
        label: "Open account folder",
        icon: <FolderIcon />,
        onSelect: () =>
          run("Opening the folder", async () => {
            const response = await fetch("/api/open-folder", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ folder: accounts[0] }),
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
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
      let problem: string | undefined;
      for (const [account, paths] of byAccount(confirm)) {
        const outcome = await deleteSelection(account, "", paths);
        deleted.push(...outcome.deleted.map((path) => fileIdOf(account, path)));
        problem = outcome.error ?? problem;
      }
      if (deleted.length > 0) {
        setRemoved((current) => new Set([...current, ...deleted]));
        const gone = new Set(deleted);
        setSelected((current) => new Set([...current].filter((id) => !gone.has(id))));
        router.refresh();
      }
      say(
        problem ??
          (deleted.length === 1 ? `Deleted ${baseName(deleted[0]!)}` : `Deleted ${formatCount(deleted.length)} files`),
      );
      setConfirm(null);
    } finally {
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

  const hero = useMemo<LightboxHero>(
    () => ({
      open: (file) => {
        if (!heroArmed.current) return null;
        const target = heroTargetOf(tileElement(file.tile));
        if (!target || target.rect.top + target.rect.height < 0 || target.rect.top > window.innerHeight) return null;
        return target;
      },
      close: async (file) => {
        // The page's scrollbar comes back when the viewer lets go of it, which moves the tiles; let that settle first.
        await waitForElement(() => null, 2);
        const row = rowOfIndex(rows, file.tile);
        const covered = bar.current?.offsetHeight ?? 0;
        if (row) {
          const top = gridTop() + row.top;
          if (top < window.scrollY + covered + 8 || top + row.height > window.scrollY + window.innerHeight - 8) {
            window.scrollTo({ top: top - Math.max(covered + 8, window.innerHeight / 3), behavior: "instant" });
          }
        }
        return heroTargetOf(await waitForElement(() => tileElement(file.tile)));
      },
    }),
    // gridTop only reads refs; rows is the one thing that changes what a tile's place is.
    [rows, tileElement],
  );

  function closeViewer() {
    const file = files[openIndex];
    if (file) moveTo(file.tile);
    open(null);
  }

  function onDeleted(id: string) {
    const position = files.findIndex((file) => file.id === id);
    setRemoved((current) => new Set(current).add(id));
    const remaining = files.filter((file) => file.id !== id);
    open(remaining[Math.min(position, remaining.length - 1)]?.id ?? null);
    router.refresh();
  }

  const selectedCount = selected.size;
  // Memoised: a drag-select or a scroll re-renders the grid often, and this walks the whole selection.
  const zipProblem = useMemo(
    () => (selected.size > 1 ? zipProblemFor([...selected]) : null),
    [selected, zipProblemFor],
  );

  return (
    <div className="flex flex-col">
      {toolbar ? (
        <div
          ref={bar}
          data-toolbar
          className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-line bg-paper px-4 py-2 sm:px-6"
        >
          <GlassBar>{toolbar({ selecting, toggle: () => (selecting ? stopSelecting() : startSelecting()) })}</GlassBar>
        </div>
      ) : null}

      <div className="flex items-start">
        <div className={cn("flex min-w-0 flex-1 flex-col gap-3", inset && "px-4 pt-5 sm:px-6")}>
          {tiles.length === 0 ? <p className="m-0 text-body text-ink-2">{empty}</p> : null}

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
                <section key={block.section.id} aria-label={block.section.title}>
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
              count={selectedCount}
              bytes={selectedBytes}
              zipProblem={zipProblem}
              onSelectAll={() => setSelected(new Set(files.map((file) => file.id)))}
              onClear={() => setSelected(new Set())}
              onFavorite={() => favoriteAll([...selected], true)}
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

      {glass ? (
        <Alert
          open={confirm !== null}
          title={deleteTitle(asked)}
          confirmLabel="Delete"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void confirmDelete()}
        >
          {deleteBody(asked.length)}
        </Alert>
      ) : confirmShown ? (
        <div
          ref={confirmRef}
          className="motion-fade-in fixed inset-0 z-40 flex items-center justify-center bg-paper/80 p-4"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) setConfirm(null);
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="bulk-delete-title"
            aria-describedby="bulk-delete-body"
            className="motion-dialog-in w-full max-w-md rounded-lg border border-line-strong bg-surface p-6"
          >
            <h2 id="bulk-delete-title" className="m-0 text-title break-all">
              {deleteTitle(confirmShown)}
            </h2>
            <p id="bulk-delete-body" className="mt-2 mb-0 text-body text-ink-2">
              {deleteBody(confirmShown.length)}
            </p>
            <div className="mt-6 flex justify-end gap-3">
              <Button variant="secondary" autoFocus onClick={() => setConfirm(null)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="secondary" className="text-danger" loading={busy} onClick={() => void confirmDelete()}>
                Delete
              </Button>
            </div>
          </div>
        </div>
      ) : null}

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
              isFavorite={(file) => favorites.has(fileIdOf(file.account, file.postKey))}
              onToggleFavorite={(file) =>
                favoriteAll([file.id], !favorites.has(fileIdOf(file.account, file.postKey)))
              }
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
