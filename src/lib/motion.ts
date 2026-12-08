export const DURATION = { fast: 120, base: 250, slow: 400 } as const;
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpringSpec {
  /** 1 settles without overshoot; lower values overshoot more. */
  damping: number;
  /** Seconds one undamped swing takes. */
  response: number;
}

export interface SpringCurve {
  /** CSS `linear()` easing that rises 0 to 1 along the spring. */
  easing: string;
  duration: number;
}

export const SPRINGS = {
  hero: { damping: 0.82, response: 0.46 },
  pop: { damping: 0.58, response: 0.34 },
  zoom: { damping: 0.86, response: 0.4 },
  sheet: { damping: 0.9, response: 0.42 },
  release: { damping: 0.9, response: 0.32 },
  /** Menus, popovers and dialogs; `--ease-spring-menu` in globals.css is the same curve. */
  menu: { damping: 0.78, response: 0.3 },
} as const satisfies Record<string, SpringSpec>;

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

/** How far a drag of `offset` shows when the edge resists: it never passes `dimension` and slows as it goes. */
export function rubberBand(offset: number, dimension: number, stiffness = 0.55): number {
  if (dimension <= 0) return 0;
  const distance = Math.abs(offset);
  const shown = (1 - 1 / ((distance * stiffness) / dimension + 1)) * dimension;
  return offset < 0 ? -shown : shown;
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Time a settle takes at the release speed (px per ms), so a fast flick finishes fast and a slow drag is not hurried. */
export function settleDuration(distance: number, velocity: number, min = 180, max = 380): number {
  const speed = Math.abs(velocity);
  if (speed < 0.01) return max;
  return clamp(Math.abs(distance) / speed, min, max);
}

/**
 * A cubic-bezier easing that starts at the release speed and ends at rest. The curve's initial slope is `y1 / x1`,
 * so choosing `y1` matches the finger's velocity.
 */
export function settleEasing(distance: number, velocity: number, duration: number): string {
  if (Math.abs(distance) < 1) return EASE_OUT;
  const slope = clamp((Math.abs(velocity) * duration) / Math.abs(distance), 0.5, 5);
  const x1 = 0.2;
  return `cubic-bezier(${x1}, ${Number(Math.min(1, x1 * slope).toFixed(3))}, 0.3, 1)`;
}

export function smoothToward(current: number, target: number, elapsedMs: number, timeConstantMs: number): number {
  const keep = Math.exp(-Math.max(0, elapsedMs) / Math.max(1, timeConstantMs));
  return target + (current - target) * keep;
}

/** Wheel deltas in pixels from a mouse come in notches; a trackpad pinch or scroll sends many small ones. */
export function isNotchWheel(event: { deltaY: number; deltaMode: number }): boolean {
  return event.deltaMode !== 0 || Math.abs(event.deltaY) >= 50;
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

export function containRect(box: Rect, aspect: number): Rect {
  if (!(aspect > 0) || box.width <= 0 || box.height <= 0) return box;
  const width = Math.min(box.width, box.height * aspect);
  const height = width / aspect;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

export interface FlipDelta {
  x: number;
  y: number;
  sx: number;
  sy: number;
}

/** The transform that makes an element laid out at `to` look like it is still at `from` (top-left origin). */
export function flipDelta(from: Rect, to: Rect): FlipDelta {
  return {
    x: from.left - to.left,
    y: from.top - to.top,
    sx: to.width > 0 ? from.width / to.width : 1,
    sy: to.height > 0 ? from.height / to.height : 1,
  };
}

export function isFlipNoop(delta: FlipDelta, tolerance = 0.5): boolean {
  return (
    Math.abs(delta.x) < tolerance &&
    Math.abs(delta.y) < tolerance &&
    Math.abs(delta.sx - 1) < 0.002 &&
    Math.abs(delta.sy - 1) < 0.002
  );
}

export function flipTransform(delta: FlipDelta): string {
  return `translate3d(${delta.x}px, ${delta.y}px, 0) scale(${delta.sx}, ${delta.sy})`;
}

/** Where an element that wears `matrix` (a, d: scales; e, f: shifts) from the top-left corner appears when laid out at `rect`. */
export function visualRect(rect: Rect, matrix: { a: number; d: number; e: number; f: number }): Rect {
  return {
    left: rect.left + matrix.e,
    top: rect.top + matrix.f,
    width: rect.width * matrix.a,
    height: rect.height * matrix.d,
  };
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

/**
 * The page scroll that keeps the point of a tile where it was on screen after the layout changed: `y` is a point
 * on the old tile, in grid coordinates, and `viewportY` where the old scroll showed it.
 */
export function anchoredScroll(params: { gridTop: number; oldRect: Rect; newRect: Rect; y: number; scroll: number }): number {
  const { gridTop, oldRect, newRect, y, scroll } = params;
  const fraction = oldRect.height > 0 ? clamp((y - oldRect.top) / oldRect.height, 0, 1) : 0;
  const viewportY = gridTop + y - scroll;
  const next = gridTop + newRect.top + fraction * newRect.height;
  return Math.max(0, next - viewportY);
}

export interface HeroFrame {
  transform: string;
  clipPath: string;
}

/**
 * The frame that shows `fit` (an element laid out at its full-size position) as the `tile` crop: scaled to cover
 * the tile, centred on it and clipped to it, so the crop unfolds into the whole picture without squishing it.
 */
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

/**
 * The frame (top-left origin) that shows an element laid out at `base` as the picture would look cropped to `crop`.
 * Moving between two of these frames carries a picture from one crop to another without squishing it.
 */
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

export interface AnimateOptions {
  duration?: number;
  easing?: string;
  delay?: number;
  fill?: FillMode;
}

/**
 * Runs a Web Animation that leaves no style behind: the caller writes the end state inline. Under reduced motion
 * only an opacity change survives, as a short crossfade, and anything else finishes at once (returns null).
 */
export function animate(element: Element, keyframes: Keyframe[], options: AnimateOptions = {}): Animation | null {
  if (typeof element.animate !== "function") return null;
  let frames = keyframes;
  let { duration = DURATION.base, easing = EASE_OUT } = options;
  if (prefersReducedMotion()) {
    frames = keyframes.flatMap((frame) =>
      frame.opacity === undefined ? [] : [{ opacity: frame.opacity, ...(frame.offset === undefined ? {} : { offset: frame.offset }) }],
    );
    if (frames.length < 2) return null;
    duration = Math.min(duration, DURATION.fast);
    easing = "linear";
  }
  const animation = element.animate(frames, { duration, easing, delay: options.delay ?? 0, fill: options.fill ?? "none" });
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

export interface WheelStepState {
  sum: number;
  last: number;
  /** When the last step fired, to hold the next one back while the grid animates. */
  steppedAt: number;
}

export const WHEEL_STEP_START: WheelStepState = { sum: 0, last: -Infinity, steppedAt: -Infinity };

/**
 * Turns Ctrl+wheel or a trackpad pinch into discrete steps: a mouse notch is a step of its own, small pinch
 * deltas add up to one. Positive `deltaY` (zoom out) is +1. Steps are held apart so one gesture moves one size.
 */
export function wheelStep(
  state: WheelStepState,
  event: { deltaY: number; deltaMode: number },
  now: number,
  threshold = 60,
  cooldownMs = 280,
): { state: WheelStepState; step: -1 | 0 | 1 } {
  const fresh = now - state.last > 200;
  let sum = (fresh ? 0 : state.sum) + event.deltaY * (event.deltaMode === 1 ? 16 : 1);
  const next: WheelStepState = { sum, last: now, steppedAt: state.steppedAt };
  if (Math.abs(sum) < threshold && !isNotchWheel(event)) return { state: next, step: 0 };
  if (now - state.steppedAt < cooldownMs) return { state: { ...next, sum: 0 }, step: 0 };
  sum = 0;
  return { state: { sum, last: now, steppedAt: now }, step: event.deltaY > 0 || (event.deltaY === 0 && next.sum > 0) ? 1 : -1 };
}
