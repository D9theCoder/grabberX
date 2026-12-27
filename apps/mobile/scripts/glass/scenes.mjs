/** What the glass command draws. Each scene paints a sheet of `width` (360 unless said) by `height` dp, once light and once dark. */

import { app } from "../../e2e/load-app.mjs";

const { swellAt, swellOf, swellShape } = await app("core/menu-motion");

const TILES = ["#ff5e62", "#ffc371", "#43cea2", "#185a9d", "#8e2de2", "#4a00e0", "#fc4a1a", "#f7b733", "#00b09b", "#96c93d", "#ee0979", "#2193b0"];
const BLUE = "#0a84ff";
const PINK = "#ff375f";

/** A grid of made-up photos: gradients for the tint and the frost, bars and edges for the bend, white for the rim. */
function photos(sheet) {
  if (sheet.behind) return sheet.image(sheet.behind);
  sheet.rect(0, 0, sheet.width, sheet.height, sheet.dark ? "#1c1c1e" : "#ffffff");
  const size = sheet.width / 3;
  let i = 0;
  for (let y = 0; y < sheet.height; y += size) {
    for (let x = 0; x < sheet.width; x += size, i++) {
      sheet.gradient(x + 1, y + 1, size - 2, size - 2, TILES[i % 12], TILES[(i * 5 + 3) % 12]);
      if (i % 2) sheet.circle(x + size / 2, y + size / 2, size * 0.22, "rgba(255,255,255,0.75)");
      else for (let bar = 0; bar < 5; bar++) sheet.rect(x + size * (0.15 + bar * 0.15), y + size * 0.12, size * 0.05, size * 0.76, "rgba(255,255,255,0.75)");
    }
  }
  return undefined;
}

/** What a sample is, on a strip of its own so that the photos behind don't hide it. */
function caption(sheet, y, words) {
  sheet.rect(8, y - 12, words.length * 5.7 + 12, 16, sheet.dark ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.8)", 5);
  sheet.text(14, y, words, { size: 10.5, start: true });
}

/** What lies beneath the chosen option of a track whose capsule is glass itself (`usePressedInto` in lens-track.tsx). */
const shade = (sheet, part = 1) =>
  sheet.settings.surface === "liquid" && sheet.dark
    ? `rgba(255,255,255,${0.16 * part})`
    : `rgba(0,0,0,${(sheet.dark ? 0.34 : 0.075) * part})`;

/**
 * Tabs with `words` on a track in the middle of the sheet, and its lens over a place `at` dp from there, open by `press`, as GlassTrackView.kt draws
 * them. On a glass capsule (`!ground`) the lens is there only while it is open; at rest the chosen one has a translucent shade beneath it. With `ground`,
 * the colour of the page it lies on, the track is painted in every type of glass. `landed` lights the lens as it comes to rest there.
 */
function tabs(sheet, y, { words, width, height, at, press = 0, icons = false, floating = false, ground, landed = false, x = sheet.width / 2 }) {
  const overGlass = !ground;
  const inset = height > 50 ? 4 : 2;
  const slot = (width - 2 * inset) / words.length;
  const high = height - 2 * inset;
  if (!ground) sheet.glass([{ x, y, width, height, floating }]);
  else sheet.rect(x - width / 2, y - height / 2, width, height, sheet.dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.06)", height / 2);
  if (overGlass) {
    const [wide, tall] = [slot * (1 + 0.12 * press), high * (1 + 0.35 * press)];
    if (press < 1) sheet.rect(x + at - wide / 2, y - tall / 2, wide, tall, shade(sheet, 1 - press), tall / 2);
  }
  words.forEach((word, i) => {
    const middle = x - width / 2 + inset + slot * (i + 0.5);
    if (icons) sheet.circle(middle, y - 9, 8, sheet.dark ? "#f5f5f7" : "#1d1d1f");
    sheet.text(middle, icons ? y + 19 : y + 4, word, { size: icons ? 11 : 13 });
  });
  if (overGlass && press === 0) return;
  sheet.glass([
    { x, y, width: width - 2 * inset, height: high, lens: true, press, overGlass, track: { x: at, width: slot, height: high }, ground, tint: { color: !sheet.dark ? "#ffffff" : ground ? "#404040" : "#3a3a3c", strength: 1 }, ...(landed ? { landed: height } : {}) },
  ]);
}

const TABS = ["Library", "Favorites", "Download", "History"];

const round = (x, y, more) => ({ x, y, width: 44, height: 44, ...more });

