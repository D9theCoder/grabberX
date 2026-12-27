/**
 * The phone's glass, worked out from the app's own code: the shader and the numbers it is given come from the Kotlin of
 * modules/liquid-glass, and the settings from src/core/glass-settings.ts. Only what moves it (a press, a neighbour, a
 * droplet) is written again here, because on a phone that is spread over views and springs: see HAND_COPIED.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "../../e2e/load-app.mjs";
import { kotlin } from "./kotlin.mjs";

const KOTLIN = fileURLToPath(new URL("../../modules/liquid-glass/android/src/main/java/expo/modules/grabberxglass/", import.meta.url));
const source = (name) => readFileSync(join(KOTLIN, name), "utf8").replaceAll("\r", "");

/**
 * What of the Kotlin this file says again in JavaScript, each with a fingerprint of the original. When one changes, look
 * whether the JavaScript still says the same, change it if not, and put the new fingerprint here (`glass.test.mjs` and
 * the command itself say which).
 */
const HAND_COPIED = {
  // pieceOf, heldAt, tiltedBy and meltTogether below.
  "GlassSurfaceView.kt: smallness": "c87323bb6a52",
  "GlassSurfaceView.kt: flashReach": "2476a2de339b",
  // landedOn below.
  "GlassSurfaceView.kt: flashState": "2c3fcc9d9cce",
  "GlassSurfaceView.kt: landed": "9e2bb3329401",
  "GlassSurfaceView.kt: motion": "070efb995fdf",
  "GlassSurfaceView.kt: followNeighbors": "944421d9f153",
  // heldAt: how far a held button swells.
  "GlassPressView.kt: step": "4e52a9fdbfd8",
  // trackLens below.
  "GlassTrackView.kt: apply": "6b217c84527c",
  // `draw` in paint.mjs: the layers a piece is made of.
  "LensLayers.kt: record": "b9cc89191cf5",
};

/** A function's text from its name to the line that closes it, without the comments. */
function functionText(file, name) {
  const found = new RegExp(`\\n( *)(?:private |internal )?fun ${name}\\([\\s\\S]*?(?:\\n\\1}|\\n(?=\\n))`).exec(source(file));
  if (!found) return null;
  return found[0].replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "").replace(/\s+/g, " ").trim();
}

/** The hand-copied parts that are not what they were when they were copied, with the fingerprint they have now. */
export function changedSince() {
  return Object.entries(HAND_COPIED).flatMap(([part, known]) => {
    const [file, name] = part.split(": ");
    const text = functionText(file, name);
    const now = text === null ? "gone" : createHash("sha256").update(text).digest("hex").slice(0, 12);
    return now === known ? [] : [{ part, now }];
  });
}

const SHADERS = ["GlassShapes.kt", "GlassFace.kt", "DesktopGlassShader.kt", "HybridGlassShader.kt"];
const files = ["GlassCommon.kt", "GlassLens.kt", ...SHADERS, "GlassSurfaceView.kt", "GlassPressView.kt", "GlassTrackView.kt", "TiltLight.kt"];
const ask = kotlin(Object.fromEntries(files.map((name) => [name, source(name)])));

const { glassMaterial, parseGlassSettings, SHEEN, sheenOf, STANDARD_GLASS } = await app("core/glass-settings");
const { smallness } = await app("core/menu-motion");
export { STANDARD_GLASS };

/** Settings → Glass with some of them changed, put through the app's own check: what it refuses is an error here. */
export function settingsWith(changes) {
  const settings = parseGlassSettings(JSON.stringify({ ...STANDARD_GLASS, ...changes }));
  for (const [name, value] of Object.entries(changes)) {
    if (!(name in STANDARD_GLASS)) throw new Error(`There is no glass setting "${name}". There are: ${Object.keys(STANDARD_GLASS).join(", ")}.`);
    if (settings[name] !== value) throw new Error(`"${value}" is no value for ${name}.`);
  }
  return settings;
}

/** "#ff375f" as the whole number Android has for it. */
export const colorOf = (hex) => (hex ? (0xff000000 | parseInt(hex.slice(1), 16)) | 0 : null);

/** The shaders as the app holds them, for Skia. */
export const SHADERS_OF = { liquid: ask("DesktopGlassShader").SOURCE, hybrid: ask("HybridGlassShader").SOURCE, gamma: ask("HybridGlassShader").GAMMA };
export const AROUND_SCALE = ask("AROUND_SCALE");

const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = ask("smoothstep");
const clamp = (x, low, high) => Math.min(Math.max(x, low), high);

const STILL = {
  light: 0, touchX: 0, touchY: 0, press: 0, glowX: 0, glowY: 0, glowReach: 0, glow: 0, leanMix: 0, leanX: 0, leanY: -1, tilt: 0,
  dropX: 0, dropR: 0, dropK: 0, bodyPull: 1, neighbors: [], melt: ask("MELT_DP"), growX: 0, growY: 0, shape: null, host: null,
};

