"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MutableRefObject, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { animate, clamp, DURATION, finishedOf, rubberBand, SPRINGS, springCurve, VelocityTracker } from "@/lib/motion";
import { cn } from "@/lib/cn";

const DISMISS_DISTANCE = 90;
const DISMISS_VELOCITY = 0.5;

/**
 * A panel that rises from the bottom edge and leaves by sliding back down. It goes when its `open` turns false,
 * when the scrim is tapped, or when it is dragged down; the last two call `onClose` once it is out of sight.
 */
export function PhoneSheet({
  open,
  onClose,
  onHeight,
  dismissRef,
  scrim = true,
  position = "fixed inset-x-0 bottom-0 z-50",
  className,
  children,
  ...aria
}: {
  open: boolean;
  onClose: () => void;
  /** Reports the panel's height so the page behind can make room. */
  onHeight?: (height: number) => void;
  /** Filled with a function that slides the sheet out and then calls `onClose`. */
  dismissRef?: MutableRefObject<(() => void) | null>;
  scrim?: boolean;
  position?: string;
  className?: string;
  children: ReactNode;
  role?: string;
  "aria-label"?: string;
}) {
  const [present, setPresent] = useState(open);
  const panel = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLButtonElement>(null);
  const leaving = useRef(false);
  const drag = useRef<{ pointerId: number; startY: number; tracker: VelocityTracker } | null>(null);
  const latest = useRef({ onClose, onHeight });
  latest.current = { onClose, onHeight };

  const slideIn = useCallback(() => {
    const element = panel.current;
    if (!element) return;
    const spring = springCurve(SPRINGS.sheet);
    animate(element, [{ transform: "translate3d(0, 100%, 0)" }, { transform: "translate3d(0, 0, 0)" }], {
      duration: spring.duration,
      easing: spring.easing,
    });
    if (shade.current) animate(shade.current, [{ opacity: 0 }, { opacity: 1 }], { duration: DURATION.base, easing: "linear" });
  }, []);

  const leave = useCallback(async (then?: () => void) => {
    const element = panel.current;
    if (leaving.current || !element) return;
    leaving.current = true;
    const current = new DOMMatrix(getComputedStyle(element).transform).f;
    element.style.transform = "translate3d(0, 100%, 0)";
    if (shade.current) {
      const opacity = Number.parseFloat(getComputedStyle(shade.current).opacity);
      shade.current.style.opacity = "0";
      animate(shade.current, [{ opacity }, { opacity: 0 }], { duration: DURATION.fast, easing: "linear" });
    }
    const spring = springCurve(SPRINGS.release);
    await finishedOf(
      animate(element, [{ transform: `translate3d(0, ${current}px, 0)` }, { transform: "translate3d(0, 100%, 0)" }], {
        duration: Math.min(spring.duration, 260),
        easing: spring.easing,
      }),
    );
    leaving.current = false;
    then?.();
  }, []);

  useLayoutEffect(() => {
    if (open) setPresent(true);
  }, [open]);

  useLayoutEffect(() => {
    if (open && present) slideIn();
  }, [open, present, slideIn]);

  useEffect(() => {
    if (open || !present) return;
    void leave(() => setPresent(false));
  }, [open, present, leave]);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || !present) return;
    const report = () => latest.current.onHeight?.(element.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => {
      observer.disconnect();
      latest.current.onHeight?.(0);
    };
  }, [present]);

  const dismiss = useCallback(() => void leave(() => latest.current.onClose()), [leave]);
  useEffect(() => {
    if (!dismissRef) return;
    dismissRef.current = dismiss;
    return () => {
      dismissRef.current = null;
    };
  }, [dismiss, dismissRef]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    drag.current = { pointerId: event.pointerId, startY: event.clientY, tracker: new VelocityTracker() };
    drag.current.tracker.push(0, 0, performance.now());
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    const element = panel.current;
    if (!current || !element || event.pointerId !== current.pointerId) return;
    const dy = event.clientY - current.startY;
    if (dy < 4 && !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    const shown = dy > 0 ? dy : -rubberBand(-dy, 120);
    element.style.transform = `translate3d(0, ${shown}px, 0)`;
    if (shade.current) shade.current.style.opacity = String(clamp(1 - dy / (element.offsetHeight || 1), 0, 1));
    current.tracker.push(0, dy, performance.now());
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    const element = panel.current;
    if (!current || !element || event.pointerId !== current.pointerId) return;
    drag.current = null;
    const dy = event.clientY - current.startY;
    const speed = current.tracker.velocity(performance.now()).y;
    if (dy > DISMISS_DISTANCE || (dy > 20 && speed > DISMISS_VELOCITY)) {
      dismiss();
      return;
    }
    if (dy <= 0) {
      element.style.transform = "";
      return;
    }
    const spring = springCurve(SPRINGS.release);
    element.style.transform = "";
    animate(element, [{ transform: `translate3d(0, ${dy}px, 0)` }, { transform: "translate3d(0, 0, 0)" }], {
      duration: spring.duration,
      easing: spring.easing,
    });
    if (shade.current) {
      shade.current.style.opacity = "";
      animate(shade.current, [{ opacity: clamp(1 - dy / element.offsetHeight, 0, 1) }, { opacity: 1 }], { duration: DURATION.fast });
    }
  }

  if (!present) return null;
  return (
    <>
      {scrim ? (
        <button
          ref={shade}
          type="button"
          aria-label="Close the menu"
          onClick={dismiss}
          className="fixed inset-0 z-50 cursor-default bg-stage/40"
        />
      ) : null}
      <div
        ref={panel}
        className={cn(position, "flex max-h-[70dvh] flex-col rounded-t-lg border-t border-line bg-paper text-ink shadow-float [--focus:var(--color-focus)]", className)}
        {...aria}
      >
        <div
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          className="flex flex-none touch-none justify-center py-2.5"
        >
          <span aria-hidden="true" className="h-1.25 w-9 rounded-full bg-fill-2" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </>
  );
}
