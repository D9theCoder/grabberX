import { clamp, DURATION } from "@grabberx/shared/lib/motion-core";
import type { Rect, SpringSpec } from "@grabberx/shared/lib/motion-core";

export { clamp, containRect, DURATION, rubberBand, settleDuration, SPRINGS } from "@grabberx/shared/lib/motion-core";
export type { Rect, SpringSpec } from "@grabberx/shared/lib/motion-core";
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

interface SpringCurve {
  /** CSS `linear()` easing that rises 0 to 1 along the spring. */
  easing: string;
  duration: number;
}

function springAt({ damping, response }: SpringSpec, seconds: number): number {
  const omega = (2 * Math.PI) / response;
  if (damping >= 1) return 1 - Math.exp(-omega * seconds) * (1 + omega * seconds);
  const decay = damping * omega;
  const damped = omega * Math.sqrt(1 - damping * damping);
  return 1 - Math.exp(-decay * seconds) * (Math.cos(damped * seconds) + (decay / damped) * Math.sin(damped * seconds));
}

const SETTLE_BAND = 0.01;
const SPRING_SAMPLES = 48;
const springCache = new Map<string, SpringCurve>();

/** Samples the spring into a `linear()` easing; the duration is when it stays within 1 percent of its end. */
export function springCurve(spec: SpringSpec): SpringCurve {
  const key = `${spec.damping}/${spec.response}`;
  const cached = springCache.get(key);
  if (cached) return cached;
  let settled = 0;
  for (let ms = 0; ms <= 3000; ms += 4) {
    if (Math.abs(1 - springAt(spec, ms / 1000)) > SETTLE_BAND) settled = ms + 4;
  }
  const duration = Math.max(DURATION.fast, settled);
  const points = Array.from({ length: SPRING_SAMPLES + 1 }, (_, step) => {
    const value = step === SPRING_SAMPLES ? 1 : springAt(spec, (duration * step) / SPRING_SAMPLES / 1000);
    return Number(value.toFixed(4));
  });
  const curve = { easing: `linear(${points.join(", ")})`, duration };
  springCache.set(key, curve);
  return curve;
}

export function smoothToward(current: number, target: number, elapsedMs: number, timeConstantMs: number): number {
  const keep = Math.exp(-Math.max(0, elapsedMs) / Math.max(1, timeConstantMs));
  return target + (current - target) * keep;
}

/** Wheel deltas in pixels from a mouse come in notches; a trackpad pinch or scroll sends many small ones. */
export function isNotchWheel(event: { deltaY: number; deltaMode: number }): boolean {
  return event.deltaMode !== 0 || Math.abs(event.deltaY) >= 50;
}

interface StripWheelState {
  last: number;
  direction: number;
  /** Quick notches in a row. */
  streak: number;
  /** The run of events came from a trackpad, whose fast swipes send deltas as large as a notch. */
  smooth: boolean;
}

export const STRIP_WHEEL_START: StripWheelState = { last: -Infinity, direction: 0, streak: 0, smooth: false };

/** Notches closer together than this are one spin of the wheel. */
const SPIN_GAP_MS = 140;
const MOST_FILES_PER_NOTCH = 4;

/**
 * What a wheel event over the filmstrip asks for. One notch is one file; a spin gathers pace, to four files a notch.
 * `files` is 0 for a trackpad, which scrolls the strip by its pixels.
 */
export function stripWheel(
  state: StripWheelState,
  event: { deltaY: number; deltaMode: number },
  now: number,
): { state: StripWheelState; files: number; spinning: boolean } {
  const joined = now - state.last < SPIN_GAP_MS;
  const direction = Math.sign(event.deltaY);
  const smooth = !isNotchWheel(event) || (joined && state.smooth);
  if (smooth || direction === 0) return { state: { last: now, direction, streak: 0, smooth }, files: 0, spinning: false };
  const streak = joined && direction === state.direction ? state.streak + 1 : 0;
  const files = direction * Math.min(MOST_FILES_PER_NOTCH, 1 + Math.floor(streak / 2));
  return { state: { last: now, direction, streak, smooth: false }, files, spinning: streak > 0 };
}

export function decayedVelocity(velocity: number, elapsedMs: number, timeConstantMs = 325): number {
  return velocity * Math.exp(-elapsedMs / timeConstantMs);
}