/**
 * One piece of glass. Sizes are in dp. `tint` paints it in a colour of its own, `grown` is how far a menu has come out of its
 * control (`rest`), `floating` a bar that stands off the page, `overGlass` a lens over a track of glass. `kind` is what the app calls it (control, media, surface, panel), `held` a finger on
 * it as {x, y} from its middle, `tilt` how the phone leans, `drop` a droplet {out, size, room}, `lens` a knob that turns clear, open by `press`, and
 * `swell` a menu on its way out of the control `host` ({x, y, width, height} from the piece's middle), as a frame of core/menu-motion.ts, and
 * `landed` the height of the track that a lens on a `track` has just come to rest on, whose light is at its brightest.
 */
export function pieceOf(piece, { settings, dark, density, screen }) {
  const { width, height, radius = Math.min(width, height) / 2, kind = "control", held, lens, rest, press = 0, drop, tint, ground, shadow = true, floating = false, grown = 1, overGlass = false, tilt, landed, swell, host } = piece;
  const { tint: chosen, ...material } = glassMaterial(settings, kind);
  const made = Object.assign(ask("GlassMaterial")(), material, {
    cornerRadius: radius,
    dark: dark || kind === "media",
    tintColor: colorOf(tint?.color ?? chosen),
    tintStrength: tint?.strength ?? 1,
    ground: colorOf(ground),
    shadow,
    floating,
    grown,
    lens: Boolean(lens),
    emerged: swell?.emerged ?? 1,
    overGlass,
    sheen: SHEEN[sheenOf(kind)],
    restWidth: rest?.width ?? 0,
    restHeight: rest?.height ?? host?.height ?? 0,
    bodyInset: drop?.room ?? 0,
  });
  const size = { width: Math.round(width * density), height: Math.round(height * density) };
  const motion = { ...STILL, melt: ask("MELT_DP") * density, ...(held ? heldAt(held, size, density, settings, lens) : {}), ...(drop ? dropletOf(drop, size, density) : {}) };
  if (tilt) Object.assign(motion, tiltedBy(tilt, motion));
  if (lens) motion.press = press;
  if (piece.track) motion.shape = trackLens(piece.track, press, density);
  if (swell) {
    const px = (...lengths) => lengths.map((length) => length * density);
    motion.shape = ask("GlassShape")(...px(swell.x, swell.y, swell.width / 2, swell.height / 2, swell.corner), 0);
    motion.host = ask("Host")(...px(host.x, host.y, host.width / 2, host.height / 2, swell.neckWidth, swell.neckSoft), smallness(host));
  }
  if (landed) Object.assign(motion, landedOn(landed, motion.shape, density));
  // The whole button swells a little too, not only its glass (GlassPressView.kt).
  const scale = held && !lens && settings.stretch ? Math.min(1 + ask("PRESS_SCALE"), 1 + (2 * ask("MAX_GROW_DP")) / width) : 1;
  if (scale !== 1) Object.assign(motion, { growX: motion.growX / scale, growY: motion.growY / scale });
  return { piece, material: made, motion, ...size, scale, screen, density };
}

/** Everything a finger does once the springs have come to rest: the light, the flash, the leaning rim and the swell. */
function heldAt({ x, y }, { width, height }, density, settings, lens) {
  const Glow = ask("Glow");
  const small = 1 - smoothstep(2, 2.4, width / Math.max(height, 1));
  const [px, py] = [x * density, y * density];
  const far = Math.hypot(px, py);
  const flash = !lens;
  return {
    light: settings.pointerLight ? 1 : 0,
    touchX: px,
    touchY: py,
    press: 1,
    glowX: flash ? clamp(px, -width / 2, width / 2) : 0,
    glowY: flash ? clamp(py, -height / 2, height / 2) : 0,
    glowReach: flash ? height * (lerp(Glow.REACH, Glow.REACH_SMALL, small) + lerp(Glow.SPREAD, Glow.SPREAD_SMALL, small)) : 0,
    glow: flash ? Glow.AMOUNT : 0,
    leanMix: settings.pointerLight && !lens ? 1 : 0,
    leanX: far > 0.5 ? px / far : 0,
    leanY: far > 0.5 ? py / far : -1,
    growX: settings.stretch && !lens ? height * ask("HOVER_GROW") : 0,
    growY: settings.stretch && !lens ? height * ask("HOVER_GROW") : 0,
  };
}

