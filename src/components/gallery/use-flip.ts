"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import {
  anchoredScroll,
  animate,
  DURATION,
  flipDelta,
  flipTransform,
  isFlipNoop,
  matrixOf,
  nearestRectId,
  scaledAround,
  SPRINGS,
  springCurve,
  visualRect,
} from "@/lib/motion";
import type { Rect } from "@/lib/motion";

const VIEWPORT_MARGIN = 120;

function sameRect(a: Rect, b: Rect): boolean {
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export interface FlipPrime {
  /** How far the whole grid was scaled by a live pinch, around `origin` in grid coordinates. */
  scale: number;
  origin: { x: number; y: number };
  /** Takes the pinch's transform off; runs just before the animation is measured, so no frame shows the new layout unscaled. */
  clear: () => void;
}

/**
 * Animates the tiles of a grid from where they were to where a layout change put them, using transform only.
 * `rects` holds the rendered tiles by id, in grid coordinates; each tile's element carries `data-tile-id`.
 * A width change in `resetKey` is a resize and is not animated; a change in `anchorKey` also scrolls the page so
 * the tile in the middle of the window stays there.
 */
export function useFlip(
  container: RefObject<HTMLElement | null>,
  rects: ReadonlyMap<string, Rect>,
  { resetKey, anchorKey }: { resetKey: unknown; anchorKey: unknown },
): { prime: (value: FlipPrime) => void } {
  const previous = useRef<{ rects: ReadonlyMap<string, Rect>; resetKey: unknown; anchorKey: unknown } | null>(null);
  const running = useRef(new Map<string, Animation>());
  const scrollRef = useRef(0);
  const docTop = useRef(0);
  const primed = useRef<FlipPrime | null>(null);

  useEffect(() => {
    scrollRef.current = window.scrollY;
    const onScroll = () => {
      scrollRef.current = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useLayoutEffect(() => {
    const element = container.current;
    const before = previous.current;
    previous.current = { rects, resetKey, anchorKey };
    const prime = primed.current;
    primed.current = null;
    prime?.clear();
    if (!element) return;
    const box = element.getBoundingClientRect();
    const top = box.top + window.scrollY;
    const oldTop = docTop.current;
    docTop.current = top;
    if (!before || before.rects === rects || before.resetKey !== resetKey) {
      scrollRef.current = window.scrollY;
      return;
    }

    const nodes = new Map<string, HTMLElement>();
    for (const node of element.querySelectorAll<HTMLElement>("[data-tile-id]")) nodes.set(node.dataset.tileId!, node);

    // A pass that only drew more tiles (a scroll) leaves the tiles that did not move, and their flights, alone.
    const moved = new Set<string>();
    for (const [id, rect] of rects) {
      const old = before.rects.get(id);
      if (old && (prime || !sameRect(old, rect))) moved.add(id);
    }
    const from = new Map<string, Rect>();
    for (const id of moved) {
      let seen = before.rects.get(id)!;
      const flight = running.current.get(id);
      const node = nodes.get(id);
      if (flight && node) {
        const matrix = matrixOf(node);
        seen = visualRect(seen, { a: matrix.a, d: matrix.d, e: matrix.e, f: matrix.f });
      }
      if (prime) seen = scaledAround(seen, prime.scale, prime.origin);
      from.set(id, seen);
      flight?.cancel();
      running.current.delete(id);
    }

    const scrollOld = scrollRef.current;
    if (before.anchorKey !== anchorKey) {
      const point = prime
        ? prime.origin
        : { x: box.width / 2, y: window.innerHeight / 2 - (oldTop - scrollOld) };
      const id = nearestRectId(before.rects, point.x, point.y);
      const oldRect = id ? before.rects.get(id) : undefined;
      const newRect = id ? rects.get(id) : undefined;
      if (oldRect && newRect) {
        window.scrollTo(0, anchoredScroll({ gridTop: top, oldRect, newRect, y: point.y, scroll: scrollOld }));
      }
    }
    const scrollShift = window.scrollY - scrollOld;
    scrollRef.current = window.scrollY;

    const viewportTop = -(top - window.scrollY) - VIEWPORT_MARGIN;
    const viewportBottom = viewportTop + window.innerHeight + 2 * VIEWPORT_MARGIN;
    const visible = (rect: Rect) => rect.top + rect.height >= viewportTop && rect.top <= viewportBottom;

    const moves: { id: string; node: HTMLElement; transform: string }[] = [];
    const entering: HTMLElement[] = [];
    for (const [id, rect] of rects) {
      const node = nodes.get(id);
      if (!node) continue;
      const old = from.get(id);
      if (!old) {
        if (moved.size > 0 && !before.rects.has(id) && visible(rect)) entering.push(node);
        continue;
      }
      const delta = flipDelta(old, rect);
      delta.y += scrollShift;
      if (isFlipNoop(delta)) continue;
      if (!visible(rect) && !visible({ ...old, top: old.top + scrollShift })) continue;
      moves.push({ id, node, transform: flipTransform(delta) });
    }
    if (moves.length === 0 && entering.length === 0) return;

    const spring = springCurve(SPRINGS.release);
    for (const { id, node, transform } of moves) {
      const flight = animate(
        node,
        [
          { transform, transformOrigin: "0 0" },
          { transform: "none", transformOrigin: "0 0" },
        ],
        { duration: spring.duration, easing: spring.easing },
      );
      if (!flight) continue;
      running.current.set(id, flight);
      flight.addEventListener("finish", () => running.current.delete(id), { once: true });
    }
    for (const node of entering) animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base });
  });

  useEffect(() => {
    const flights = running.current;
    return () => {
      for (const flight of flights.values()) flight.cancel();
      flights.clear();
    };
  }, []);

  const prime = useCallback((value: FlipPrime) => {
    primed.current = value;
  }, []);

  return useMemo(() => ({ prime }), [prime]);
}
