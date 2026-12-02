"use client";

import { useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import { animate, DURATION, EASE_OUT, finishedOf, flipDelta, flipTransform, isFlipNoop, prefersReducedMotion, SPRINGS, springCurve } from "@/lib/motion";
import type { Rect } from "@/lib/motion";

const ORIGIN_TTL_MS = 2000;
/** Above the sticky headers and tab bar (z-20), below the viewer (z-40). */
const FLIGHT_Z = "30";

interface AlbumOrigin {
  folder: string;
  /** The tapped card's cover on screen. */
  rect: Rect;
  /** A copy of the cover, made before the Library left the page, to fly with. */
  cover: HTMLElement;
  at: number;
}

let pendingOrigin: AlbumOrigin | null = null;
/** The last tapped cover, kept for the flight back: a card the Library has just drawn may not show its pictures yet. */
let lastCover: { folder: string; cover: HTMLElement } | null = null;
let pendingReturn: { folder: string; at: number } | null = null;

function rectOf(element: Element): Rect {
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

function onScreen(rect: Rect): boolean {
  return rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.top + rect.height > 0;
}

/** The transform (top-left origin) that grows a box at `card` until it covers the window, centred. */
function coverTransform(card: Rect): string {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const scale = Math.max(width / card.width, height / card.height);
  const x = width / 2 - (card.width * scale) / 2 - card.left;
  const y = height / 2 - (card.height * scale) / 2 - card.top;
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

/**
 * Flies a copy of an album cover between its card and the whole window, the way a tile unfolds into the viewer: one
 * uniform scale on the hero spring, so the mosaic never squishes. Resolves when the layer is gone.
 */
function flyCover(cover: HTMLElement, card: Rect, direction: "open" | "close"): { done: Promise<void>; stop: () => void } {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.testid = "album-flight";
  Object.assign(layer.style, {
    position: "fixed",
    left: `${card.left}px`,
    top: `${card.top}px`,
    width: `${card.width}px`,
    height: `${card.height}px`,
    transformOrigin: "0 0",
    pointerEvents: "none",
    zIndex: FLIGHT_Z,
    willChange: "transform, opacity",
  });
  Object.assign(cover.style, { width: "100%", height: "100%", aspectRatio: "auto", margin: "0", visibility: "visible" });
  // A card tapped the moment it appeared still has its pictures fading in; the copy shows them as they will be.
  for (const media of cover.querySelectorAll<HTMLElement>("img, video")) Object.assign(media.style, { opacity: "1", transition: "none" });
  layer.append(cover);
  document.body.append(layer);

  const spring = springCurve(direction === "open" ? SPRINGS.hero : SPRINGS.zoom);
  const card0 = "translate3d(0px, 0px, 0) scale(1)";
  const full = coverTransform(card);
  const flight = animate(layer, [{ transform: direction === "open" ? card0 : full }, { transform: direction === "open" ? full : card0 }], {
    duration: spring.duration,
    easing: spring.easing,
  });
  // Opening, the cover gives way to the album once it is most of the way up; closing, it shows up as it shrinks.
  const fade =
    direction === "open"
      ? animate(layer, [{ opacity: 1 }, { opacity: 0 }], {
          duration: Math.round(spring.duration * 0.45),
          delay: Math.round(spring.duration * 0.25),
          easing: "linear",
          fill: "both",
        })
      : animate(layer, [{ opacity: 0 }, { opacity: 1 }], { duration: Math.round(spring.duration * 0.3), easing: "linear", fill: "backwards" });
  if (direction === "open") layer.style.opacity = "0";

  const stop = () => {
    flight?.cancel();
    fade?.cancel();
    layer.remove();
  };
  const done = Promise.all([finishedOf(flight, spring.duration + 1500), finishedOf(fade, spring.duration + 1500)]).then(stop);
  return { done, stop };
}

/** Records the tapped album card's cover so the album screen can grow out of it. */
export function rememberAlbumOrigin(folder: string, element: Element | null): void {
  if (typeof window === "undefined" || !element) return;
  const cover = element.querySelector<HTMLElement>("[data-album-cover]") ?? (element as HTMLElement);
  const rect = rectOf(cover);
  if (!onScreen(rect)) return;
  const copy = cover.cloneNode(true) as HTMLElement;
  pendingOrigin = { folder, rect, cover: copy, at: Date.now() };
  lastCover = { folder, cover: copy };
}

function takeAlbumOrigin(folder: string): AlbumOrigin | null {
  const found = pendingOrigin;
  pendingOrigin = null;
  if (!found || found.folder !== folder || Date.now() - found.at > ORIGIN_TTL_MS) return null;
  return found;
}

function takeLibraryReturn(): string | null {
  const found = pendingReturn;
  pendingReturn = null;
  if (!found || Date.now() - found.at > ORIGIN_TTL_MS) return null;
  return found.folder;
}

/**
 * The album screen growing out of the tapped card: the cover flies up to fill the window on the hero spring and
 * crossfades into the album. Only opacity touches the wrapper, so fixed layers inside it (the viewer) stay put.
 * Without a tapped card (a reload, a deep link) the album only fades up.
 */
export function AlbumEnter({ account, children, className }: { account: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Strict Mode runs the effect twice; the origin has to survive the first, cancelled run.
  const origin = useRef<AlbumOrigin | null | undefined>(undefined);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (origin.current === undefined) origin.current = takeAlbumOrigin(account);
    const from = origin.current;
    let flight: ReturnType<typeof flyCover> | null = null;
    let content: Animation | null;
    if (from && !prefersReducedMotion()) {
      flight = flyCover(from.cover.cloneNode(true) as HTMLElement, from.rect, "open");
      const spring = springCurve(SPRINGS.hero);
      content = animate(element, [{ opacity: 0 }, { opacity: 1 }], {
        duration: Math.round(spring.duration * 0.45),
        delay: Math.round(spring.duration * 0.25),
        easing: "linear",
        fill: "backwards",
      });
    } else {
      content = animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
    }
    void flight?.done.then(() => {
      origin.current = null;
    });
    return () => {
      flight?.stop();
      content?.cancel();
      pendingReturn = { folder: account, at: Date.now() };
    };
  }, [account]);

  return (
    <div ref={ref} data-testid="album-enter" className={className}>
      {children}
    </div>
  );
}

/**
 * Coming back from an album, its cover shrinks from the whole window into its card while the Library fades in, the
 * reverse of opening it. When that card is off screen, or was not opened by a tap, the Library only fades in.
 */
export function LibraryEnter({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    const folder = takeLibraryReturn();
    if (!element || folder === null) return;
    const content = animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
    const card = element.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(folder)}"] [data-album-cover]`);
    const rect = card ? rectOf(card) : null;
    const copy = lastCover?.folder === folder ? lastCover.cover : null;
    if (!card || !rect || !copy || !onScreen(rect) || prefersReducedMotion()) return () => content?.cancel();
    const flight = flyCover(copy.cloneNode(true) as HTMLElement, rect, "close");
    card.style.visibility = "hidden";
    void flight.done.then(() => {
      card.style.visibility = "";
    });
    return () => {
      content?.cancel();
      flight.stop();
      card.style.visibility = "";
    };
  }, []);

  return (
    <div ref={ref} data-testid="library-enter" className={className}>
      {children}
    </div>
  );
}

