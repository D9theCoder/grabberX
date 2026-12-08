"use client";

import { useLayoutEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";
import {
  animate,
  coverRect,
  cropFrame,
  DURATION,
  EASE_OUT,
  finishedOf,
  flipDelta,
  flipTransform,
  isFlipNoop,
  prefersReducedMotion,
  SPRINGS,
  springCurve,
} from "@/lib/motion";
import type { Rect } from "@/lib/motion";

const ORIGIN_TTL_MS = 2000;
/** Above the sticky headers and tab bar (z-20), below the viewer (z-40). */
const FLIGHT_Z = "30";
const RADIUS = 3;
const FIND_FRAMES = 12;
const DECODE_LIMIT_MS = 600;

/** One picture of an album as it is on screen: an album cover's cell, or a tile of the album itself. */
interface Picture {
  /** Account-relative path, the same on both screens. */
  path: string;
  rect: Rect;
  src: string;
  /** Width over height of the whole picture. */
  aspect: number;
  /** Corner radius where it was read, so the corners change shape along the way instead of snapping. */
  radius: number;
}

interface Handoff {
  folder: string;
  pictures: Picture[];
  at: number;
}

let pendingOrigin: Handoff | null = null;
let pendingReturn: Handoff | null = null;

function rectOf(element: Element): Rect {
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, width: box.width, height: box.height };
}

function radiusOf(element: Element): number {
  return parseFloat(getComputedStyle(element).borderTopLeftRadius) || RADIUS;
}

function onScreen(rect: Rect): boolean {
  return rect.width > 0 && rect.height > 0 && rect.top < window.innerHeight && rect.top + rect.height > 0;
}

function pictureOf(element: Element | null, path: string): Picture | null {
  const image = element?.querySelector("img");
  if (!element || !image || !image.complete || image.naturalWidth === 0) return null;
  const rect = rectOf(element);
  if (!onScreen(rect)) return null;
  return {
    path,
    rect,
    src: image.currentSrc,
    aspect: image.naturalWidth / image.naturalHeight,
    radius: radiusOf(element),
  };
}

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

function decoded(element: Element): Promise<void> {
  const image = element.querySelector("img");
  if (!image) return Promise.resolve();
  const limit = new Promise<void>((done) => setTimeout(done, DECODE_LIMIT_MS));
  return Promise.race([image.decode().catch(() => {}), limit]);
}

function place(layer: HTMLElement, base: Rect): void {
  Object.assign(layer.style, { left: `${base.left}px`, top: `${base.top}px`, width: `${base.width}px`, height: `${base.height}px` });
}

function flightLayer(picture: Picture): HTMLElement {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.testid = "album-flight";
  Object.assign(layer.style, { position: "fixed", transformOrigin: "0 0", pointerEvents: "none", zIndex: FLIGHT_Z, willChange: "transform, clip-path" });
  const base = coverRect(picture.rect, picture.aspect);
  place(layer, base);
  Object.assign(layer.style, cropFrame(base, picture.rect, picture.aspect, picture.radius));
  const image = document.createElement("img");
  image.src = picture.src;
  image.alt = "";
  Object.assign(image.style, { width: "100%", height: "100%", maxWidth: "none", objectFit: "cover" });
  layer.append(image);
  document.body.append(layer);
  return layer;
}

/**
 * Carries each picture from where it was to where `find` says it is now, as one object moving: the copy stays put
 * until its destination is laid out, which then stays hidden until the copy lands on it.
 */
