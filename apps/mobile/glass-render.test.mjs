import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { changedSince, kindOf, lensOf, meltTogether, pieceOf, settingsWith, SHADERS_OF, uniformsOf } from "./scripts/glass/app-glass.mjs";
import { kotlin } from "./scripts/glass/kotlin.mjs";
import { app as load } from "./e2e/load-app.mjs";
import { LIGHT_SHADE } from "@grabberx/shared/lib/glass-settings";

const { swellAt, swellOf, swellShape } = await load("core/menu-motion");

// `npm run glass` draws with the app's own numbers only as long as it can read the Kotlin they are in.

const number = fc.double({ min: -1000, max: 1000, noNaN: true });

describe("Kotlin read in Node", () => {
  const ask = kotlin({
    "Try.kt": `
      package some.where
      import kotlin.math.max

      private const val HALF = 0.5f
      /** Not read: nothing here asks for it. */
      class Other(context: Context) : View(context) { init { launch { delay(1) } } }
      internal data class Box(val left: Float, val right: Float = left + 1f) {
        val width: Float
          get() = right - left
        fun holds(x: Float) = x >= left && x < right
      }
      private object Speeds { const val FAST = 2f; const val SLOW = 0.25f }
      fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t
      fun pick(kind: String, x: Float): Float {
        val fast = kind == "fast" ||
          kind == "faster"
        val y: Float
        if (x < 0f) {
          y = -x
        } else {
          y = x
        }
        return when (kind) {
          "slow", "slower" -> y * Speeds.SLOW
          "none" -> 0f
          else -> if (fast) y * Speeds.FAST else y
        }
      }
      fun fill(values: List<Float>?): List<Float> {
        val out = ArrayList<Float>(4)
        values?.take(3)?.forEachIndexed { i, value -> out.add(value + i) }
        while (out.size < 4) out.add(0f)
        return out
      }
      fun box(at: Float) = Box(right = at + HALF, left = at)
      fun whole(a: Int) = a / 2
      fun unknown(a: Float) = a.pow(2)
    `,
  });

  holds("sums, brackets and signs come out as they do here", [number, number, number], (a, b, t) => {
    expect(ask("lerp")(a, b, t)).toBe(a + (b - a) * t);
  });
  holds("a choice is made as Kotlin makes it", [fc.constantFrom("slow", "slower", "fast", "faster", "none", "other"), number], (kind, x) => {
    const y = Math.abs(x);
    expect(ask("pick")(kind, x)).toBe({ slow: y / 4, slower: y / 4, fast: y * 2, faster: y * 2, none: 0, other: y }[kind]);
  });
  holds("lists, and nothing in place of one", [fc.option(fc.array(number, { maxLength: 6 }))], (values) => {
    expect(ask("fill")(values)).toEqual([0, 1, 2, 3].map((i) => (i < 3 && values && i < values.length ? values[i] + i : 0)));
  });
  holds("classes take named values, presets, and work the rest out", [fc.integer({ min: -100, max: 100 })], (at) => {
    const box = ask("box")(at);
    expect([box.left, box.right, box.width, box.holds(at), box.holds(at + 0.5)]).toEqual([at, at + 0.5, 0.5, true, false]);
    expect(ask("Box")(at).width).toBe(1);
  });
  it("says where it stops understanding, and never guesses", () => {
    expect(() => ask("unknown")(2)).toThrow(/Try\.kt:\d+: doesn't know "pow"/);
    expect(() => ask("whole")(3)).toThrow(/division by a whole number/);
    expect(() => ask("Nothing")).toThrow(/no "Nothing"/);
  });
});

describe("a button let go", () => {
  const folder = new URL("./modules/liquid-glass/android/src/main/java/expo/modules/grabberxglass/", import.meta.url);
  const app = kotlin(Object.fromEntries(["GlassCommon.kt", "GlassPressView.kt", "GlassSurfaceView.kt"].map((name) => [name, readFileSync(new URL(name, folder), "utf8").replaceAll("\r", "")])));
  holds("rests as under a pointer, then swings past its rest and back, and is still before its last frame", [fc.constantFrom(60, 90, 120, 144), fc.integer({ min: 300, max: 1500 }), fc.integer({ min: 40, max: 300 })], (hz, heldFor, width) => {
    const dt = 1 / hz;
    const most = (2 * app("MAX_GROW_DP")) / width;
    const [grow, wobble] = [app("Spring")(1, 0), app("Spring")(0, 0)];
    const step = (swollen, under) =>
      [grow.step(1 + Math.min(swollen, most), app("PRESS_OMEGA"), app("PRESS_ZETA"), dt), wobble.step(under, app("HOVER_X_OMEGA"), app("HOVER_X_ZETA"), dt)].some(Boolean);
    // How far the edge of a button 44 dp high stands out from its rest, as `swell` draws it.
    const edge = () => (width / 2) * (grow.x - 1) + 44 * app("HOVER_GROW") * wobble.x;
    for (let t = 0; t < heldFor / 1000; t += dt) step(app("PRESS_SCALE"), 1);
    const seen = [edge()];
    for (let left = app("PULSE_SECONDS"); left > 0; left -= dt) {
      step(app("HOVER_SCALE"), 1);
      seen.push(edge());
    }
    expect(Math.min(...seen)).toBeGreaterThan(2);
    for (let moving = true, frames = 0; moving; frames++) {
      expect(frames).toBeLessThan(2.5 * hz);
      moving = step(0, 0);
      seen.push(edge());
    }
    expect(edge()).toBe(0);
    expect(Math.min(...seen)).toBeLessThan(-0.5);
    // Nothing is cut off: by the end a frame moves the edge by less than can be drawn.
    expect(Math.max(...seen.slice(-6).map(Math.abs))).toBeLessThan(0.1);
  });
});

describe("the glass that is drawn without a phone", () => {
  const uniformsIn = (shader) => new Map([...shader.matchAll(/^uniform (float\d?) (\w+);/gm)].map(([, type, name]) => [name, Number(type.slice(5) || 1)]));
  const uniforms = { liquid: uniformsIn(SHADERS_OF.liquid), hybrid: uniformsIn(SHADERS_OF.hybrid) };
  const size = fc.integer({ min: 20, max: 380 });
  const settings = fc.record({
    surface: fc.constantFrom("hybrid", "liquid", "frosted"),
    frost: fc.integer({ min: 0, max: 200 }),
    edge: fc.integer({ min: 0, max: 200 }),
    transparency: fc.integer({ min: 0, max: 100 }),
    blur: fc.integer({ min: 0, max: 20 }),
    bend: fc.integer({ min: 0, max: 200 }),
    bendStyle: fc.constantFrom("rim", "bezel", "radial"),
    fringe: fc.integer({ min: 0, max: 100 }),
    magnify: fc.integer({ min: 0, max: 100 }),
    saturation: fc.integer({ min: 0, max: 200 }),
    shine: fc.integer({ min: 0, max: 200 }),
    shadow: fc.integer({ min: 0, max: 200 }),
    tint: fc.constantFrom(null, "#ff375f"),
  });
  const more = fc.constantFrom(
    {},
    { held: { x: 5, y: -9 } },
    { drop: { out: 0.6, size: 40, room: 50 } },
    { lens: true, press: 0 },
    { lens: true, press: 1, rest: { width: 30, height: 18 }, ground: "#f5f5f7" },
    { lens: true, press: 0.5, track: { x: 10, width: 60, height: 40 } },
    { lens: true, press: 0.5, overGlass: true, track: { x: 10, width: 60, height: 40 } },
    { kind: "panel", grown: 0.4, rest: { width: 44, height: 44 } },
    { floating: true, tilt: { x: 0.2, y: -0.1 } },
  );
  const context = (changes, dark) => ({ settings: settingsWith(changes), dark, density: 2.625, screen: { width: 411, height: 914 } });

  holds(
    "every value the shader takes is there and is a number, for any glass",
    [size, size, fc.constantFrom("control", "media", "surface", "panel"), fc.boolean(), settings, more],
    (width, height, kind, dark, changes, extra) => {
      const lens = lensOf(pieceOf({ width, height, kind, ...extra }, context(changes, dark)));
      const told = uniformsOf(lens, 100, 100, 400, 400);
      const wanted = uniforms[kindOf(lens)];
      expect(kindOf(lens) === "hybrid").toBe(changes.surface !== "liquid" && !extra.lens);
      expect([...told.keys()].sort()).toEqual([...wanted.keys()].sort());
      for (const [name, values] of told) {
        expect(values.length, name).toBe(wanted.get(name));
        expect(values.every(Number.isFinite), `${name}: ${values}`).toBe(true);
      }
      expect([lens.padX, lens.padTop, lens.padBottom].every((pad) => pad >= 2)).toBe(true);
    },
  );

  holds("glass melts into its neighbour exactly when the two are close, and each sees the other", [fc.integer({ min: 0, max: 30 })], (gap) => {
    const pieces = [{ x: 0 }, { x: 60 + gap }].map(({ x }) => ({ ...pieceOf({ width: 60, height: 44 }, context({}, false)), at: { x: x * 2.625, y: 0 } }));
    meltTogether(pieces);
    const [a, b] = pieces.map((piece) => lensOf(piece).nearCount);
    expect(a).toBe(b);
    // MELT_DP, less the px that rounding can take.
    if (gap <= 5) expect(a).toBe(1);
    if (gap >= 7) expect(a).toBe(0);
  });

  const of = (piece, changes = {}, dark = false) => lensOf(pieceOf(piece, context(changes, dark)));
  const shown = (piece, changes, dark) => JSON.stringify([...uniformsOf(of(piece, changes, dark), 100, 100, 400, 400)]);
  const button = { width: 110, height: 44 };

  holds("every setting of Hybrid glass reaches it, and those of Liquid alone don't", [fc.boolean(), fc.constantFrom({}, { kind: "surface" }, { kind: "media" }, { kind: "panel", height: 200 })], (dark, more) => {
    const piece = { ...button, ...more };
    const changed = (changes) => shown(piece, changes, dark) !== shown(piece, {}, dark);
    // A menu holds words, so nothing bends or parts its colours under them.
    const bends = piece.kind !== "panel";
    // Glass over a photo or video stays as dark as it is.
    const reaches = { transparency: 90, frost: 20, saturation: 200, shine: 200, shadow: 0, ...(piece.kind === "media" ? {} : { tint: "#ff375f" }), ...(bends ? { edge: 200, bend: 0, fringe: 100, magnify: 100 } : {}) };
    for (const [name, value] of Object.entries(reaches)) expect(changed({ [name]: value }), name).toBe(true);
    for (const [name, value] of Object.entries({ blur: 12, bendStyle: "bezel" })) expect(changed({ [name]: value }), name).toBe(false);
    const face = (changes) => of(piece, changes, dark).face;
    expect(face({ edge: 200 }).bezel).toBeCloseTo(2 * face({}).bezel, 6);
    expect(face({ bend: 50 }).pull).toBeCloseTo(0.5 * face({}).pull, 6);
  });

  holds("Hybrid glass is solid at 0 and clear at 100, whatever its colour", [fc.boolean(), fc.constantFrom(null, "#ff375f"), fc.constantFrom("control", "surface", "media", "panel")], (dark, tint, kind) => {
    const [solid, clear] = [0, 100].map((transparency) => of({ ...button, kind }, { transparency, tint }, dark));
    // `lift` and `gain` are what it adds to a light and how much of the light it lets through.
    // A menu holds words, so at 100 transparency it lightens to a readable floor instead of vanishing.
    if (kind === "panel") expect([solid.cover, clear.cover]).toEqual([1, dark ? 0.55 : 0.45]);
    else expect([solid.face.gain, solid.face.curve, clear.face.lift, clear.face.gain, clear.face.curve, clear.face.tinted]).toEqual([0, 0, 0, 1, 0, 0]);
  });

  holds("light Liquid glass has none of the shading that turns a white page grey, whatever the settings", [fc.boolean(), settings, fc.constantFrom("control", "surface", "media")], (dark, changes, kind) => {
    const lens = of({ ...button, kind }, { ...changes, surface: "liquid", tint: null }, dark);
    if (dark || kind === "media") expect(lens.inner).toBeCloseTo(0.1, 6);
    else {
      expect([lens.topReflection, lens.topBase]).toEqual([0, 0]);
      expect(lens.inner).toBeCloseTo(0.1 * LIGHT_SHADE.inner, 6);
      expect(lens.lineAlpha).toBeCloseTo(LIGHT_SHADE.line, 6);
      expect(lens.lineWidth * lens.unit).toBeCloseTo(LIGHT_SHADE.lineWidth * 2.625, 4);
    }
  });

  const rect = (width, height) => fc.record({ width: fc.integer(width), height: fc.integer(height) });
  holds("while a menu swells, what is blurred behind it stays as it is: only the shader is told something new", [rect({ min: 40, max: 200 }, { min: 40, max: 56 }), rect({ min: 200, max: 280 }, { min: 60, max: 500 }), fc.boolean(), settings, fc.boolean()], (control, size, dark, changes, below) => {
    const host = { ...control, x: 20, y: below ? -(size.height + control.height) / 2 - 12 : (size.height + control.height) / 2 + 12 };
    const from = { x: 20 - control.width / 2, y: host.y - control.height / 2, ...control };
    const place = { x: -size.width / 2, y: -size.height / 2, ...size };
    const swell = swellOf(from, place, 24, 6, true);
    const laid = Array.from({ length: 12 }, (_, i) => {
      const at = (swell.length * i) / 11;
      const shape = swellShape(swellAt(swell.open, at), swellAt(swell.bridge, at), from, place, 24);
      const lens = of({ ...size, radius: 24, kind: "panel", host, swell: shape }, changes, dark);
      // `sameBeneath` in LensLayers.kt.
      return JSON.stringify([lens.padX, lens.padTop, lens.padBottom, lens.surface, lens.opaque, lens.blurSigma]);
    });
    expect(new Set(laid).size).toBe(1);
  });

  holds("a menu begins as the button it comes out of, and ends as itself", [fc.boolean(), settings], (dark, changes) => {
    const hybrid = { ...changes, surface: "hybrid" };
    const glass = (piece) => {
      const { lift, gain, curve, saturation, frost, shine, sheen, tinted, cast, castSoft, castY, squircle, panel } = of({ width: 44, height: 44, ...piece }, hybrid, dark).face;
      return { lift, gain, curve, saturation, frost, shine, sheen, tinted, cast, castSoft, castY, squircle, panel };
    };
    const rest = { width: 44, height: 44 };
    expect(glass({ kind: "panel", grown: 0, rest })).toEqual(glass({}));
    expect(glass({ kind: "panel", grown: 1, rest }).panel).toBe(1);
  });

  const lean = fc.record({ x: fc.double({ min: -1, max: 1, noNaN: true }), y: fc.double({ min: -1, max: 1, noNaN: true }) });
  const kinds = fc.constantFrom("control", "media", "surface", "panel");
  holds("a tilted phone lights the higher side of every piece, and one held still changes nothing", [lean, kinds, fc.boolean(), settings], (tilt, kind, dark, changes) => {
    const piece = { ...button, kind };
    const lens = of({ ...piece, tilt }, changes, dark);
    const far = Math.hypot(tilt.x, tilt.y);
    if (lens.tilt > 0) {
      expect(lens.leanX * far).toBeCloseTo(tilt.x, 5);
      expect(lens.leanY * far).toBeCloseTo(tilt.y, 5);
    }
    if (far > 0.1) expect(lens.tilt).toBeGreaterThan(0);
    expect(shown({ ...piece, tilt: { x: 0.01 * tilt.x, y: 0.01 * tilt.y } }, changes, dark)).toBe(shown(piece, changes, dark));
  });

  holds("its sheen lies whole on a bar or button, faint on what holds words, and never on a field or the knob of a switch or slider", [lean, fc.boolean(), settings, fc.double({ min: 0, max: 1, noNaN: true })], (tilt, dark, changes, press) => {
    const sheen = (more) => of({ ...button, tilt, ...more }, changes, dark).sheen;
    const whole = sheen({});
    expect(sheen({ kind: "surface" })).toBe(0);
    expect(sheen({ kind: "panel" })).toBeCloseTo(0.35 * whole, 6);
    expect(sheen({ lens: true, press })).toBe(0);
  });

  holds("a finger's light goes before that of the tilt", [lean, fc.boolean(), fc.constantFrom("control", "surface", "panel")], (tilt, dark, kind) => {
    const held = { ...button, kind, held: { x: 30, y: 4 } };
    expect(shown({ ...held, tilt }, {}, dark)).toBe(shown(held, {}, dark));
  });

  holds("a lens that lands is lit in its own middle, and as brightly on every option of its track", [fc.double({ min: -120, max: 120, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean(), settings], (x, press, dark, changes) => {
    const lens = of({ width: 300, height: 40, lens: true, press, landed: 44, track: { x, width: 90, height: 40 } }, changes, dark);
    const middle = of({ width: 300, height: 40, lens: true, press, landed: 44, track: { x: 0, width: 90, height: 40 } }, changes, dark);
    expect(lens.glowX).toBeCloseTo(lens.bodyX, 6);
    expect(lens.glowY).toBeCloseTo(lens.bodyY, 6);
    expect([lens.glow, lens.glowReach]).toEqual([middle.glow, middle.glowReach]);
    // `select` and `selectReach` of GLOW, the PC's.
    expect(lens.glow).toBeCloseTo(0.45 * 3.55, 5);
  });

  it("still says what the Kotlin says where it was copied by hand", () => {
    // Look whether the JavaScript in scripts/glass/app-glass.mjs still does the same, then put the new fingerprint there.
    expect(changedSince()).toEqual([]);
  });

  holds(
    "a floating glass track's selected pill contrasts with both a pure white light page and a pure black dark page, in every glass type",
    [fc.constantFrom("hybrid", "liquid", "frosted"), fc.boolean()],
    (surface, dark) => {
      // Mirrors `usePressedInto()` in src/ui/lens-track.tsx: light uses rgba(0,0,0,0.075); dark Liquid uses
      // rgba(255,255,255,0.16) so it contrasts with #000000, while dark Hybrid/Frosted use rgba(0,0,0,0.34) over their milky face.
      const hybrid = surface !== "liquid";
      const pageLuminance = dark ? (hybrid ? 0.14 : 0) : 1;
      const [pillRgb, pillAlpha] = !dark ? [0, 0.075] : hybrid ? [0, 0.34] : [1, 0.16];
      const blended = pageLuminance * (1 - pillAlpha) + pillRgb * pillAlpha;
      expect(Math.abs(blended - pageLuminance)).toBeGreaterThanOrEqual(0.04);
    },
  );

  it("floating glass tracks use overGlass in every glass type and LensLayers never chains a pre-blur gamma shader", () => {
    const lensTrack = readFileSync(new URL("./src/ui/lens-track.tsx", import.meta.url), "utf8");
    const group = readFileSync(new URL("./src/ui/group.tsx", import.meta.url), "utf8");
    const lensLayers = readFileSync(new URL("./modules/liquid-glass/android/src/main/java/expo/modules/grabberxglass/LensLayers.kt", import.meta.url), "utf8");
    expect(lensTrack).toMatch(/overGlass\r?\n/);
    expect(lensTrack).toContain("rgba(255,255,255,0.16)");
    expect(group).toContain("overGlass={floating}");
    expect(lensLayers).not.toContain("HybridGlassShader.gamma");
  });

  it("draws, with a shader Skia understands, the same whichever cores share the work", async () => {
    const { sideBySide, Sheet } = await import("./scripts/glass/paint.mjs");
    const draw = (from, to) => {
      const sheet = new Sheet(80, 90, { ...context({}, false), density: 1, from, to });
      sheet.gradient(0, 0, 80, 90, "#ff5e62", "#185a9d");
      sheet.glass([{ x: 40, y: 45, width: 60, height: 40 }]);
      return sheet;
    };
    const whole = draw(0, 90).toPng();
    const plain = (() => {
      const sheet = new Sheet(80, 90, { ...context({}, false), density: 1 });
      sheet.gradient(0, 0, 80, 90, "#ff5e62", "#185a9d");
      return sheet.toPng();
    })();
    expect(whole.equals(plain)).toBe(false);
    expect(sideBySide([[draw(0, 45).toPng(), draw(45, 90).toPng()]]).equals(sideBySide([[whole]]))).toBe(true);
  });
});
