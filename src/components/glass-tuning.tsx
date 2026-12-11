"use client";

import { useLayoutEffect } from "react";
import { COHESION, CURSOR_LIGHT, DEFAULT_GLASS_FRAME_MIN, FRAME_CAP, getGlassEngine, PULL } from "@/components/liquid-glass/engine";
import { invalidateGlassRuntime } from "@/components/liquid-glass/controls/glass/runtime";
import type { GlassView } from "@/components/liquid-glass/engine";
import { STANDARD_GLASS, tuneGlass } from "@/lib/glass-settings";
import type { GlassSettings } from "@/lib/glass-settings";

/*
 * The kit takes most of these options on only a few of its components, but every piece of glass is drawn by its one
 * engine. So each piece is changed here, as it registers with that engine, and the kit's files stay as they are.
 */

const views = new Set<GlassView>();
let current = STANDARD_GLASS;
let hooked = false;

function hookedEngine() {
  const engine = getGlassEngine();
  if (!engine || hooked) return engine;
  hooked = true;
  const { add, remove } = engine;
  engine.add = (view) => {
    const lens = view.lens;
    view.lens = (refresh) => {
      const frame = lens.call(view, refresh);
      return frame && tuneGlass(frame, current);
    };
    views.add(view);
    add.call(engine, view);
  };
  engine.remove = (view) => {
    views.delete(view);
    remove.call(engine, view);
  };
  return engine;
}

function apply(settings: GlassSettings) {
  current = settings;
  CURSOR_LIGHT.on = settings.pointerLight;
  PULL.on = settings.stretch;
  COHESION.on = settings.merge;
  FRAME_CAP.minMs = settings.highRefresh ? 0 : DEFAULT_GLASS_FRAME_MIN;
  // The kit's own way to colour its glass. The viewer sets its own, so it stays dark.
  if (settings.tint) document.documentElement.style.setProperty("--glass-tint", settings.tint);
  else document.documentElement.style.removeProperty("--glass-tint");
  invalidateGlassRuntime();
  const engine = hookedEngine();
  if (!engine) return;
  views.forEach((view) => (view.dirty = true));
  engine.wake();
}

/**
 * Put it before the page in the tree. Glass registers itself in an effect, and this layout effect has to have run by
 * then.
 */
export function GlassTuning({ settings }: { settings: GlassSettings }) {
  useLayoutEffect(() => apply(settings), [settings]);
  return null;
}
