"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import type { ViewerFile } from "@grabberx/shared/gallery/sections";
import { cn } from "@/lib/cn";
import { animate, clamp, decayedVelocity, matrixOf, smoothToward, stripWheel, STRIP_WHEEL_START, VelocityTracker } from "@/lib/motion";

/** Quiet time after the last scroll event before a scrub counts as over. */
const SETTLE_MS = 140;
const DRAG_THRESHOLD = 4;
const GLIDE_MS = 325;
const GLIDE_STOP = 0.05;
/** How quickly a spinning wheel's strip closes in on where the wheel has sent it. */
const WHEEL_GLIDE_MS = 80;
/** The drawn frames change only every so many files, so most scroll events redraw nothing but the two that swap places. */
const WINDOW_STEP = 8;

interface Layout {
  offsets: number[];
  widths: number[];
  total: number;
}

function layoutOf(files: readonly ViewerFile[], widthOf: (file: ViewerFile) => number, gapOf: (before: ViewerFile, file: ViewerFile) => number): Layout {
  const offsets: number[] = [];
  const widths: number[] = [];
  let at = 0;
  files.forEach((file, position) => {
    if (position > 0) at += gapOf(files[position - 1]!, file);
    const width = widthOf(file);
    offsets.push(at);
    widths.push(width);
    at += width;
  });
  return { offsets, widths, total: at };
}