const VELOCITY_WINDOW_MS = 100;

export class VelocityTracker {
  private samples: { x: number; y: number; time: number }[] = [];

  push(x: number, y: number, time: number): void {
    this.samples.push({ x, y, time });
    const cutoff = time - VELOCITY_WINDOW_MS;
    while (this.samples.length > 2 && this.samples[0]!.time < cutoff) this.samples.shift();
  }

  reset(): void {
    this.samples = [];
  }

  /** Pixels per millisecond over the last 100 ms; zero when the finger rested before lifting. */
  velocity(now: number): { x: number; y: number } {
    const last = this.samples.at(-1);
    const first = this.samples[0];
    if (!last || !first || last === first || now - last.time > VELOCITY_WINDOW_MS) return { x: 0, y: 0 };
    const span = Math.max(1, last.time - first.time);
    return { x: (last.x - first.x) / span, y: (last.y - first.y) / span };
  }
}

interface FlipDelta {
  x: number;
  y: number;
  sx: number;
  sy: number;
}

/** The transform that makes an element laid out at `to` look like it is still at `from` (top-left origin). */
export function flipDelta(from: Rect, to: Rect): FlipDelta {
  const sx = to.width > 0 ? from.width / to.width : 1;
  const sy = to.height > 0 ? from.height / to.height : 1;
  return { x: from.left - to.left, y: from.top - to.top, sx, sy };
}

export function isFlipNoop({ x, y, sx, sy }: FlipDelta, tolerance = 0.5): boolean {
  return Math.abs(x) < tolerance && Math.abs(y) < tolerance && Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002;
}

export function flipTransform({ x, y, sx, sy }: FlipDelta): string {
  return `translate3d(${x}px, ${y}px, 0) scale(${sx}, ${sy})`;
}

/** Where an element that wears `matrix` (a, d: scales; e, f: shifts) from the top-left corner appears when laid out at `rect`. */
export function visualRect(rect: Rect, { a, d, e, f }: { a: number; d: number; e: number; f: number }): Rect {
  return { left: rect.left + e, top: rect.top + f, width: rect.width * a, height: rect.height * d };
}

/** `rect` as seen after the whole grid was scaled by `scale` around `origin`. */
export function scaledAround(rect: Rect, scale: number, origin: { x: number; y: number }): Rect {
  return {
    left: origin.x + (rect.left - origin.x) * scale,
    top: origin.y + (rect.top - origin.y) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  };
}

/** The id of the rect holding the point, or else the nearest one. */
export function nearestRectId(rects: ReadonlyMap<string, Rect>, x: number, y: number): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const [id, rect] of rects) {
    const dx = Math.max(rect.left - x, 0, x - (rect.left + rect.width));
    const dy = Math.max(rect.top - y, 0, y - (rect.top + rect.height));
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = id;
      if (distance === 0) break;
    }
  }
  return best;
}

/** The page scroll that keeps a point of a tile where it was on screen after the layout changed. */
export function anchoredScroll(params: { gridTop: number; oldRect: Rect; newRect: Rect; y: number; scroll: number }): number {
  const { gridTop, oldRect, newRect, y, scroll } = params;
  const fraction = oldRect.height > 0 ? clamp((y - oldRect.top) / oldRect.height, 0, 1) : 0;
  const viewportY = gridTop + y - scroll;
  const next = gridTop + newRect.top + fraction * newRect.height;
  return Math.max(0, next - viewportY);
}

interface HeroFrame {
  transform: string;
  clipPath: string;
}

/** `fit` shown as the `tile` crop: covering the tile and clipped to it, so it unfolds without squishing. */
export function heroFrame(tile: Rect, fit: Rect): HeroFrame {
  const scale = Math.max(tile.width / fit.width, tile.height / fit.height);
  const shiftX = tile.left + tile.width / 2 - (fit.left + fit.width / 2);
  const shiftY = tile.top + tile.height / 2 - (fit.top + fit.height / 2);
  const insetX = Math.max(0, (fit.width - tile.width / scale) / 2);
  const insetY = Math.max(0, (fit.height - tile.height / scale) / 2);
  return {
    transform: `translate3d(${shiftX}px, ${shiftY}px, 0) scale(${scale})`,
    clipPath: `inset(${insetY}px ${insetX}px ${insetY}px ${insetX}px)`,
  };
}