/** FLIP-animates `[data-album-id]` cards inside `container` whenever their order changes (e.g. sorting). */
export function useCardFlip(container: RefObject<HTMLElement | null>, orderKey: string): void {
  const previous = useRef<{ orderKey: string; rects: Map<string, Rect> } | null>(null);

  useLayoutEffect(() => {
    const root = container.current;
    if (!root) return;
    const nodes = new Map<string, HTMLElement>();
    const rects = new Map<string, Rect>();
    for (const node of root.querySelectorAll<HTMLElement>("[data-album-id]")) {
      const id = node.dataset.albumId!;
      nodes.set(id, node);
      rects.set(id, rectOf(node));
    }
    const before = previous.current;
    previous.current = { orderKey, rects };
    if (!before || before.orderKey === orderKey) return;

    const spring = springCurve(SPRINGS.release);
    for (const [id, next] of rects) {
      const old = before.rects.get(id);
      const node = nodes.get(id);
      if (!old || !node) continue;
      const delta = flipDelta(old, next);
      if (isFlipNoop(delta)) continue;
      node.style.transformOrigin = "top left";
      const animation = animate(node, [{ transform: flipTransform(delta) }, { transform: "translate3d(0, 0, 0) scale(1, 1)" }], {
        duration: spring.duration,
        easing: spring.easing,
      });
      void finishedOf(animation, spring.duration + 100).then(() => {
        if (node.isConnected) node.style.transformOrigin = "";
      });
    }
  }, [container, orderKey]);
}
