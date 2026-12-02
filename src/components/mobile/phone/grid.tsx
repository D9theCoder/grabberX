"use client";

import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { formatDuration } from "@/components/gallery/format";
import { fileIdOf, tileIds } from "@/components/gallery/sections";
import type { GridSection, GridTile } from "@/components/gallery/sections";
import { useFlip } from "@/components/gallery/use-flip";
import { useHoldSelect } from "@/components/gallery/use-hold-select";
import { useJustOn } from "@/components/gallery/use-just-on";
import { heroTargetOf, waitForElement } from "@/components/gallery/viewer-transition";
import type { HeroTarget } from "@/components/gallery/viewer-transition";
import { CheckIcon, StackIcon, StarIcon } from "@/components/icons";
import {
  GRID_GAP,
  layoutSquares,
  pinchedColumns,
  rowsHeight,
  SECTION_HEADER_HEIGHT,
  squareTileAt,
} from "@/components/mobile/phone/grid-layout";
import type { PhoneMedia } from "@/components/mobile/phone/media";
import { cn } from "@/lib/cn";
import { formatCount } from "@/lib/format";
import { animate, clamp, rubberBand, SPRINGS, springCurve } from "@/lib/motion";
import type { Rect } from "@/lib/motion";

const OVERSCAN = 600;
const PINCH_STEP = 1.3;
const PINCH_COMMIT = 1.12;
const MAX_PINCH_SCALE = 1.5;
const MIN_PINCH_SCALE = 0.6;
const BADGE = "pointer-events-none absolute flex items-center gap-0.5 rounded-sm bg-stage/75 text-[11px] leading-4 text-on-stage tabular-nums";

export interface PhoneGridProps {
  sections: GridSection[];
  columns: number;
  media: PhoneMedia;
  /** Keyed by `fileIdOf(account, path)`. */
  durations: Record<string, number>;
  /** `fileIdOf(account, postKey)`. */
  favorites: ReadonlySet<string>;
  /** Distance of the sticky month headers from the top of the window, as a CSS length. */
  headerTop: string;
  /** The same in pixels, for scrolling at the edge while dragging a selection. */
  topInset?: number;
  renderHeader?: (section: GridSection) => ReactNode;
  onOpen: (tile: number) => void;
  onColumns?: (columns: number) => void;
  /** Lets the viewer find a tile to fly to and from. */
  handle?: Ref<PhoneGridHandle>;
  /** Absent where files can't be selected. `selected` holds file ids. */
  selection?: {
    selecting: boolean;
    selected: ReadonlySet<string>;
    start: () => void;
    change: (next: ReadonlySet<string>) => void;
  };
}

export interface PhoneGridHandle {
  /** The tile's element if it is on screen. */
  tileTarget: (tile: number) => HeroTarget | null;
  /** Scrolls the tile into view if it is not and gives its element once it has been drawn. */
  revealTile: (tile: number) => Promise<HeroTarget | null>;
}

function monthHeader(section: GridSection): ReactNode {
  const files = section.tiles.reduce((sum, tile) => sum + tile.post.items.length, 0);
  return (
    <>
      <h2 className="m-0 min-w-0 truncate text-title">{section.title}</h2>
      <span className="flex-none text-small text-ink-2 tabular-nums">
        {formatCount(files)} {files === 1 ? "file" : "files"}
      </span>
    </>
  );
}