function flyPictures(pictures: readonly Picture[], find: (path: string) => HTMLElement | null): () => void {
  const layers = pictures.map(flightLayer);
  const hidden = new Set<HTMLElement>();
  let stopped = false;
  const stop = () => {
    stopped = true;
    for (const layer of layers) layer.remove();
    for (const element of hidden) element.style.visibility = "";
    hidden.clear();
  };

  void (async () => {
    for (let frame = 0; frame < FIND_FRAMES && !stopped; frame++) {
      await nextFrame();
      if (pictures.every((picture) => find(picture.path))) break;
    }
    if (stopped) return;
    const spring = springCurve(SPRINGS.zoom);
    await Promise.all(
      pictures.map(async (picture, index) => {
        const layer = layers[index]!;
        const target = find(picture.path);
        const rect = target ? rectOf(target) : null;
        if (!target || !rect || !onScreen(rect)) {
          layer.style.opacity = "0";
          await finishedOf(animate(layer, [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.fast, easing: "linear" }));
          layer.remove();
          return;
        }
        target.style.visibility = "hidden";
        hidden.add(target);
        // Laid out at the larger of the two ends, so the picture is only ever scaled down and stays sharp.
        const from = coverRect(picture.rect, picture.aspect);
        const to = coverRect(rect, picture.aspect);
        const base = from.width >= to.width ? from : to;
        const start = cropFrame(base, picture.rect, picture.aspect, picture.radius);
        const end = cropFrame(base, rect, picture.aspect, radiusOf(target));
        place(layer, base);
        Object.assign(layer.style, end);
        await finishedOf(
          animate(layer, [{ ...start }, { ...end }], { duration: spring.duration, easing: spring.easing }),
          spring.duration + 600,
        );
        if (stopped) return;
        await decoded(target);
        target.style.visibility = "";
        hidden.delete(target);
        layer.remove();
      }),
    );
  })();

  return stop;
}

/** Records the tapped album card's cover pictures so the album screen can carry them into its grid. */
export function rememberAlbumOrigin(folder: string, element: Element | null): void {
  if (typeof window === "undefined" || !element) return;
  const pictures = [...element.querySelectorAll<HTMLElement>("[data-cover-path]")].flatMap((cell) => {
    const picture = pictureOf(cell, cell.dataset.coverPath!);
    return picture ? [picture] : [];
  });
  pendingOrigin = pictures.length > 0 ? { folder, pictures, at: Date.now() } : null;
}

function fresh(handoff: Handoff | null): Handoff | null {
  return handoff && Date.now() - handoff.at <= ORIGIN_TTL_MS ? handoff : null;
}

/**
 * The album screen unfolding from the tapped card: the cover's pictures travel into their own tiles while the rest of
 * the album fades up around them. Only opacity touches the wrapper, so fixed layers inside it (the viewer) stay put.
 * Without a tapped card (a reload, a deep link) the album only fades up.
 */
export function AlbumEnter({ account, children, className }: { account: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Strict Mode runs the effect twice; the origin has to survive the first, cancelled run.
  const origin = useRef<Handoff | null | undefined>(undefined);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (origin.current === undefined) {
      origin.current = pendingOrigin?.folder === account ? fresh(pendingOrigin) : null;
      pendingOrigin = null;
    }
    const pictures = origin.current?.pictures ?? [];
    const tileOf = (path: string) => element.querySelector<HTMLElement>(`[data-tile-id="${CSS.escape(`${account}/${path}`)}"]`);
    const content = animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
    const stop = pictures.length > 0 && !prefersReducedMotion() ? flyPictures(pictures, tileOf) : null;
    return () => {
      stop?.();
      content?.cancel();
      // Read before the album leaves the page: the tiles still on screen are what flies back to the card.
      pendingReturn = {
        folder: account,
        pictures: pictures.flatMap((picture) => pictureOf(tileOf(picture.path), picture.path) ?? []),
        at: Date.now(),
      };
    };
  }, [account]);

  return (
    <div ref={ref} data-testid="album-enter" className={className}>
      {children}
    </div>
  );
}

/**
 * Coming back from an album, the pictures still on screen travel back into the card's cover while the Library fades
 * in, the reverse of opening it. A card that was left with none of them on screen settles into place instead.
 */
export function LibraryEnter({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    const back = fresh(pendingReturn);
    pendingReturn = null;
    if (!element || !back) return;
    const content = animate(element, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: EASE_OUT });
    const card = () => element.querySelector<HTMLElement>(`[data-album-id="${CSS.escape(back.folder)}"]`);
    let stop: (() => void) | null = null;
    if (back.pictures.length > 0 && !prefersReducedMotion()) {
      stop = flyPictures(back.pictures, (path) => card()?.querySelector<HTMLElement>(`[data-cover-path="${CSS.escape(path)}"]`) ?? null);
    } else {
      const cover = card()?.querySelector<HTMLElement>("[data-album-cover]");
      if (cover) animate(cover, [{ transform: "scale(1.06)" }, { transform: "none" }], { duration: DURATION.slow });
    }
    return () => {
      content?.cancel();
      stop?.();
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
