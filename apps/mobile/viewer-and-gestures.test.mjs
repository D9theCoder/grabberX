import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/**
 * Pure model of the Library / Album pinch-to-zoom visibility lifecycle (`use-card-zoom.ts` & `use-grid.ts`).
 * Guards against the 3-finger screenshot blank-grid regression (docs/postmortems/2026-12-27-mobile-pinch-blank-and-haptic-strength.md).
 */
function simulatePinchLifecycle(events) {
  let pinchOn = false;
  let morphId = 0;
  let activeMorph = null;
  let uncovering = false;
  let listShown = 1;
  const pendingRafs = [];

  const uncover = () => {
    uncovering = true;
    listShown = 1;
    activeMorph = null;
  };

  const beginLive = () => {
    if (!pinchOn) {
      uncover();
      return;
    }
    const id = ++morphId;
    activeMorph = id;
    uncovering = false;
    pendingRafs.push(() => {
      if (activeMorph === id && !uncovering) listShown = 0;
    });
  };

  for (const event of events) {
    if (event.kind === "touches") {
      if (event.count === 2 && !pinchOn) {
        pinchOn = true;
        beginLive();
      } else if (pinchOn && event.count !== 2) {
        pinchOn = false;
        uncover();
      }
    } else if (event.kind === "cancel") {
      if (pinchOn) {
        pinchOn = false;
        uncover();
      }
    } else if (event.kind === "raf") {
      const next = pendingRafs.shift();
      if (next) next();
    }
  }

  // Once all touches end / cancel and every queued animation frame flushes, the list must be visible.
  if (pinchOn) {
    pinchOn = false;
    uncover();
  }
  while (pendingRafs.length > 0) pendingRafs.shift()();
  return { listShown, activeMorph };
}

describe("pinch lifecycle and 3-finger gesture safety", () => {
  const step = fc.oneof(
    fc.record({ kind: fc.constant("touches"), count: fc.integer({ min: 0, max: 5 }) }),
    fc.record({ kind: fc.constant("cancel") }),
    fc.record({ kind: fc.constant("raf") }),
  );

  holds(
    "after any sequence of touches, 3-finger cancels, and late animation frames, the grid always comes back visible",
    [fc.array(step, { minLength: 1, maxLength: 40 })],
    (events) => {
      const end = simulatePinchLifecycle(events);
      expect(end.listShown).toBe(1);
      expect(end.activeMorph).toBeNull();
    },
  );

  it("use-card-zoom and use-grid claim strictly 2 touches, release on >2 or cancel, and guard late rAF hides", () => {
    for (const file of ["./src/gallery/use-card-zoom.ts", "./src/gallery/use-grid.ts"]) {
      const source = read(file);
      expect(source, file).toContain("event.numberOfTouches === 2");
      expect(source, file).toContain("event.numberOfTouches > 2");
      expect(source, file).toContain("onTouchesCancel:");
      expect(source, file).toContain("if (!pinchOn.value)");
    }
    const cardZoom = read("./src/gallery/use-card-zoom.ts");
    expect(cardZoom).toContain("!uncovering.current");
  });
});