function Tile({
  tile,
  index,
  media,
  duration,
  favorite,
  selecting,
  selected,
  onPress,
}: {
  tile: GridTile;
  index: number;
  media: PhoneMedia;
  duration?: number;
  favorite: boolean;
  selecting: boolean;
  selected: boolean;
  onPress: (index: number) => void;
}) {
  const lead = tile.post.items[0]!;
  const parts = tile.post.items.length;
  const badgePop = useJustOn(favorite);
  return (
    <button
      type="button"
      data-index={index}
      data-name={lead.name}
      aria-label={parts > 1 ? `${lead.name}, ${parts} files` : lead.name}
      aria-pressed={selecting ? selected : undefined}
      onClick={() => onPress(index)}
      onContextMenu={(event) => event.preventDefault()}
      className="relative size-full select-none overflow-hidden bg-sunken p-0 [-webkit-touch-callout:none] transition-[scale] duration-120 data-holding:scale-96 data-holding:duration-400 data-holding:ease-linear motion-reduce:data-holding:scale-100"
    >
      <span className={cn("block size-full transition-[scale] duration-200 ease-out", selected && "scale-90")}>
        <media.Thumb account={tile.account} item={lead} />
      </span>
      {selected ? (
        <span className="motion-fade-in pointer-events-none absolute inset-0 shadow-[inset_0_0_0_2px_var(--color-ink),inset_0_0_0_4px_var(--color-paper)]" />
      ) : null}
      {selecting ? (
        <span
          aria-hidden="true"
          className={cn(
            "motion-fade-in pointer-events-none absolute top-1 left-1 flex size-5.5 items-center justify-center rounded-md border-[1.5px] transition-colors duration-120",
            selected ? "border-ink bg-ink text-on-ink" : "border-on-stage bg-stage/40 text-transparent",
          )}
        >
          <CheckIcon key={String(selected)} className={cn("size-4", selected && "motion-pop-in")} strokeWidth={2.6} />
        </span>
      ) : null}
      {parts > 1 ? (
        <span className={cn(BADGE, "top-1 right-1 px-1.5 py-px")}>
          <StackIcon className="size-3" />
          {parts}
        </span>
      ) : null}
      {lead.kind === "video" ? (
        <span className={cn(BADGE, "right-1 bottom-1 px-1.5 py-px")}>
          {duration !== undefined ? formatDuration(duration) : "Video"}
        </span>
      ) : null}
      {favorite ? (
        <span className={cn(BADGE, "bottom-1 left-1 p-1", badgePop && "motion-pop-in")}>
          <StarIcon className="size-3 fill-current" />
          <span className="sr-only">Favorite</span>
        </span>
      ) : null}
    </button>
  );
}

/**
 * Month sections of square tiles in the window's own scroll, rendering only the rows near the screen. Hold or
 * drag to select works as on the PC; a pinch changes how many tiles go across. Memoized: the viewer changes its
 * screen's state on every swipe, and the grid under it must not render again for that.
 */
