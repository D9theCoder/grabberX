"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import {
  animate,
  containRect,
  DURATION,
  EASE_OUT,
  finishedOf,
  HERO_FULL,
  heroFrame,
  prefersReducedMotion,
  SPRINGS,
  springCurve,
} from "@/lib/motion";
import type { Rect } from "@/lib/motion";

const READY_LIMIT_MS = 4000;
const BAR_SHIFT = 8;

/** The grid tile a viewer flies from or to: its box on screen, the picture it shows and the element to hide meanwhile. */
export interface HeroTarget {
  element: HTMLElement;
  rect: Rect;
  src: string;
  /** Width over height of the whole picture. */
  aspect: number;
}

/** Reads a target off a tile's element; null when the tile shows no decoded picture to fly with. */
export function heroTargetOf(element: HTMLElement | null): HeroTarget | null {
  if (!element || !element.isConnected) return null;
  const image = element.querySelector("img");
  if (!image || !image.complete || image.naturalWidth === 0 || !image.currentSrc) return null;
  const rect = rectOf(element);
  if (rect.width <= 0 || rect.height <= 0) return null;
  return { element, rect, src: image.currentSrc, aspect: image.naturalWidth / image.naturalHeight };
}

export function rectOf(element: Element): Rect {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

export const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Finds the tile of `selector` once it is in the document, for the few frames a scroll takes to render it. */
export async function waitForElement(find: () => HTMLElement | null, frames = 10): Promise<HTMLElement | null> {
  for (let frame = 0; frame < frames; frame++) {
    const found = find();
    if (found) return found;
    await nextFrame();
  }
  return find();
}

interface HeroState {
  src: string;
  fit: Rect;
  tile: Rect;
  phase: "open" | "close";
  startTransform?: string;
}

export interface ViewerBar {
  ref: RefObject<HTMLElement | null>;
  /** Which way the bar slides in from: -1 above, 1 below, 0 only fades. */
  from: -1 | 0 | 1;
}

export interface ViewerTransitionOptions {
  root: RefObject<HTMLElement | null>;
  stage: RefObject<HTMLElement | null>;
  backdrop: RefObject<HTMLElement | null>;
  bars: readonly ViewerBar[];
  getOpenTarget: () => HeroTarget | null;
  getCloseTarget: () => Promise<HeroTarget | null>;
  /** The real picture is decoded and can take over from the flying copy. */
  ready: boolean;
  /** Pixel size of the file on show, where the viewer knows it: one smaller than the stage is not scaled up. */
  getNaturalSize?: () => readonly [number, number] | null | undefined;
}

function fitOf(stage: Element, aspect: number, natural: readonly [number, number] | null | undefined): Rect {
  const fit = containRect(stage.getBoundingClientRect(), aspect);
  if (!natural || natural[0] >= fit.width || natural[1] >= fit.height) return fit;
  const [width, height] = natural;
  return { left: fit.left + (fit.width - width) / 2, top: fit.top + (fit.height - height) / 2, width, height };
}

/** The viewer's own picture of the file on show (`data-viewer-media`), once it can be drawn. */
function viewerImage(stage: Element | null): HTMLImageElement | null {
  return stage?.querySelector<HTMLImageElement>("img[data-viewer-media]") ?? null;
}

function drawable(image: HTMLImageElement | null): string | null {
  return image && image.complete && image.naturalWidth > 0 ? image.currentSrc || image.src : null;
}

/** Hidden once its animation out is over. */
function leaveHidden(element: HTMLElement): void {
  element.style.opacity = "0";
}

/**
 * The tile-to-viewer flight, shared by the phone and the desktop viewer: the picture's crop unfolds into the full
 * frame while the backdrop fades in, and `exit` flies it back to wherever its tile is now. The copy starts as the
 * tile's thumbnail and takes the file itself the moment it is decoded, so it never lands blurry. Without a tile it
 * fades, and under reduced motion it only crossfades.
 */
export function useViewerTransition({ root, stage, backdrop, bars, getOpenTarget, getCloseTarget, ready, getNaturalSize }: ViewerTransitionOptions) {
  const [hero, setHero] = useState<HeroState | null>(null);
  const [mediaHidden, setMediaHidden] = useState(false);
  const [opened, setOpened] = useState(false);
  const [sharpSrc, setSharpSrc] = useState<string | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const alive = useRef(false);
  const started = useRef(false);
  const exiting = useRef<Promise<void> | null>(null);
  const hiddenTile = useRef<HTMLElement | null>(null);
  const played = useRef<HeroState | null>(null);
  const closeDone = useRef<(() => void) | null>(null);
  const latest = useRef({ getOpenTarget, getCloseTarget, bars, getNaturalSize });
  // Before the effects below, which read it.
  useLayoutEffect(() => {
    latest.current = { getOpenTarget, getCloseTarget, bars, getNaturalSize };
  });

  const hideTile = useCallback((element: HTMLElement) => {
    if (hiddenTile.current && hiddenTile.current !== element) hiddenTile.current.style.visibility = "";
    element.style.visibility = "hidden";
    hiddenTile.current = element;
  }, []);

  const showTile = useCallback(() => {
    if (hiddenTile.current) hiddenTile.current.style.visibility = "";
    hiddenTile.current = null;
  }, []);

  useLayoutEffect(() => {
    alive.current = true;
    if (hiddenTile.current) hiddenTile.current.style.visibility = "hidden";
    if (!started.current) {
      started.current = true;
      const stageElement = stage.current;
      const target = prefersReducedMotion() ? null : latest.current.getOpenTarget();
      if (target && stageElement) {
        hideTile(target.element);
        setMediaHidden(true);
        setSharpSrc(drawable(viewerImage(stageElement)));
        setHero({ src: target.src, fit: fitOf(stageElement, target.aspect, latest.current.getNaturalSize?.()), tile: target.rect, phase: "open" });
        // Eased out so the page behind is covered early, before the bars arrive over its own controls.
        if (backdrop.current) animate(backdrop.current, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.dialog, easing: EASE_OUT });
        for (const { ref, from } of latest.current.bars) {
          if (!ref.current) continue;
          animate(
            ref.current,
            [
              { opacity: 0, transform: `translate3d(0, ${from * BAR_SHIFT}px, 0)` },
              { opacity: 1, transform: "none" },
            ],
            { duration: DURATION.menu, delay: 60, fill: "backwards", easing: EASE_OUT },
          );
        }
      } else if (root.current) {
        animate(root.current, [{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "none" }], { duration: DURATION.dialog });
      }
    }
    return () => {
      alive.current = false;
      // Kept in the ref: Strict Mode runs this cleanup and the effect again, which has to hide the same tile.
      if (hiddenTile.current) hiddenTile.current.style.visibility = "";
    };
  }, [backdrop, hideTile, root, showTile, stage]);

  useLayoutEffect(() => {
    const element = layer.current;
    if (!hero || !element || played.current === hero) return;
    played.current = hero;
    const frame = heroFrame(hero.tile, hero.fit);
    if (hero.phase === "open") {
      const flight = animate(
        element,
        [
          { transform: frame.transform, clipPath: frame.clipPath },
          { transform: HERO_FULL.transform, clipPath: HERO_FULL.clipPath },
        ],
        springCurve(SPRINGS.hero),
      );
      void finishedOf(flight).then(() => {
        if (alive.current) setOpened(true);
      });
      return;
    }
    element.style.transform = frame.transform;
    element.style.clipPath = frame.clipPath;
    // A close during the hand-over reuses the layer that was fading out.
    element.style.opacity = "";
    const flight = animate(
      element,
      [
        { transform: hero.startTransform ?? HERO_FULL.transform, clipPath: HERO_FULL.clipPath },
        { transform: frame.transform, clipPath: frame.clipPath },
      ],
      springCurve(SPRINGS.zoom),
    );
    void finishedOf(flight).then(() => closeDone.current?.());
  }, [hero]);

  useEffect(() => {
    const image = hero ? viewerImage(stage.current) : null;
    if (!image) return;
    let cancelled = false;
    const take = () =>
      void Promise.resolve(image.decode?.())
        .catch(() => {})
        .then(() => {
          const source = drawable(image);
          if (!cancelled && source) setSharpSrc(source);
        });
    if (image.complete) take();
    else image.addEventListener("load", take, { once: true });
    return () => {
      cancelled = true;
      image.removeEventListener("load", take);
    };
  }, [hero, stage]);

  useEffect(() => {
    if (hero?.phase !== "open" || !opened) return;
    const element = layer.current;
    const hand = () => {
      setMediaHidden(false);
      if (!element) {
        setHero(null);
        showTile();
        return;
      }
      element.style.opacity = "0";
      void finishedOf(animate(element, [{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.press, easing: "linear" })).then(() => {
        // A close that started meanwhile owns the layer and the tile now.
        if (exiting.current) return;
        setHero(null);
        setOpened(false);
        showTile();
      });
    };
    if (ready) {
      hand();
      return;
    }
    const timer = setTimeout(hand, READY_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [hero, opened, ready, showTile]);

  const run = useCallback(
    async (startTransform?: string): Promise<void> => {
      const stageElement = stage.current;
      const target = prefersReducedMotion() ? null : await latest.current.getCloseTarget();
      const dim = backdrop.current;
      const from = dim ? Number.parseFloat(getComputedStyle(dim).opacity) : 1;
      if (target && stageElement && alive.current) {
        const finished = new Promise<void>((done) => {
          closeDone.current = done;
        });
        hideTile(target.element);
        setMediaHidden(true);
        setOpened(false);
        setSharpSrc(drawable(viewerImage(stageElement)));
        setHero({
          src: target.src,
          fit: fitOf(stageElement, target.aspect, latest.current.getNaturalSize?.()),
          tile: target.rect,
          phase: "close",
          startTransform,
        });
        if (dim) {
          leaveHidden(dim);
          animate(dim, [{ opacity: from }, { opacity: 0 }], { duration: DURATION.dialog, easing: "linear" });
        }
        for (const { ref, from: side } of latest.current.bars) {
          if (!ref.current) continue;
          // A bar already hidden (a drag to dismiss) must not flash back on its way out.
          const shown = Number.parseFloat(getComputedStyle(ref.current).opacity);
          leaveHidden(ref.current);
          animate(
            ref.current,
            [
              { opacity: shown, transform: "none" },
              { opacity: 0, transform: `translate3d(0, ${side * BAR_SHIFT}px, 0)` },
            ],
            { duration: DURATION.press, easing: "linear" },
          );
        }
        await Promise.race([finished, new Promise<void>((done) => setTimeout(done, 1500))]);
        closeDone.current = null;
        return;
      }
      const element = root.current;
      if (element) {
        leaveHidden(element);
        await finishedOf(animate(element, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.97)" }], { duration: DURATION.dialog }));
      }
    },
    [backdrop, hideTile, root, stage],
  );

  const exit = useCallback(
    (startTransform?: string): Promise<void> => {
      exiting.current ??= run(startTransform);
      return exiting.current;
    },
    [run],
  );

  const overlay: ReactNode = hero ? (
    <div
      ref={layer}
      aria-hidden="true"
      data-testid="hero-layer"
      className="pointer-events-none fixed z-10"
      style={{ left: hero.fit.left, top: hero.fit.top, width: hero.fit.width, height: hero.fit.height, willChange: "transform, clip-path" }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- the tile's own cached thumbnail */}
      <img src={hero.src} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
      {sharpSrc ? (
        // eslint-disable-next-line @next/next/no-img-element -- the file itself, already decoded for the viewer
        <img src={sharpSrc} alt="" draggable={false} className="absolute inset-0 size-full object-contain" />
      ) : null}
    </div>
  ) : null;

  return { overlay, mediaHidden, exit };
}