describe("viewer overlay stacking and Android RNGH touch catching", () => {
  it("PortalHost disables view collapsing so sibling portals can never flatten across layers", () => {
    const portal = read("./src/ui/portal.tsx");
    expect(portal).toMatch(/<View\s+key=\{key\}\s+collapsable=\{false\}/);
  });

  it("viewer overlays never use zIndex and always paint catchTouch over the full-bleed GestureDetector", () => {
    const viewer = read("./src/gallery/viewer.tsx");
    expect(viewer).not.toMatch(/\bzIndex\s*:/);
    expect(viewer).toMatch(/catchTouch:\s*\{\s*backgroundColor:/);
    expect(viewer).toMatch(/styles\.headerOverlay,\s+styles\.catchTouch,/);
    expect(viewer).toContain("[styles.videoControls, styles.catchTouch");
    expect(viewer).toContain("[styles.filmstrip, styles.catchTouch");
    expect(viewer).toContain("[styles.toolbar, styles.catchTouch");
  });
});

describe("a file's details", () => {
  const viewer = read("./src/gallery/viewer.tsx");

  it("leave by the screen's own edge, under the toolbar, and not in front of it", () => {
    expect(viewer).toMatch(/details: \{ position: "absolute", left: 0, right: 0, bottom: 0 \}/);
    expect(viewer.indexOf("<Sheet inline onStage")).toBeLessThan(viewer.indexOf("styles.bottomOverlay,"));
    expect(viewer).toContain("foot={toolbarHeight}");
  });

  it("neither draw the viewer again as they measure themselves nor build the player's controls anew as they go", () => {
    expect(viewer).not.toContain("setSheetHeight");
    expect(viewer).toContain("onHeight={liftOver}");
    expect(viewer).not.toMatch(/\(videoSource \|\| pc\) && !details/);
  });
});

describe("mobile smooth motion and native haptics safety guards", () => {
  it("viewer keys its active VideoPlayer clip by smoothKey so effects never touch a released SharedObject", () => {
    const viewer = read("./src/gallery/viewer.tsx");
    expect(viewer).toContain("clip.id === data.id && clip.key === smoothKey");
    expect(viewer).toContain("onPlayer={(made) => setClip(made && { id: entry.id, key: smoothKey, player: made })}");
    expect(viewer).not.toContain("useLiveSmoothCapture");
  });

  it("on-phone smooth programs keep bounded burst waits and avoid GLES 3.0 PBO readback", () => {
    const svp = read("./modules/smooth-motion/android/src/main/java/expo/modules/grabberxsmooth/SmoothShaderProgram.kt");
    const vulkan = read("./modules/smooth-motion/android/src/main/java/expo/modules/grabberxsmooth/VulkanShaderProgram.kt");
    expect(svp).not.toContain("GL_PIXEL_PACK_BUFFER");
    expect(svp).not.toContain("glMapBufferRange");
    expect(svp).toContain("BURST_WAIT_NS");
    expect(svp).toContain("WARM_OPEN_WAIT_MS");
    expect(vulkan).toContain("BURST_WAIT_NS");
    expect(vulkan).toContain("WARM_OPEN_WAIT_MS");
    expect(vulkan).not.toContain("EngineCache");
  });

  it("mobile haptics routes through native Android VibrationEffect primitives before expo-haptics fallback", () => {
    const haptics = read("./src/state/haptics.ts");
    const nativeModule = read("./modules/system/android/src/main/java/expo/modules/grabberxsystem/GrabberxSystemModule.kt");
    expect(haptics).toContain("nativeHaptic(feel)");
    expect(nativeModule).toContain("PRIMITIVE_LOW_TICK");
    expect(nativeModule).toContain("PRIMITIVE_CLICK");
  });
});

describe("a grid that leaves the screen in the middle of a pinch", () => {
  const cleanup = (source) => /useEffect\(\s*\(\) => \(\) => \{([\s\S]*?)\n    \},\s*\[\],\s*\);/.exec(source)?.[1] ?? "";

  it("gives up every frame and every picture it still waited for", () => {
    const grid = read("./src/gallery/use-grid.ts");
    const cards = read("./src/gallery/use-card-zoom.ts");
    for (const [source, waits, frames] of [
      [grid, ["redraw"], ["again", "fadingIn"]],
      [cards, ["waiting"], ["frameAsked"]],
    ]) {
      for (const name of waits) expect(cleanup(source)).toContain(`${name}.current?.()`);
      for (const name of frames) expect(cleanup(source)).toContain(`cancelAnimationFrame(${name}.current)`);
      // A frame nobody noted down can't be given up.
      const asked = [...source.matchAll(/^(.*)requestAnimationFrame\(/gm)].map(([, before]) => before.trim());
      expect(asked.filter((before) => !/(\w+)\.current = $/.test(`${before} `) && !before.startsWith("const nextFrame"))).toEqual([]);
    }
  });
});
