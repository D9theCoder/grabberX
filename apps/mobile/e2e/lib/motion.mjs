// The glass while it moves, filmed on the emulator and laid out frame by frame, because no still picture shows a jump, a flash or a
// piece that is gone for a moment. Compare the sheets of the app before a change with those after it. An emulator without a
// graphics card draws few frames in a second, so a film has gaps where a phone has none: look at what is wrong in a frame, not at how many.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { matching, PACKAGE, sleep } from "./device.mjs";
import { card, FIRST_ALBUM, TILE } from "./session.mjs";

const run = promisify(execFile);
const sharp = createRequire(new URL("../../../desktop/package.json", import.meta.url))("sharp");
const bundled = fileURLToPath(new URL("../../../../build/ffmpeg/ffmpeg.exe", import.meta.url));
const FFMPEG = existsSync(bundled) ? bundled : "ffmpeg";

const SHEET_WIDTH = 1560;
const MOST = 72;
const GAP = 6;
const LABEL = 16;

/** The frames of `film` that differ from the one before, only `part` of the screen ({x, y, w, h} from 0 to 1), as one picture with the time of each. */
export async function layOut(film, part, file) {
  const folder = await mkdtemp(join(tmpdir(), "gx-film-"));
  try {
    const crop = `crop=iw*${part.w}:ih*${part.h}:iw*${part.x}:ih*${part.y}`;
    const { stderr } = await run(FFMPEG, ["-hide_banner", "-i", film, "-vf", `${crop},mpdecimate=hi=640:lo=192:frac=0.004:max=0,showinfo`, "-fps_mode", "passthrough", join(folder, "%05d.png")], { maxBuffer: 64 * 1024 * 1024 });
    const times = [...stderr.matchAll(/pts_time:([\d.]+)/g)].map(([, time]) => Number(time));
    const names = (await readdir(folder)).sort();
    if (names.length === 0) throw new Error(`Nothing moved in ${film}.`);
    const step = Math.max(1, names.length / MOST);
    const picked = Array.from({ length: Math.min(MOST, names.length) }, (_, i) => Math.floor(i * step));
    const { width, height } = await sharp(join(folder, names[0])).metadata();
    const columns = Math.min(picked.length, width / height > 3 ? 4 : width / height > 1.2 ? 6 : 10);
    const cell = Math.floor((SHEET_WIDTH - GAP) / columns) - GAP;
    const tall = Math.round((cell * height) / width);
    const rows = Math.ceil(picked.length / columns);
    const layers = await Promise.all(
      picked.map(async (at, i) => {
        const left = GAP + (i % columns) * (cell + GAP);
        const top = GAP + Math.floor(i / columns) * (tall + LABEL + GAP);
        const label = `<svg xmlns="http://www.w3.org/2000/svg" width="${cell}" height="${LABEL}"><text x="0" y="12" font-family="sans-serif" font-size="12" fill="#ffffff">${Math.round((times[at] ?? 0) * 1000)} ms</text></svg>`;
        return [
          { input: Buffer.from(label), left, top },
          { input: await sharp(join(folder, names[at])).resize(cell, tall, { fit: "fill" }).toBuffer(), left, top: top + LABEL },
        ];
      }),
    );
    await sharp({ create: { width: SHEET_WIDTH, height: rows * (tall + LABEL + GAP) + GAP, channels: 3, background: "#3a3a3f" } })
      .composite(layers.flat())
      .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
      .toFile(file);
    return names.length;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The part of the screen around some nodes, `more` px wider and taller on each side. */
const around = (device, nodes, more) => {
  const left = Math.max(0, Math.min(...nodes.map((node) => node.left)) - more);
  const top = Math.max(0, Math.min(...nodes.map((node) => node.top)) - more);
  const right = Math.min(device.width, Math.max(...nodes.map((node) => node.right)) + more);
  const bottom = Math.min(device.height, Math.max(...nodes.map((node) => node.bottom)) + more);
  return { x: left / device.width, y: top / device.height, w: (right - left) / device.width, h: (bottom - top) / device.height };
};
const band = (y, h) => ({ x: 0, y, w: 1, h });
const TABS = band(0.86, 0.14);
const ALL = band(0, 1);

/**
 * Every motion of the glass, one after the other. `go` runs one group from a fresh app, as in tour.mjs, and gives it `film(name,
 * part, action)`.
 */
export async function motion({ device, pc, go, home, look }) {
  const find = async (label) => {
    const node = matching(await device.nodes(), label).sort((a, b) => b.y - a.y)[0];
    if (!node) throw new Error(`${label} isn't on the screen.`);
    return node;
  };
  const all = async (...labels) => {
    const nodes = await device.nodes();
    return labels.map((label) => {
      const node = matching(nodes, label).sort((a, b) => b.y - a.y)[0];
      if (!node) throw new Error(`${label} isn't on the screen.`);
      return node;
    });
  };
  const settings = async () => {
    await device.tapOn("Settings");
    await device.tapOn("General");
    await sleep(1000);
  };
  const album = async () => {
    await device.tapOn(card(FIRST_ALBUM));
    await device.waitFor(TILE);
    await sleep(1500);
  };
  const press = async (label) => {
    const node = await device.scrollTo(label);
    await device.tap(node.x, node.y);
    await sleep(900);
  };
  const outside = () => device.taps([{ x: device.width / 2, y: device.height * 0.93 }]);

  await go(["motion-tabs"], async ({ film }) => {
    const [library, favorites, download, history] = await all("Library", "Favorites", "Download", "History");
    await film("motion-tabs", TABS, async () => {
      await device.taps([favorites]);
      await sleep(2000);
      // Quickly one after another, and turned round halfway.
      await device.taps([download, history, library], 0.12);
      await sleep(2000);
      await device.down(library.x, library.y);
      await sleep(500);
      await device.slide(history.x, history.y, { steps: 40 });
      await device.up();
      await sleep(2000);
    });
  });

  await go(["motion-shrink"], async ({ film }) => {
    await album();
    await film("motion-shrink", TABS, async () => {
      for (const way of [1, 1, -1, -1]) {
        await device.drag(0.35 * way, 350);
        await sleep(900);
      }
    });
  });

  await go(["motion-press"], async ({ film }) => {
    await album();
    await device.drag(0.12);
    await sleep(1200);
    const back = await find(/^Back to /);
    const options = await find(/^(Account|.*) options$/);
    await film("motion-press", band(0.03, 0.14), async () => {
      for (const button of [back, options]) {
        await device.down(button.x, button.y);
        await sleep(700);
        const inward = button.x < device.width / 2 ? 1 : -1;
        await device.slide(button.x + inward * device.width * 0.12, button.y + device.height * 0.02, { steps: 24 });
        await sleep(400);
        await device.up();
        await sleep(1400);
      }
    });
  });

  await go(["motion-menu"], async ({ film }) => {
    const button = await find("Library options");
    await film("motion-menu", { x: 0.2, y: 0.03, w: 0.8, h: 0.45 }, async () => {
      await device.taps([button]);
      await sleep(2200);
      await outside();
      await sleep(2000);
      // Closed while it still opens, and opened while it still closes.
      await device.taps([button]);
      await sleep(250);
      await outside();
      await sleep(250);
      await device.taps([button]);
      await sleep(2000);
      await outside();
      await sleep(1500);
    });
  });

  await go(["motion-picks", "motion-slider", "motion-switch", "motion-melt", "motion-type"], async ({ film, wants }) => {
    await settings();
    const preview = await device.scrollTo("Preview");
    await device.drag((preview.y - device.height * 0.2) / device.height);
    await sleep(800);
    if (wants("motion-picks")) {
      const [standard, clear, frosted] = await all("Standard", "Clear", "Frosted");
      await film("motion-picks", around(device, [standard, clear, frosted], 60), async () => {
        await device.taps([clear]);
        await sleep(1800);
        await device.taps([frosted, standard, clear], 0.12);
        await sleep(1800);
        await device.down(clear.x, clear.y);
        await sleep(500);
        await device.slide(standard.x, standard.y, { steps: 30 });
        await device.up();
        await sleep(1800);
      });
    }
    if (wants("motion-type")) {
      // The kind of glass, and every piece of it at once. An app from before there were two has only styles to change.
      const kinds = matching(await device.nodes(), /^(Hybrid|Liquid|Standard|Clear|Frosted)$/);
      // The films after this one need the type that was asked for, so that one comes last.
      const types = look === "liquid" ? ["Hybrid", "Liquid"] : ["Liquid", "Hybrid"];
      const order = [...types, "Frosted", "Clear", "Standard"].flatMap((label) => kinds.filter((node) => (node.desc || node.text) === label).slice(0, 1));
      await film("motion-type", ALL, async () => {
        for (const kind of order) {
          await device.taps([kind]);
          await sleep(1500);
        }
      });
    }
    if (wants("motion-melt")) {
      const button = await find("Preview");
      await film("motion-melt", around(device, [button], device.height * 0.05), async () => {
        await device.down(button.x, button.y);
        await sleep(500);
        await device.slide(button.x - device.width * 0.2, button.y, { steps: 30 });
        await sleep(600);
        await device.up();
        await sleep(1500);
      });
    }
    if (wants("motion-slider")) {
      await press("Fine-tune");
      await device.scrollTo("Transparency");
      // The slider under the word is named with its value.
      const slider = await find(/^Transparency, /);
      const at = (share) => slider.left + slider.width * share;
      await film("motion-slider", around(device, [slider], 60), async () => {
        await device.down(at(0.5), slider.y);
        await sleep(500);
        await device.slide(at(0.85), slider.y, { steps: 30 });
        await device.slide(at(0.2), slider.y, { steps: 12 });
        await device.up();
        await sleep(1500);
      });
      await press("Fine-tune");
    }
    if (wants("motion-switch")) {
      await press("Touch and motion");
      const light = await device.scrollTo("Light follows touch");
      const spot = { x: device.width - 150, y: light.y };
      await film("motion-switch", around(device, [{ ...light, left: device.width * 0.5, right: device.width }], 40), async () => {
        for (const wait of [1600, 250, 1600]) {
          await device.taps([spot]);
          await sleep(wait);
        }
        await device.down(spot.x, spot.y);
        await sleep(500);
        await device.slide(spot.x - 70, spot.y);
        await device.up();
        await sleep(1500);
        await device.taps([spot]);
        await sleep(1200);
      });
    }
    await press("Reset the glass").catch(() => {});
  });

  await go(["motion-picker"], async ({ film }) => {
    await device.tapOn("Download");
    await device.waitFor("Download options");
    await sleep(1200);
    const picker = await find(/^Site, /);
    await film("motion-picker", { x: 0.2, y: Math.max(0, picker.y / device.height - 0.3), w: 0.8, h: 0.6 }, async () => {
      await device.taps([{ x: device.width - 120, y: picker.y }]);
      await sleep(2200);
      await device.back();
      await sleep(2000);
    });
  });

  await go(["motion-search"], async ({ film }) => {
    await device.shell(`am start -W -a android.intent.action.VIEW -d "grabberx:///search" ${PACKAGE}`);
    await sleep(3500);
    const field = await find("Search accounts");
    await film("motion-search", { ...around(device, [field], 70), x: 0, w: 1 }, async () => {
      await device.type("au");
      await sleep(2500);
      const clear = matching(await device.nodes(), "Clear search")[0];
      if (clear) await device.taps([clear]);
      await sleep(2000);
    });
  });

  await go(["motion-dialog"], async ({ film }) => {
    await device.tapOn("Settings");
    await device.tapOn("Storage");
    await sleep(1000);
    const button = await device.scrollTo("Unpair this phone");
    await film("motion-dialog", band(0.25, 0.5), async () => {
      await device.taps([button]);
      await sleep(1800);
      await device.back();
      await sleep(1500);
    });
  });

  await go(["motion-pages"], async ({ film }) => {
    const [gear] = await all("Settings");
    await film("motion-pages", ALL, async () => {
      await device.taps([gear]);
      await device.waitFor("Downloads");
      await sleep(1500);
      const [downloads, general] = await all("Downloads", "General");
      await device.taps([downloads]);
      await sleep(1500);
      await device.taps([general]);
      await sleep(1500);
      await device.back();
      await sleep(1500);
    });
  });

  await go(["motion-viewer"], async ({ film }) => {
    await album();
    const tile = matching(await device.nodes(), /^Photo /).filter((node) => node.top > device.height * 0.2 && node.bottom < device.height * 0.8).at(-1);
    if (!tile) throw new Error("No photo is clear of the bars.");
    await film("motion-viewer", ALL, async () => {
      await device.taps([tile]);
      await sleep(3000);
      await device.swipe(device.width * 0.85, device.height * 0.5, device.width * 0.15, device.height * 0.5, 250);
      await sleep(1800);
      await device.back();
      await sleep(2000);
    });
  });

  await go(["motion-return"], async ({ film }) => {
    await album();
    await film("motion-return", ALL, async () => {
      await device.shell("input keyevent 3");
      await sleep(2000);
      await device.launch();
      await sleep(2500);
    });
  });

  await go(["motion-tilt"], async ({ film }) => {
    await album();
    const say = (sensor, ...values) => device.adb("emu", "sensor", "set", sensor, values.join(":"));
    let now = 0;
    // Android joins the gyroscope and the accelerometer, and believes a turn only when both speak of it. In radians, one side higher.
    const lean = async (to) => {
      await say("gyroscope", 0, 0, to - now);
      await sleep(1000);
      await say("gyroscope", 0, 0, 0);
      await say("acceleration", 9.81 * Math.sin(to), 9.81 * Math.cos(to), 0);
      now = to;
    };
    await lean(0);
    await sleep(3000);
    await film("motion-tilt", ALL, async () => {
      try {
        for (const to of [0.45, 0, -0.45]) {
          await lean(to);
          await sleep(2000);
        }
      } finally {
        await lean(0);
      }
    });
  });

  await go(["motion-notice"], async ({ film }) => {
    await film("motion-notice", band(0.7, 0.3), async () => {
      pc.plug(false);
      try {
        await device.relaunch();
        await sleep(9000);
      } finally {
        pc.plug(true);
      }
    });
  });

  // "Remove animations": everything is where it belongs in the first frame.
  await go(
    ["motion-none"],
    async ({ film }) => {
      const [library, history] = await all("Library", "History");
      const button = await find("Library options");
      await film("motion-none", ALL, async () => {
        await device.taps([history]);
        await sleep(1500);
        await device.taps([library]);
        await sleep(1500);
        await device.taps([button]);
        await sleep(1500);
        await outside();
        await sleep(1500);
      });
    },
    async () => {
      await device.animations(0);
      await home();
    },
  ).finally(() => device.animations(1));
}