/** The last frame that starts at or before `x`. */
function frameAt(offsets: readonly number[], x: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (offsets[middle]! <= x) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * The files around the current one, with the current one in the middle. Scrolling it by hand (swipe, wheel or a
 * mouse drag) walks through the files: whatever passes the middle becomes current. Only the frames near the middle
 * are drawn, so an account of any size scrolls the same.
 */
export function Filmstrip({
  files,
  index,
  height,
  widthOf,
  gapOf,
  labelOf,
  renderThumb,
  onPick,
  onScrub,
  className,
}: {
  files: readonly ViewerFile[];
  index: number;
  height: number;
  widthOf: (file: ViewerFile) => number;
  gapOf: (before: ViewerFile, file: ViewerFile) => number;
  /** This and `renderThumb` must keep their identity, or every frame is drawn again for each file that passes. */
  labelOf: (file: ViewerFile, position: number) => string;
  renderThumb: (file: ViewerFile) => ReactNode;
  onPick: (position: number) => void;
  /** True while the strip is scrolled by hand, so the viewer can show each passing file cheaply. */
  onScrub?: (scrubbing: boolean) => void;
  className?: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [middle, setMiddle] = useState(index);
  const layout = useMemo(() => layoutOf(files, widthOf, gapOf), [files, widthOf, gapOf]);

  const byHand = useRef(false);
  const held = useRef(false);
  const scrubbing = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glide = useRef(0);
  const turn = useRef<Animation | null>(null);
  const wheel = useRef(STRIP_WHEEL_START);
  /** The file a spinning wheel is heading for. */
  const heading = useRef<number | null>(null);
  const drag = useRef<{ pointerId: number; x: number; scroll: number; moved: boolean; tracker: VelocityTracker } | null>(null);
  const dragged = useRef(false);
  const shownIndex = useRef<number | null>(null);
  const latest = useRef({ index, layout, onPick, onScrub, count: files.length });
  latest.current = { index, layout, onPick, onScrub, count: files.length };

  const centreOf = (position: number) => {
    const { offsets, widths } = latest.current.layout;
    return (offsets[position] ?? 0) + (widths[position] ?? 0) / 2;
  };

  function scrub(on: boolean) {
    if (scrubbing.current === on) return;
    scrubbing.current = on;
    latest.current.onScrub?.(on);
  }

  function stopGlide() {
    cancelAnimationFrame(glide.current);
    heading.current = null;
  }

  /** Follows the wheel like a flick on the phone: the strip runs after the file it is heading for, and passes the rest. */
  function glideTo(position: number) {
    const running = heading.current !== null;
    heading.current = position;
    byHand.current = true;
    held.current = true;
    if (running) return;
    cancelAnimationFrame(glide.current);
    let last = performance.now();
    let at = strip.current?.scrollLeft ?? 0;
    const step = (now: number) => {
      const element = strip.current;
      if (!element || heading.current === null) return;
      const target = centreOf(heading.current);
      at = smoothToward(at, target, now - last, WHEEL_GLIDE_MS);
      last = now;
      const there = Math.abs(target - at) < 1;
      element.scrollLeft = there ? target : at;
      if (!there) {
        glide.current = requestAnimationFrame(step);
        return;
      }
      heading.current = null;
      held.current = false;
      settleSoon();
    };
    glide.current = requestAnimationFrame(step);
  }

  /** Ends a hand scroll: the current frame eases back to the exact middle. */
  function settle() {
    settleTimer.current = null;
    if (held.current) return;
    scrub(false);
    if (!byHand.current) return;
    byHand.current = false;
    strip.current?.scrollTo({ left: centreOf(latest.current.index), behavior: "smooth" });
  }

  function settleSoon() {
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(settle, SETTLE_MS);
  }

  function onScroll() {
    const element = strip.current;
    if (!element) return;
    const { offsets } = latest.current.layout;
    const found = frameAt(offsets, element.scrollLeft);
    setMiddle(Math.round(found / WINDOW_STEP) * WINDOW_STEP);
    if (!byHand.current) return;
    if (found !== latest.current.index) {
      scrub(true);
      latest.current.index = found;
      latest.current.onPick(found);
    }
    settleSoon();
  }

  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = strip.current;
    const previous = shownIndex.current;
    shownIndex.current = index;
    // A scrub moved the index itself; moving the strip again would fight the hand.
    if (!element || width === 0 || byHand.current) return;
    const before = element.scrollLeft;
    // Where the last turn still is. Starting from there, and at speed, is what makes quick turns one movement.
    const under = content.current && turn.current?.playState === "running" ? matrixOf(content.current).m41 : 0;
    turn.current?.cancel();
    turn.current = null;
    element.scrollLeft = centreOf(index);
    setMiddle(Math.round(index / WINDOW_STEP) * WINDOW_STEP);
    const moved = element.scrollLeft - before + under;
    if (previous === null || Math.abs(moved) < 1 || Math.abs(moved) > width || !content.current) return;
    turn.current = animate(content.current, [{ transform: `translate3d(${moved}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }]);
    // centreOf reads the layout through a ref; these three are what move the current frame.
  }, [index, layout, width]);

  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
        stopGlide();
        held.current = false;
        byHand.current = true;
        return;
      }
      event.preventDefault();
      const { state, files: step, spinning } = stripWheel(wheel.current, event, event.timeStamp);
      wheel.current = state;
      if (step !== 0) {
        const next = clamp((heading.current ?? latest.current.index) + step, 0, latest.current.count - 1);
        if (spinning || heading.current !== null) {
          glideTo(next);
          return;
        }
        stopGlide();
        held.current = false;
        byHand.current = false;
        if (next !== latest.current.index) latest.current.onPick(next);
        return;
      }
      stopGlide();
      held.current = false;
      byHand.current = true;
      element.scrollLeft += event.deltaY;
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
    // Everything these read is in a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const press = useCallback((position: number) => {
    cancelAnimationFrame(glide.current);
    heading.current = null;
    byHand.current = false;
    held.current = false;
    // A click can land while a scroll is still settling, which would then never say it is over.
    if (scrubbing.current) {
      scrubbing.current = false;
      latest.current.onScrub?.(false);
    }
    latest.current.onPick(position);
  }, []);

  useEffect(
    () => () => {
      if (settleTimer.current) clearTimeout(settleTimer.current);
      cancelAnimationFrame(glide.current);
    },
    [],
  );

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (heading.current !== null) {
      held.current = false;
      settleSoon();
    }
    stopGlide();
    dragged.current = false;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const tracker = new VelocityTracker();
    tracker.push(event.clientX, 0, event.timeStamp);
    drag.current = { pointerId: event.pointerId, x: event.clientX, scroll: event.currentTarget.scrollLeft, moved: false, tracker };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const distance = event.clientX - current.x;
    if (!current.moved) {
      if (Math.abs(distance) < DRAG_THRESHOLD) return;
      current.moved = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      byHand.current = true;
      held.current = true;
    }
    current.tracker.push(event.clientX, 0, event.timeStamp);
    event.currentTarget.scrollLeft = current.scroll - distance;
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) return;
    dragged.current = true;
    const element = event.currentTarget;
    let speed = -current.tracker.velocity(event.timeStamp).x;
    let last = performance.now();
    const step = (now: number) => {
      const elapsed = Math.max(0, now - last);
      last = now;
      const before = element.scrollLeft;
      element.scrollLeft = before + speed * elapsed;
      speed = decayedVelocity(speed, elapsed, GLIDE_MS);
      if (Math.abs(speed) > GLIDE_STOP && (element.scrollLeft !== before || elapsed === 0)) {
        glide.current = requestAnimationFrame(step);
        return;
      }
      held.current = false;
      settleSoon();
    };
    glide.current = requestAnimationFrame(step);
  }

  function endTouch() {
    held.current = false;
    settleSoon();
  }

  const pad = width / 2;
  const reach = width > 0 ? width * 1.5 : 800;
  const centre = centreOf(clamp(middle, 0, files.length - 1));
  const from = frameAt(layout.offsets, centre - reach);
  const to = frameAt(layout.offsets, centre + reach);

  return (
    <div
      ref={strip}
      role="group"
      aria-label="Nearby files"
      onScroll={onScroll}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onTouchStart={() => {
        byHand.current = true;
        held.current = true;
      }}
      onTouchEnd={endTouch}
      onTouchCancel={endTouch}
      onClickCapture={(event) => {
        if (!dragged.current) return;
        dragged.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      className={cn(
        "relative flex-none cursor-grab touch-pan-x overflow-x-auto overflow-y-hidden overscroll-x-contain py-2 select-none [scrollbar-width:none] active:cursor-grabbing [&::-webkit-scrollbar]:hidden",
        className,
      )}
    >
      <div ref={content} className="relative" style={{ height, width: layout.total + width }}>
        {files.slice(from, to + 1).map((file, offset) => {
          const position = from + offset;
          const current = position === index;
          return (
            <Frame
              key={file.id}
              file={file}
              position={position}
              current={current}
              left={pad + layout.offsets[position]!}
              width={layout.widths[position]!}
              height={height}
              labelOf={labelOf}
              renderThumb={renderThumb}
              onPress={press}
            />
          );
        })}
      </div>
    </div>
  );
}

/** One file. Memoized: of the hundred on screen, a step changes two. */
const Frame = memo(function Frame({
  file,
  position,
  current,
  left,
  width,
  height,
  labelOf,
  renderThumb,
  onPress,
}: {
  file: ViewerFile;
  position: number;
  current: boolean;
  left: number;
  width: number;
  height: number;
  labelOf: (file: ViewerFile, position: number) => string;
  renderThumb: (file: ViewerFile) => ReactNode;
  onPress: (position: number) => void;
}) {
  return (
    <button
      type="button"
      data-film-id={file.id}
      aria-label={labelOf(file, position)}
      aria-current={current ? "true" : undefined}
      onClick={() => onPress(position)}
      style={{ left, width, height }}
      className={cn(
        "absolute top-0 flex cursor-pointer overflow-hidden rounded-sm p-0 transition-opacity duration-menu ease-out",
        current ? "opacity-100 outline-2 outline-on-stage" : "opacity-55 hover:opacity-100",
      )}
    >
      {renderThumb(file)}
    </button>
  );
});
