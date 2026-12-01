"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { formatDuration } from "@/components/gallery/format";
import { fileIdOf, tileIds } from "@/components/gallery/sections";
import type { GridSection, GridTile } from "@/components/gallery/sections";
import { useHoldSelect } from "@/components/gallery/use-hold-select";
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

const OVERSCAN = 600;
const PINCH_STEP = 1.3;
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
  /** Absent where files can't be selected. `selected` holds file ids. */
  selection?: {
    selecting: boolean;
    selected: ReadonlySet<string>;
    start: () => void;
    change: (next: ReadonlySet<string>) => void;
  };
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
      <media.Thumb account={tile.account} item={lead} />
      {selected ? (
        <span className="pointer-events-none absolute inset-0 shadow-[inset_0_0_0_2px_var(--color-ink),inset_0_0_0_4px_var(--color-paper)]" />
      ) : null}
      {selecting ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute top-1 left-1 flex size-5.5 items-center justify-center rounded-md border-[1.5px]",
            selected ? "border-ink bg-ink text-on-ink" : "border-on-stage bg-stage/40 text-transparent",
          )}
        >
          <CheckIcon className="size-4" strokeWidth={2.6} />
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
        <span className={cn(BADGE, "bottom-1 left-1 p-1")}>
          <StarIcon className="size-3 fill-current" />
          <span className="sr-only">Favorite</span>
        </span>
      ) : null}
    </button>
  );
}

/**
 * Month sections of square tiles in the window's own scroll, rendering only the rows near the screen. Hold or
 * drag to select works as on the PC; a pinch changes how many tiles go across.
 */
export function PhoneGrid({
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
  selection,
}: PhoneGridProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState({ from: -OVERSCAN, to: 2000 });
  const layout = useMemo(() => layoutSquares(sections, width, columns), [sections, width, columns]);
  const tiles = useMemo(() => sections.flatMap((section) => section.tiles), [sections]);
  const sweep = useRef<{ start: number; last: number; remove: boolean; base: ReadonlySet<string> } | null>(null);
  const pinch = useRef<number | null>(null);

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
    if (!tile) return;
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

  return (
    <div
      ref={ref}
      role="group"
      aria-label={`${tiles.length} ${tiles.length === 1 ? "item" : "items"}`}
      aria-multiselectable={selecting || undefined}
      className="touch-pan-y select-none"
      onTouchStart={(event) => {
        const [a, b] = [event.touches[0], event.touches[1]];
        pinch.current = a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : null;
      }}
      onTouchMove={(event) => {
        const [a, b] = [event.touches[0], event.touches[1]];
        if (!onColumns || pinch.current === null || !a || !b) return;
        const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        const ratio = distance / pinch.current;
        if (ratio < PINCH_STEP && ratio > 1 / PINCH_STEP) return;
        pinch.current = distance;
        onColumns(pinchedColumns(columns, ratio));
      }}
    >
      {layout.blocks.map(({ section, first, bodyTop, rows }) => {
        const fromRow = Math.max(0, Math.floor((view.from - bodyTop) / Math.max(1, stride)));
        const toRow = Math.min(rows - 1, Math.floor((view.to - bodyTop) / Math.max(1, stride)));
        const shown = width === 0 ? [] : section.tiles.slice(fromRow * columns, Math.max(0, (toRow + 1) * columns));
        return (
          <section key={section.id} aria-label={section.title}>
            <div
              className="sticky z-10 flex items-center justify-between gap-2 bg-paper px-4"
              style={{ top: headerTop, height: SECTION_HEADER_HEIGHT }}
            >
              {renderHeader(section)}
            </div>
            <div className="relative" style={{ height: rowsHeight(rows, layout.size) }}>
              {shown.map((tile, offset) => {
                const at = fromRow * columns + offset;
                const lead = tile.post.items[0]!;
                const ids = selecting && selected ? tileIds(tile) : null;
                return (
                  <div
                    key={fileIdOf(tile.account, lead.path)}
                    className="absolute"
                    style={{
                      top: Math.floor(at / columns) * stride,
                      left: (at % columns) * stride,
                      width: layout.size,
                      height: layout.size,
                    }}
                  >
                    <Tile
                      tile={tile}
                      index={first + at}
                      media={media}
                      duration={durations[fileIdOf(tile.account, lead.path)]}
                      favorite={favorites.has(fileIdOf(tile.account, tile.post.key))}
                      selecting={selecting}
                      selected={ids !== null && ids.every((id) => selected!.has(id))}
                      onPress={onPress}
                    />
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