export const PhoneGrid = memo(function PhoneGrid({
  sections,
  columns,
  media,
  durations,
  favorites,
  headerTop,
  topInset = 52,
  renderHeader = monthHeader,
  onOpen,
  onColumns,
  handle,
  selection,
}: PhoneGridProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState({ from: -OVERSCAN, to: 2000 });
  const layout = useMemo(() => layoutSquares(sections, width, columns), [sections, width, columns]);
  const tiles = useMemo(() => sections.flatMap((section) => section.tiles), [sections]);
  const sweep = useRef<{ start: number; last: number; remove: boolean; base: ReadonlySet<string> } | null>(null);
  const pinch = useRef<{ distance: number; origin: { x: number; y: number }; scale: number; reorigin: boolean } | null>(null);
  const pinchedAt = useRef(-Infinity);
  const latestColumns = useRef(columns);
  latestColumns.current = columns;

  const selecting = selection?.selecting ?? false;
  const selected = selection?.selected;

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      setWidth(rect.width);
      const from = Math.floor((-rect.top - OVERSCAN) / 200) * 200;
      const to = from + window.innerHeight + 2 * OVERSCAN + 200;
      setView((current) => (current.from === from && current.to === to ? current : { from, to }));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [sections, columns]);

  function applyRange(target: number) {
    const state = sweep.current;
    if (!state || !selection) return;
    const next = new Set(state.base);
    for (let index = Math.min(state.start, target); index <= Math.max(state.start, target); index++) {
      const tile = tiles[index];
      if (!tile) continue;
      for (const id of tileIds(tile)) {
        if (state.remove) next.delete(id);
        else next.add(id);
      }
    }
    selection.change(next);
  }

  const holdRef = useHoldSelect({
    selecting,
    topInset,
    onDragStart: (drag) => {
      const tile = drag.startIndex === null ? undefined : tiles[drag.startIndex];
      if (!selection || drag.startIndex === null || !tile) {
        sweep.current = null;
        return;
      }
      sweep.current = {
        start: drag.startIndex,
        last: drag.startIndex,
        remove: drag.selecting && tileIds(tile).every((id) => selection.selected.has(id)),
        base: selection.selected,
      };
      if (!selection.selecting) selection.start();
      applyRange(drag.startIndex);
    },
    onDragMove: ({ container, x, y }) => {
      const state = sweep.current;
      const rect = container.getBoundingClientRect();
      const target = squareTileAt(layout, x - rect.left, y - rect.top);
      if (!state || target === null || target === state.last) return;
      state.last = target;
      applyRange(target);
    },
  });

  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      return selection ? holdRef(node) : undefined;
    },
    // The selection object is rebuilt on every render; only whether there is one matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [holdRef, Boolean(selection)],
  );

  const onPress = (index: number) => {
    const tile = tiles[index];
    // Fingers leaving a pinch must not count as a tap on whatever is under them.
    if (!tile || performance.now() - pinchedAt.current < 400) return;
    if (!selection || !selecting) {
      onOpen(index);
      return;
    }
    const ids = tileIds(tile);
    const remove = ids.every((id) => selection.selected.has(id));
    const next = new Set(selection.selected);
    for (const id of ids) {
      if (remove) next.delete(id);
      else next.add(id);
    }
    selection.change(next);
  };

  const stride = layout.size + GRID_GAP;

  const drawn = useMemo(() => {
    const rects = new Map<string, Rect>();
    const blocks = layout.blocks.map(({ section, first, bodyTop, rows }) => {
      const fromRow = Math.max(0, Math.floor((view.from - bodyTop) / Math.max(1, stride)));
      const toRow = Math.min(rows - 1, Math.floor((view.to - bodyTop) / Math.max(1, stride)));
      const shown = width === 0 ? [] : section.tiles.slice(fromRow * columns, Math.max(0, (toRow + 1) * columns));
      const entries = shown.map((tile, offset) => {
        const at = fromRow * columns + offset;
        const id = fileIdOf(tile.account, tile.post.items[0]!.path);
        const rect = { left: (at % columns) * stride, top: Math.floor(at / columns) * stride, width: layout.size, height: layout.size };
        rects.set(id, { ...rect, top: rect.top + bodyTop });
        return { tile, id, index: first + at, rect };
      });
      return { section, entries, rows };
    });
    return { blocks, rects };
  }, [layout, view, stride, width, columns]);

  const flip = useFlip(rootRef, drawn.rects, { resetKey: width, anchorKey: columns });

  const tileElement = useCallback((tile: number) => {
    const button = rootRef.current?.querySelector<HTMLElement>(`button[data-index="${tile}"]`);
    return (button?.closest("[data-tile-id]") as HTMLElement | null) ?? null;
  }, []);

  useImperativeHandle(
    handle,
    () => ({
      tileTarget: (tile) => heroTargetOf(tileElement(tile)),
      revealTile: async (tile) => {
        const root = rootRef.current;
        const block = layout.blocks.findLast((candidate) => candidate.first <= tile);
        if (!root || !block || layout.size <= 0) return null;
        const at = tile - block.first;
        const top = root.getBoundingClientRect().top + block.bodyTop + Math.floor(at / columns) * stride;
        const clear = topInset + 56;
        if (top < clear || top + layout.size > window.innerHeight - 72) {
          window.scrollTo({ top: window.scrollY + top - (window.innerHeight - layout.size) / 2, behavior: "instant" });
        }
        return heroTargetOf(await waitForElement(() => tileElement(tile)));
      },
    }),
    [layout, columns, stride, topInset, tileElement],
  );

  useEffect(() => {
    const root = rootRef.current;
    if (!root || !onColumns) return;
    const spread = (touches: TouchList) => Math.hypot(touches[0]!.clientX - touches[1]!.clientX, touches[0]!.clientY - touches[1]!.clientY);

    const settleBack = (scale: number) => {
      const spring = springCurve(SPRINGS.release);
      root.style.transform = "";
      root.style.transformOrigin = "";
      animate(root, [{ transform: `scale(${scale})` }, { transform: "scale(1)" }], { duration: spring.duration, easing: spring.easing });
    };

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const rect = root.getBoundingClientRect();
      const x = (event.touches[0]!.clientX + event.touches[1]!.clientX) / 2 - rect.left;
      const y = (event.touches[0]!.clientY + event.touches[1]!.clientY) / 2 - rect.top;
      pinch.current = { distance: spread(event.touches), origin: { x, y }, scale: 1, reorigin: false };
      pinchedAt.current = performance.now();
      root.style.transformOrigin = `${x}px ${y}px`;
    };

    const onMove = (event: TouchEvent) => {
      const current = pinch.current;
      if (!current || event.touches.length !== 2) return;
      event.preventDefault();
      if (current.reorigin) {
        const rect = root.getBoundingClientRect();
        current.origin = {
          x: (event.touches[0]!.clientX + event.touches[1]!.clientX) / 2 - rect.left,
          y: (event.touches[0]!.clientY + event.touches[1]!.clientY) / 2 - rect.top,
        };
        root.style.transformOrigin = `${current.origin.x}px ${current.origin.y}px`;
        current.reorigin = false;
      }
      const ratio = spread(event.touches) / current.distance;
      const next = pinchedColumns(latestColumns.current, ratio);
      const blocked = next === latestColumns.current;
      if (!blocked && (ratio >= PINCH_STEP || ratio <= 1 / PINCH_STEP)) {
        const origin = current.origin;
        flip.prime({
          scale: current.scale,
          origin,
          clear: () => {
            root.style.transform = "";
          },
        });
        navigator.vibrate?.(8);
        current.distance = spread(event.touches);
        current.scale = 1;
        current.reorigin = true;
        onColumns(next);
        return;
      }
      const shown = blocked ? 1 + Math.sign(ratio - 1) * rubberBand(Math.abs(ratio - 1), 0.3) : clamp(ratio, MIN_PINCH_SCALE, MAX_PINCH_SCALE);
      current.scale = shown;
      root.style.transform = `scale(${shown})`;
    };

    const onEnd = (event: TouchEvent) => {
      const current = pinch.current;
      if (!current || event.touches.length >= 2) return;
      pinch.current = null;
      pinchedAt.current = performance.now();
      const next = pinchedColumns(latestColumns.current, current.scale);
      if (next !== latestColumns.current && (current.scale >= PINCH_COMMIT || current.scale <= 1 / PINCH_COMMIT)) {
        flip.prime({
          scale: current.scale,
          origin: current.origin,
          clear: () => {
            root.style.transform = "";
            root.style.transformOrigin = "";
          },
        });
        navigator.vibrate?.(8);
        onColumns(next);
        return;
      }
      settleBack(current.scale);
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd);
    root.addEventListener("touchcancel", onEnd);
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onEnd);
    };
  }, [onColumns, flip]);

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`${tiles.length} ${tiles.length === 1 ? "item" : "items"}`}
      className="touch-pan-y select-none [overflow-anchor:none]"
    >
      {drawn.blocks.map(({ section, entries, rows }) => (
        <section key={section.id} aria-label={section.title}>
          <div
            className="sticky z-10 flex items-center justify-between gap-2 bg-paper px-4"
            style={{ top: headerTop, height: SECTION_HEADER_HEIGHT }}
          >
            {renderHeader(section)}
          </div>
          <div className="relative" style={{ height: rowsHeight(rows, layout.size) }}>
            {entries.map(({ tile, id, index, rect }) => {
              const ids = selecting && selected ? tileIds(tile) : null;
              return (
                <div
                  key={id}
                  data-tile-id={id}
                  className="absolute"
                  style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
                >
                  <Tile
                    tile={tile}
                    index={index}
                    media={media}
                    duration={durations[id]}
                    favorite={favorites.has(fileIdOf(tile.account, tile.post.key))}
                    selecting={selecting}
                    selected={ids !== null && ids.every((file) => selected!.has(file))}
                    onPress={onPress}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
});
