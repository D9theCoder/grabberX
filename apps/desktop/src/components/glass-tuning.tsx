"use client";

import { useLayoutEffect } from "react";
import { announceGlass, COHESION, getGlassEngine, PULL, setGlassTempo } from "@/components/liquid-glass/engine";
import type { GlassLens, GlassPart, GlassView } from "@/components/liquid-glass/engine";
import { PANEL_DARK } from "@/components/liquid-glass/glass-surface";
import { FRAME_CAP } from "@/lib/frame-cap";
import { calmGlass, LIQUID_DARK, rgbOf, STANDARD_GLASS, tuneGlass } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings } from "@grabberx/shared/lib/glass-settings";

/*
 * The kit takes most of these options on only a few of its components, but every piece of glass is drawn by its one
 * engine. So each piece is changed here, as it registers with that engine, and the kit's files stay as they are.
 */

/**
 * The kit's own tint for clear glass. Said out loud, because glass that is given none covers and blurs text behind it by
 * an amount no setting can take away. (Hybrid and Frosted glass
 * have a tone of their own instead, and take none: `useClearTint`.)
 */
export const CLEAR_TINT = 0.6;

// What opens out of a control on a dark page has the control's own colour.
Object.assign(PANEL_DARK.liquid, { color: LIQUID_DARK, rgb: rgbOf(LIQUID_DARK) });

/** How much of the kit's light a press lets into a painted control. All of it turns light grey white, and dark grey too light for its words. */
const FLAT_PRESS = 0.12;

/** A painted control has the kit's motion but no light, edge or shadow, and takes nothing from Settings â†’ Glass. */
const flatten = (lens: GlassLens): GlassLens => ({
  ...lens,
  shadow: 0,
  cursorLight: false,
  pointerLight: false,
  tune: { ...lens.tune, rim: 0, fresnel: 0, inner: 0, reflection: 0, caustic: 0, mirror: 0 },
  glow: lens.glow && { ...lens.glow, amount: lens.glow.amount * FLAT_PRESS },
});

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
    const flat = view.canvas.closest("[data-flat]") !== null;
    if (flat && view.button) {
      view.button = false;
      view.flash = FLAT_PRESS;
    }
    view.lens = (refresh) => {
      const frame = lens.call(view, refresh);
      if (flat) return frame && flatten(frame);
      // The viewer is dark in both themes, whatever the tint.
      return frame && tuneGlass(frame, current.tint && view.canvas.closest("[data-viewer]") ? { ...current, tint: null } : current);
    };
    views.add(view);
    // The kit can't know that the settings bend this glass another way, and would compile that shader on the first frame.
    if (view.parts && current.surface === "liquid" && current.bendStyle !== "rim") view.parts = [...view.parts, "bend"];
    add.call(engine, view);
  };
  engine.remove = (view) => {
    views.delete(view);
    remove.call(engine, view);
  };
  return engine;
}

/** What the kit draws a list with as it leaves its button. */
const listParts = (): GlassPart[] => (current.surface === "liquid" && current.bendStyle !== "rim" ? ["frame", "blob", "bend"] : ["frame", "blob"]);

export const announceListGlass = () => announceGlass(...listParts());

/**
 * Whether a list of the kit can open at once. With an empty shader cache Direct3D takes up to half a minute for its program,
 * and a list opened before that would stop the whole window until it is there.
 */
export const isListGlassReady = () => hookedEngine()?.compiled(listParts()) ?? true;

function apply(settings: GlassSettings) {
  current = settings;
  PULL.on = settings.stretch;
  COHESION.on = settings.merge;
  FRAME_CAP.on = settings.limitFrames;
  setGlassTempo(settings.tempo);
  const root = document.documentElement;
  // `glass.css` takes this for the glass of a dark page while no tint is chosen.
  if (settings.surface === "liquid") root.style.setProperty("--liquid-dark", LIQUID_DARK);
  else root.style.removeProperty("--liquid-dark");
  root.toggleAttribute("data-liquid", settings.surface === "liquid");
  // The kit's own way to colour Liquid glass, which goes dark under a dark colour. `tuneGlass` colours the others.
  if (settings.tint && settings.surface === "liquid") root.style.setProperty("--glass-tint", settings.tint);
  else root.style.removeProperty("--glass-tint");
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
  useLayoutEffect(() => {
    const less = window.matchMedia("(prefers-reduced-transparency: reduce)");
    const root = document.documentElement;
    const draw = () => {
      root.toggleAttribute("data-less-transparency", less.matches && settings.followSystem);
      apply(calmGlass(settings, less.matches));
    };
    draw();
    less.addEventListener("change", draw);
    return () => {
      less.removeEventListener("change", draw);
      root.removeAttribute("data-less-transparency");
    };
  }, [settings]);
  return null;
}