/** The light of a phone leaned by {x, y}, y down, as shares of gravity, with a finger's light over it (`motion`, TiltLight.kt). */
function tiltedBy({ x, y }, { leanMix, leanX, leanY }) {
  const far = Math.hypot(x, y);
  const share = ask("tiltShare")(far) * (1 - leanMix);
  const [towardX, towardY] = [leanX * leanMix + (far && (x / far) * share), leanY * leanMix + (far && (y / far) * share)];
  const lean = Math.hypot(towardX, towardY);
  return { tilt: share, leanMix: Math.min(1, lean), ...(lean > 1e-4 ? { leanX: towardX / lean, leanY: towardY / lean } : {}) };
}

/** A droplet on its way out of the trailing end, `out` from 0 to 1. */
function dropletOf({ out, size: dp }, { width }, density) {
  const size = dp * density;
  const t = clamp(out, 0, 1.06);
  const shown = t > 0.001;
  return {
    dropX: shown ? width / 2 - size / 2 : 0,
    dropR: shown ? size / 2 : 0,
    // While it leaves, the bridge isn't held flat (`closing` is 0).
    dropK: shown ? size * 0.34 * smoothstep(0, 0.15, t) * (1 - smoothstep(0.8, 1, t)) : 0,
    bodyPull: t,
  };
}

/** Where a track puts its lens: over an option `width` by `height` dp whose middle is `x` dp from the track's. */
function trackLens({ x, width, height }, press, density) {
  const p = clamp(press, -0.12, 1.15);
  const halfX = (width / 2) * (1 + ask("TRAVEL_W") * p) * density;
  const halfY = (height / 2) * (1 + ask("TRAVEL_H") * p) * density;
  const unit = Math.max(0.01, ((height * (1 + ask("TRAVEL_H"))) / ask("DESIGN_HEIGHT")) * density);
  return ask("GlassShape")(x * density, 0, halfX, halfY, -1, unit);
}

/** The light on a lens as it lands on a track `height` dp tall: that of a choice, in the middle of the lens. */
function landedOn(height, shape, density) {
  const Glow = ask("Glow");
  return { glowX: shape.centerX, glowY: shape.centerY, glowReach: height * density * Glow.SELECT_REACH, glow: Glow.SELECT * Glow.AMOUNT };
}

/** Gives each piece of one group the ones close enough to melt into it. `at` is each piece's middle, px. */
export function meltTogether(pieces) {
  for (const one of pieces) {
    const melt = ask("MELT_DP") * one.density;
    one.motion.neighbors = pieces
      .filter((other) => other !== one)
      .flatMap((other) => {
        const [sx, ox] = [one.scale, other.scale];
        const halfX = ((other.width / 2 + other.motion.growX) * ox) / sx;
        const halfY = ((other.height / 2 + other.motion.growY) * ox) / sx;
        const x = (other.at.x - one.at.x) / sx;
        const y = (other.at.y - one.at.y) / sx;
        const gap = Math.max(Math.abs(x) - halfX - one.width / 2 - one.motion.growX, Math.abs(y) - halfY - one.height / 2 - one.motion.growY);
        if (gap > melt) return [];
        const { glowX, glowY, glowReach, glow } = other.motion;
        return [
          {
            x, y, halfX, halfY,
            radius: Math.max(0, Math.min((other.material.cornerRadius * other.density * ox) / sx, Math.min(halfX, halfY) - 0.5)),
            glowX: x + (glowX * ox) / sx,
            glowY: y + (glowY * ox) / sx,
            glowReach: (glowReach * ox) / sx,
            glow,
            join: (1 - smoothstep(melt / 4, melt / 2, gap)) * ask("BRIDGE_LIGHT"),
          },
        ];
      })
      .sort((a, b) => Math.abs(a.x) + Math.abs(a.y) - Math.abs(b.x) - Math.abs(b.y))
      .slice(0, 2);
  }
}

/** What GlassLens.kt makes of a piece. */
export function lensOf({ material, motion, width, height, density, screen }) {
  return ask("lensOf")(material, width, height, density, Math.round(screen.width * density), Math.round(screen.height * density), ask("GlassMotion").withNames([], motion));
}

const told = new Map();
const heard = kotlin(Object.fromEntries(SHADERS.map((name) => [name, source(name)])), {
  shader: { setFloatUniform: (name, ...values) => void told.set(name, values) },
  RenderEffect: { createRuntimeShaderEffect: () => null },
});
const tell = { liquid: heard("DesktopGlassShader").effect, hybrid: heard("HybridGlassShader").effect };

/** Which of the two shaders draws a piece. */
export const kindOf = (lens) => (lens.face ? "hybrid" : "liquid");

/** What the Kotlin of its shader then tells it, by the shader's own names. */
export function uniformsOf(lens, centerX, centerY, width, height) {
  told.clear();
  tell[kindOf(lens)](lens, centerX, centerY, width, height);
  return new Map(told);
}
