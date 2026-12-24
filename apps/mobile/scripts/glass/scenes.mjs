/** What the glass command draws. Each scene paints a sheet of `width` (360 unless said) by `height` dp, once light and once dark. */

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
      caption(sheet, 270, "Menu or sheet: only frost and colour");
      sheet.glass([{ x: 180, y: 352, width: 328, height: 144, radius: 38, kind: "panel" }]);
      caption(sheet, 446, "Main button on a page, and a quiet one: one colour behind them");
      const soft = sheet.dark ? "#1c1c1e" : "#ffffff";
      sheet.rect(0, 454, sheet.width, 64, soft);
      sheet.glass([
        { x: 94, y: 486, width: 150, height: 50, radius: 25, ground: soft, tint: { color: sheet.dark ? "#0a84ff" : "#0071e3", strength: 1 } },
        { x: 266, y: 486, width: 150, height: 50, radius: 25, ground: soft },
      ]);
      caption(sheet, 540, "Tab bar and search");
      sheet.glass([{ x: 144, y: 584, width: 256, height: 62 }, { x: 313, y: 584, width: 62, height: 62 }]);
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
        sheet.glass([{ x: 180, y, width: 328, height: 62 }]);
        ["Library", "Favorites", "Download", "History"].forEach((name, tab) => {
          sheet.circle(57 + tab * 82, y - 9, 8, sheet.dark ? "#f5f5f7" : "#1d1d1f");
          sheet.text(57 + tab * 82, y + 19, name, { size: 11 });
        });
        const at = press === 1 ? -82 : -123;
        sheet.glass([{ x: 180, y, width: 320, height: 54, lens: true, press, track: { x: at, width: 80, height: 54 }, tint: { color: sheet.dark ? "#636366" : "#ffffff", strength: 1 } }]);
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
        { transparency: 35, blur: 12 },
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
