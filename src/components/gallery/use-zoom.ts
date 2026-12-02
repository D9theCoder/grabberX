"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import {
  clampZoomScale,
  FIT_VIEW,
  mediaBoundsOf,
  panRaw,
  pinchZoomRaw,
  restingView,
  rubberView,
  zoomAt,
} from "@/components/gallery/zoom";
import type { ZoomView } from "@/components/gallery/zoom";
import {
  animate,
  decayedVelocity,
  isNotchWheel,
  matrixOf,
  smoothToward,
  SPRINGS,
  springCurve,
  VelocityTracker,
} from "@/lib/motion";
import type { SpringSpec } from "@/lib/motion";

const WHEEL_TIME_CONSTANT_MS = 120;
const FLING_STOP = 0.02;
const WHEEL_SENSITIVITY = 0.0015;

export interface ZoomPinch {
  startView: ZoomView;
  startDistance: number;
  startPx: number;
  startPy: number;
}

export interface ZoomControls {
  /** The view the zoom is heading for or resting at; its scale is what decides whether the picture is zoomed. */
  view: () => ZoomView;
  /** Takes a hold on the picture: a running settle stops where it is. Call on pointer down. */
  grab: () => void;
  pinch: (start: ZoomPinch, distance: number, px: number, py: number) => void;
  pan: (dx: number, dy: number, time: number) => void;
  /** Lets go of a pinch or pan: flings with the pan's speed, then eases back inside the limits. */
  release: (time: number, fling?: boolean) => void;
  animateTo: (target: ZoomView, spring?: SpringSpec) => void;
  zoomBy: (factor: number, px?: number, py?: number) => void;
  reset: (animated?: boolean) => void;
  wheel: (event: WheelEvent, px: number, py: number) => void;
  /** Clears the transform of a picture that is about to be replaced. */
  discard: () => void;
}

/**
 * Pinch, pan, wheel and double-tap zoom for the picture in a viewer, with the physics of a photo app: gestures may
 * pull past the limits and are eased back, a released pan keeps gliding, a mouse wheel eases toward its target.
 * The hook alone writes the picture's `transform`.
 */