export const SCENES = {
  rest: {
    about: "every kind of glass with nothing touching it",
    height: 640,
    draw(sheet) {
      photos(sheet);
      caption(sheet, 20, "Toolbar buttons and the count beside them");
      sheet.glass([round(38, 52), { x: 180, y: 52, width: 110, height: 44 }, { x: 304, y: 52, width: 88, height: 44 }]);
      caption(sheet, 100, "Over a photo or video (always dark)");
      sheet.glass([{ x: 40, y: 134, width: 48, height: 48, kind: "media" }, { x: 210, y: 134, width: 240, height: 56, kind: "media" }]);
      caption(sheet, 186, "Search field, frosted");
      sheet.glass([{ x: 180, y: 222, width: 328, height: 54, kind: "surface" }]);
      caption(sheet, 270, "Menu");
      sheet.glass([{ x: 180, y: 352, width: 328, height: 144, radius: 38, kind: "panel" }]);
      caption(sheet, 446, "Segmented control in a toolbar");
      tabs(sheet, 486, { words: ["Photos", "Videos", "Both"], width: 270, height: 44, at: -88.7 });
      caption(sheet, 540, "Tab bar and search");
      sheet.glass([{ x: 144, y: 584, width: 256, height: 62, floating: true }, { x: 313, y: 584, width: 62, height: 62, floating: true }]);
    },
  },
  page: {
    about: "the toolbar, the tab bar and a menu over a page of one colour, where only the glass's own shading is seen",
    height: 470,
    draw(sheet) {
      sheet.rect(0, 0, sheet.width, sheet.height, sheet.dark ? "#000000" : "#ffffff");
      tabs(sheet, 40, { words: ["Grid", "List"], width: 108, height: 44, at: -26, x: 70 });
      const row = [{ x: 186, width: 76, words: "Select" }, { x: 274, width: 88 }];
      sheet.glass(row.map(({ x, width }) => ({ x, y: 40, width, height: 44 })));
      row.forEach(({ x, words }) => (words ? sheet.text(x, 45, words, { size: 15, bold: true }) : sheet.circle(x, 40, 5, sheet.dark ? "#f5f5f7" : "#1d1d1f")));
      sheet.glass([round(60, 104, { held: { x: 0, y: 0 } }), { x: 156, y: 104, width: 92, height: 44, held: { x: 20, y: 6 } }]);
      sheet.glass([{ x: 180, y: 170, width: 328, height: 54, kind: "surface" }]);
      sheet.glass([{ x: 180, y: 280, width: 268, height: 120, radius: 24, kind: "panel" }]);
      tabs(sheet, 410, { words: TABS, width: 256, height: 62, at: -93, icons: true, floating: true, x: 144 });
      sheet.glass([{ x: 313, y: 410, width: 62, height: 62, floating: true }]);
    },
  },
  press: {
    about: "a finger on a button, on the tab bar, and on a switch and slider",
    height: 610,
    draw(sheet) {
      photos(sheet);
      caption(sheet, 20, "Held: in the middle, top left, bottom right");
      sheet.glass([round(50, 60, { held: { x: 0, y: 0 } }), round(150, 60, { held: { x: -14, y: -14 } }), { x: 280, y: 60, width: 110, height: 44, held: { x: 40, y: 12 } }]);
      caption(sheet, 122, "Held, over a photo");
      sheet.glass([{ x: 50, y: 160, width: 48, height: 48, kind: "media", held: { x: 0, y: 0 } }, { x: 210, y: 160, width: 200, height: 56, kind: "media", held: { x: -60, y: 0 } }]);
      for (const [i, press] of [0.5, 1].entries()) {
        const y = 256 + i * 110;
        caption(sheet, y - 44, `Tab bar, its lens ${press === 1 ? "fully open between two tabs" : "half open on a tab"}`);
        tabs(sheet, y, { words: TABS, width: 328, height: 62, at: press === 1 ? -80 : -120, press, icons: true, floating: true });
      }
      caption(sheet, 440, "Switch and slider: at rest, half way, open");
      const ground = sheet.dark ? "#262628" : "#f5f5f7";
      sheet.rect(0, 448, sheet.width, 162, ground);
      for (const [i, press] of [0, 0.5, 1].entries()) {
        const x = 62 + i * 118;
        sheet.rect(x - 32, 474, 64, 28, "#3291ff", 14);
        sheet.glass([{ x: x + 12, y: 488, width: 58.6, height: 36.9, lens: true, press, rest: { width: 37.8, height: 23.8 }, tint: { color: "#ffffff", strength: 1 }, ground, ...(press ? { held: { x: 4, y: 0 }, press } : {}) }]);
        sheet.rect(x - 52, 555, 104, 6, sheet.dark ? "#34353b" : "#c6c5c9", 3);
        sheet.rect(x - 52, 555, 52, 6, "#3291ff", 3);
        sheet.glass([{ x, y: 558, width: 73.5, height: 36, lens: true, press, rest: { width: 39.6, height: 20.4 }, tint: { color: "#ffffff", strength: 1 }, ground, ...(press ? { held: { x: 4, y: 0 }, press } : {}) }]);
      }
    },
  },
  melt: {
    about: "buttons that run into each other, and a droplet leaving a search field",
    height: 560,
    draw(sheet) {
      photos(sheet);
      let y = 52;
      for (const gap of [8, 4, 1]) {
        caption(sheet, y - 30, `${gap} dp apart${gap === 8 ? ": too far to melt" : ""}`);
        sheet.glass([round(118 - gap / 2, y), { x: 202 + gap / 2, y, width: 124, height: 44 }], { melt: true });
        y += 84;
      }
      caption(sheet, y - 30, "3 dp apart, the left one held: its light runs over");
      sheet.glass([round(116.5, y, { held: { x: 8, y: 0 } }), { x: 203.5, y, width: 124, height: 44 }], { melt: true });
      y += 84;
      for (const [i, out] of [0.35, 0.75, 1].entries()) {
        if (i === 0) caption(sheet, y - 30, "Search field: the clear button on its way out");
        sheet.glass([{ x: 180, y: y + i * 66, width: 328, height: 54, kind: "surface", drop: { out, size: 54, room: 67.5 } }]);
      }
    },
  },
  travel: {
    about: "the lens of a tab bar and of a segmented control, a moment at a time on its way from one option to the next, and lit as it lands on each",
    height: 890,
    draw(sheet) {
      photos(sheet);
      const steps = [[0, 0], [0.12, 0.45], [0.4, 0.95], [0.7, 1.08], [0.93, 0.7], [1, 0.25], [1, 0]];
      const ground = sheet.dark ? "#000000" : "#f5f5f7";
      sheet.rect(0, 540, sheet.width, 350, ground);
      steps.forEach(([gone, press], i) => tabs(sheet, 40 + i * 76, { words: TABS, width: 328, height: 62, at: -120 + 80 * gone, press, icons: true, floating: true }));
      steps.slice(0, 5).forEach(([gone, press], i) =>
        tabs(sheet, 566 + i * 42, { words: ["Photos", "Videos", "Both"], width: 270, height: 32, at: -88.7 + 88.7 * gone, press, ground }),
      );
      [-88.7, 0, 88.7].forEach((at, i) => tabs(sheet, 776 + i * 42, { words: ["Photos", "Videos", "Both"], width: 270, height: 32, at, press: 0.35, ground, landed: true }));
    },
  },
  menu: {
    about: "a menu swelling out of its control and letting go of it, a moment at a time (core/menu-motion.ts): a round button's, and a wide one's",
    height: 1130,
    draw(sheet) {
      photos(sheet);
      const swelling = (control, menu, above) => {
        const swell = swellOf(control, menu, 24, 4, true);
        const middle = { x: menu.x + menu.width / 2, y: menu.y + menu.height / 2 };
        return (at) => {
          const shape = swellShape(swellAt(swell.open, at), swellAt(swell.bridge, at), control, menu, 24);
          sheet.glass([{ x: control.x + control.width / 2, y: control.y + control.height / 2 + shape.sag, width: control.width * shape.squeezeX, height: control.height * shape.squeezeY }]);
          const host = { x: control.x + control.width / 2 - middle.x, y: control.y + control.height / 2 - middle.y, width: control.width, height: control.height };
          sheet.glass([{ ...middle, width: menu.width, height: menu.height, radius: 24, kind: "panel", host, swell: { ...shape, x: shape.x - middle.x, y: shape.y - middle.y } }]);
          caption(sheet, above, `${Math.round(at * 1000)} ms`);
        };
      };
      [0.07, 0.15, 0.3, 0.9].forEach((at, i) => {
        const y = i * 280 + 24;
        swelling({ x: 126, y, width: 44, height: 44 }, { x: 10, y: y + 56, width: 160, height: 180 }, y - 8)(at);
        swelling({ x: 220, y, width: 120, height: 44 }, { x: 190, y: y + 56, width: 160, height: 180 }, y - 8)(at);
      });
    },
  },
  tilt: {
    about: "the light of a phone that is leaned: held still, its left side higher, its right, its top, its foot",
    height: 1010,
    draw(sheet) {
      photos(sheet);
      const page = sheet.dark ? "#000000" : "#f5f5f7";
      [["Held still"], ["Left side higher", -1, 0], ["Right side higher", 1, 0], ["Top higher", 0, -1], ["Foot higher", 0, 1]].forEach(([words, x, y], i) => {
        const top = 10 + i * 200;
        const tilt = x === undefined ? undefined : { x: 0.25 * x, y: 0.25 * y };
        caption(sheet, top + 10, words);
        sheet.glass([round(38, top + 44, { tilt }), { x: 128, y: top + 44, width: 110, height: 44, tilt }]);
        sheet.glass([{ x: 274, y: top + 44, width: 148, height: 44, kind: "surface", tilt }]);
        sheet.glass([{ x: 144, y: top + 106, width: 256, height: 62, floating: true, tilt }, { x: 313, y: top + 106, width: 62, height: 62, floating: true, tilt }]);
        sheet.glass([{ x: 70, y: top + 169, width: 110, height: 40, radius: 14, kind: "panel", tilt }]);
        sheet.rect(140, top + 146, sheet.width - 140, 46, page);
        sheet.rect(150, top + 155, 64, 28, "#3291ff", 14);
        sheet.glass([{ x: 194, y: top + 169, width: 58.6, height: 36.9, lens: true, rest: { width: 37.8, height: 23.8 }, tint: { color: "#ffffff", strength: 1 }, ground: page, tilt }]);
        sheet.rect(244, top + 166, 100, 6, sheet.dark ? "#34353b" : "#c6c5c9", 3);
        sheet.glass([{ x: 294, y: top + 169, width: 73.5, height: 36, lens: true, rest: { width: 39.6, height: 20.4 }, tint: { color: "#ffffff", strength: 1 }, ground: page, tilt }]);
      });
    },
  },
  bends: {
    about: "the three bend shapes on a button, a capsule and a card",
    height: 660,
    draw(sheet) {
      photos(sheet);
      ["rim", "bezel", "radial"].forEach((bendStyle, i) => {
        const y = 20 + i * 220;
        caption(sheet, y, `Bend shape: ${bendStyle}`);
        // Clear, so that the bend is what is seen.
        const settings = sheet.changed({ bendStyle, transparency: 90 });
        sheet.glass([round(38, y + 34), { x: 214, y: y + 34, width: 268, height: 52 }, { x: 180, y: y + 130, width: 328, height: 116, radius: 28 }], { settings });
      });
    },
  },
  settings: {
    about: "Settings, Glass: each of them far from standard",
    height: 800,
    draw(sheet) {
      photos(sheet);
      const samples = [
        { transparency: 0 },
        { transparency: 90 },
        sheet.settings.surface !== "liquid" ? { transparency: 35, frost: 200 } : { transparency: 35, blur: 12 },
        { bend: 0 },
        { bend: 200 },
        { fringe: 100 },
        { magnify: 100 },
        { saturation: 200 },
        { shine: 200 },
        { shadow: 200 },
        { tint: PINK },
        { tint: BLUE, transparency: 80 },
      ];
      samples.forEach((changes, i) => {
        const x = 92 + (i % 2) * 178;
        const y = 24 + Math.floor(i / 2) * 132;
        const words = Object.entries(changes).map(([name, value]) => `${name} ${value}`).join(", ");
        sheet.rect(x - 82, y - 12, words.length * 5.7 + 12, 16, sheet.dark ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.8)", 5);
        sheet.text(x - 76, y, words, { size: 10.5, start: true });
        sheet.glass([{ x, y: y + 52, width: 156, height: 72, radius: 26 }], { settings: sheet.changed(changes) });
      });
    },
  },
  preview: {
    about: "the preview in the app's own Settings, Glass, to lay beside a picture from the emulator",
    // As wide as a Pixel 7 has it.
    width: 379.4,
    height: 128,
    draw(sheet) {
      const stripes = ["#0a84ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff375f", "#bf5af2", "#5e5ce6"];
      stripes.forEach((fill, i) => sheet.rect((i * sheet.width) / 7, 0, sheet.width / 7 + 1, sheet.height, fill));
      sheet.text(sheet.width / 2, 64 + 20, "grabberX", { size: 56, bold: true, fill: "#ffffff" });
      // Two pieces 8 dp apart in the middle, the second as wide as its word.
      const [first, second] = [140, 113.4];
      const start = (sheet.width - first - 8 - second) / 2;
      sheet.glass([{ x: start + first / 2, y: 64, width: first, height: 52 }, { x: start + first + 8 + second / 2, y: 64, width: second, height: 52 }], { melt: true });
    },
  },
};