export const HERO_FULL: HeroFrame = {
  transform: "translate3d(0px, 0px, 0) scale(1)",
  clipPath: "inset(0px 0px 0px 0px)",
};

/** Where the whole of a picture lies when it is cropped to cover `box`, as `object-fit: cover` draws it. */
export function coverRect(box: Rect, aspect: number): Rect {
  if (!(aspect > 0) || box.width <= 0 || box.height <= 0) return box;
  const width = Math.max(box.width, box.height * aspect);
  const height = width / aspect;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

/** An element laid out at `base`, shown as the picture cropped to `crop`; moving between two never squishes it. */
export function cropFrame(base: Rect, crop: Rect, aspect: number, radius = 0): HeroFrame {
  const picture = coverRect(crop, aspect);
  const scale = picture.width / base.width;
  const inset = [
    crop.top - picture.top,
    picture.left + picture.width - (crop.left + crop.width),
    picture.top + picture.height - (crop.top + crop.height),
    crop.left - picture.left,
  ].map((edge) => `${Math.max(0, edge) / scale}px`);
  return {
    transform: `translate3d(${picture.left - base.left}px, ${picture.top - base.top}px, 0) scale(${scale})`,
    clipPath: `inset(${inset.join(" ")} round ${radius / scale}px)`,
  };
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface AnimateOptions {
  duration?: number;
  easing?: string;
  delay?: number;
  fill?: FillMode;
}

/**
 * A Web Animation that leaves no style behind (the caller writes the end state). Reduced motion keeps only a
 * short crossfade, or returns null.
 */
export function animate(element: Element, keyframes: Keyframe[], options: AnimateOptions = {}): Animation | null {
  if (typeof element.animate !== "function") return null;
  let frames = keyframes;
  let { duration = DURATION.base, easing = EASE_OUT } = options;
  if (prefersReducedMotion()) {
    frames = keyframes.flatMap(({ opacity, offset }) =>
      opacity === undefined ? [] : [{ opacity, ...(offset === undefined ? {} : { offset }) }],
    );
    if (frames.length < 2) return null;
    duration = Math.min(duration, DURATION.fast);
    easing = "linear";
  }
  const { delay = 0, fill = "none" } = options;
  const animation = element.animate(frames, { duration, easing, delay, fill });
  animation.finished.catch(() => {});
  return animation;
}

/** Resolves when the animation ends or is cancelled, or after `limit` ms, so an exit can never hang. */
export function finishedOf(animation: Animation | null, limit = 2000): Promise<void> {
  if (!animation) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(done, limit);
    const end = () => {
      clearTimeout(timer);
      done();
    };
    animation.addEventListener("finish", end, { once: true });
    animation.addEventListener("cancel", end, { once: true });
    if (animation.playState === "finished") end();
  });
}

export function matrixOf(element: Element): DOMMatrix {
  return new DOMMatrix(getComputedStyle(element).transform);
}

interface WheelStepState {
  sum: number;
  last: number;
  /** When the last step fired, to hold the next one back while the grid animates. */
  steppedAt: number;
}

export const WHEEL_STEP_START: WheelStepState = { sum: 0, last: -Infinity, steppedAt: -Infinity };

/** Steps from Ctrl+wheel or a pinch: a mouse notch is one, small deltas add up; zooming out is +1. */
export function wheelStep(
  state: WheelStepState,
  event: { deltaY: number; deltaMode: number },
  now: number,
  threshold = 60,
  cooldownMs = 280,
): { state: WheelStepState; step: -1 | 0 | 1 } {
  const fresh = now - state.last > 200;
  const sum = (fresh ? 0 : state.sum) + event.deltaY * (event.deltaMode === 1 ? 16 : 1);
  const next: WheelStepState = { sum, last: now, steppedAt: state.steppedAt };
  if (Math.abs(sum) < threshold && !isNotchWheel(event)) return { state: next, step: 0 };
  if (now - state.steppedAt < cooldownMs) return { state: { ...next, sum: 0 }, step: 0 };
  const step = event.deltaY > 0 || (event.deltaY === 0 && sum > 0) ? 1 : -1;
  return { state: { sum: 0, last: now, steppedAt: now }, step };
}