export function useZoom({
  stage,
  media,
  onScale,
}: {
  stage: RefObject<HTMLElement | null>;
  media: () => HTMLElement | null;
  onScale?: (scale: number) => void;
}): ZoomControls {
  const view = useRef<ZoomView>(FIT_VIEW);
  const flight = useRef<Animation | null>(null);
  const heading = useRef<ZoomView | null>(null);
  const resumeTo = useRef<ZoomView | null>(null);
  const frame = useRef(0);
  const tracker = useRef(new VelocityTracker());
  const wheelTarget = useRef<{ scale: number; px: number; py: number } | null>(null);
  const reported = useRef(1);
  const latest = useRef({ media, onScale });
  latest.current = { media, onScale };

  const bounds = useCallback(() => mediaBoundsOf(stage.current, latest.current.media()), [stage]);

  const report = useCallback((scale: number) => {
    const rounded = Math.round(scale * 10) / 10;
    if (rounded === reported.current) return;
    reported.current = rounded;
    latest.current.onScale?.(scale);
  }, []);

  const paint = useCallback((shown: ZoomView) => {
    const element = latest.current.media();
    if (!element) return;
    element.style.transform = shown.scale === 1 && shown.x === 0 && shown.y === 0 ? "" : `translate3d(${shown.x}px, ${shown.y}px, 0) scale(${shown.scale})`;
  }, []);

  const halt = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    wheelTarget.current = null;
    const running = flight.current;
    flight.current = null;
    resumeTo.current = running ? heading.current : null;
    const element = latest.current.media();
    if (running && element) {
      const matrix = matrixOf(element);
      const seen = { scale: matrix.a, x: matrix.e, y: matrix.f };
      running.cancel();
      view.current = seen;
      paint(seen);
    } else {
      running?.cancel();
    }
  }, [paint]);

  const set = useCallback(
    (raw: ZoomView) => {
      view.current = raw;
      paint(rubberView(raw, bounds()));
      report(raw.scale);
    },
    [bounds, paint, report],
  );

  const animateTo = useCallback(
    (target: ZoomView, spec: SpringSpec = SPRINGS.zoom) => {
      halt();
      const element = latest.current.media();
      const from = rubberView(view.current, bounds());
      view.current = target;
      report(target.scale);
      const to = `translate3d(${target.x}px, ${target.y}px, 0) scale(${target.scale})`;
      paint(target);
      if (!element) return;
      const spring = springCurve(spec);
      const running = animate(
        element,
        [{ transform: `translate3d(${from.x}px, ${from.y}px, 0) scale(${from.scale})` }, { transform: to }],
        { duration: spring.duration, easing: spring.easing },
      );
      if (!running) return;
      flight.current = running;
      heading.current = target;
      running.addEventListener("finish", () => {
        if (flight.current === running) flight.current = null;
      });
    },
    [bounds, halt, paint, report],
  );

  const release = useCallback(
    (time: number, fling = true) => {
      // A touch that caught a settling zoom and let go without moving carries on to where it was heading.
      const resume = resumeTo.current;
      resumeTo.current = null;
      if (resume) {
        animateTo(resume);
        return;
      }
      const velocity = tracker.current.velocity(time);
      tracker.current.reset();
      const limits = bounds();
      const raw = view.current;
      const rest = restingView(raw, limits);
      const inside = rest.scale === raw.scale && rest.x === raw.x && rest.y === raw.y;
      const speed = Math.hypot(velocity.x, velocity.y);
      if (!fling || raw.scale <= 1.04 || speed < FLING_STOP * 4) {
        if (!inside) animateTo(rest, SPRINGS.release);
        return;
      }
      let vx = velocity.x;
      let vy = velocity.y;
      let last = performance.now();
      const step = (now: number) => {
        const elapsed = Math.min(48, now - last);
        last = now;
        const current = view.current;
        const next = panRaw(current, vx * elapsed, vy * elapsed);
        const shown = restingView(next, limits);
        const past = shown.x !== next.x || shown.y !== next.y;
        vx = decayedVelocity(vx, elapsed, past ? 60 : 325);
        vy = decayedVelocity(vy, elapsed, past ? 60 : 325);
        set(next);
        if (Math.hypot(vx, vy) < FLING_STOP || (past && Math.hypot(vx, vy) < 0.25)) {
          frame.current = 0;
          animateTo(restingView(view.current, limits), SPRINGS.release);
          return;
        }
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [animateTo, bounds, set],
  );

  const wheel = useCallback(
    (event: WheelEvent, px: number, py: number) => {
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      const factor = Math.exp(-delta * WHEEL_SENSITIVITY);
      if (!isNotchWheel(event)) {
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        wheelTarget.current = null;
        if (flight.current) halt();
        const next = zoomAt(view.current, view.current.scale * factor, px, py, bounds());
        view.current = next;
        paint(next);
        report(next.scale);
        return;
      }
      if (flight.current) halt();
      resumeTo.current = null;
      const base = wheelTarget.current?.scale ?? view.current.scale;
      wheelTarget.current = { scale: clampZoomScale(base * factor), px, py };
      if (frame.current) return;
      let last = performance.now();
      const step = (now: number) => {
        const target = wheelTarget.current;
        if (!target) {
          frame.current = 0;
          return;
        }
        const scale = smoothToward(view.current.scale, target.scale, now - last, WHEEL_TIME_CONSTANT_MS);
        last = now;
        const done = Math.abs(scale - target.scale) < 0.002;
        const next = zoomAt(view.current, done ? target.scale : scale, target.px, target.py, bounds());
        view.current = next;
        paint(next);
        report(next.scale);
        if (done) {
          wheelTarget.current = null;
          frame.current = 0;
          return;
        }
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [bounds, halt, paint, report],
  );

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return useMemo<ZoomControls>(
    () => ({
      view: () => view.current,
      grab: () => {
        halt();
        tracker.current.reset();
      },
      pinch: (start, distance, px, py) => {
        resumeTo.current = null;
        set(pinchZoomRaw(start.startView, start.startDistance, start.startPx, start.startPy, distance, px, py));
      },
      pan: (dx, dy, time) => {
        resumeTo.current = null;
        const next = panRaw(view.current, dx, dy);
        const shown = rubberView(view.current, bounds());
        tracker.current.push(shown.x + dx, shown.y + dy, time);
        set(next);
      },
      release,
      animateTo,
      zoomBy: (factor, px = 0, py = 0) =>
        animateTo(zoomAt(view.current, view.current.scale * factor, px, py, bounds())),
      reset: (animated = true) => {
        if (animated) {
          animateTo(FIT_VIEW);
          return;
        }
        halt();
        view.current = FIT_VIEW;
        paint(FIT_VIEW);
        report(1);
      },
      wheel,
      discard: () => {
        halt();
        view.current = FIT_VIEW;
        const element = latest.current.media();
        if (element) element.style.transform = "";
        report(1);
      },
    }),
    [animateTo, bounds, halt, paint, release, report, set, wheel],
  );
}
