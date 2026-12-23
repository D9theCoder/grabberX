// Pictures of the app's screens in every look and theme, to be judged by eye. Nothing is checked but that each screen is
// reached and the app doesn't crash. What can be asked for is in ask.mjs.
import { join } from "node:path";
import { LOOKS, SCREENS } from "./ask.mjs";
import { matching, PACKAGE, sleep } from "./device.mjs";
import { ARTIFACTS, card, FIRST_ALBUM, pair, startUnpaired, TILE } from "./session.mjs";

const PHOTO = /^Photo \d+_\d+\./;
const VIDEO = /^Video \d+_\d+\./;

/** An address in the app, such as /storage-kept, as part of a file's name. */
const fileName = (name) => name.replace(/^\//, "at-").replace(/[^\w-]+/g, "_");

export async function tour({ device, pc }, ask) {
  const results = [];
  const { width, height } = device;
  const log = (text) => console.log(`  ${text}`);

  const home = async () => {
    await device.relaunch();
    await device.waitFor(card(FIRST_ALBUM), 60_000);
    await sleep(1000);
  };
  const theme = async (name) => {
    await device.nightMode(name === "dark" ? "yes" : "no");
    await sleep(1000);
  };
  const press = async (wanted, options) => {
    const node = await device.scrollTo(wanted, options);
    await device.tap(node.x, node.y);
    await sleep(700);
  };
  const back = async () => {
    await device.back();
    await sleep(700);
  };

  /** Runs one group of screens for one look and theme. A group that fails is tried once more from the start. */
  const group = async (look, mode, pictures, body, again = home) => {
    const wanted = pictures.filter((name) => name.startsWith("/") || ask.wants(look, name));
    if (wanted.length === 0) return;
    const taken = new Set();
    const shot = async (name, settle = 700) => {
      if (!wanted.includes(name)) return;
      await sleep(settle);
      const file = `${look}-${mode}-${fileName(name)}.png`;
      await device.screenshot(join(ARTIFACTS, file));
      taken.add(name);
      log(file);
    };
    const started = Date.now();
    const problems = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await again();
        await body({ shot, wants: (...names) => names.some((name) => wanted.includes(name) && !taken.has(name)) });
        break;
      } catch (error) {
        problems.push(error.message);
        console.log(`  ✗ ${look}, ${mode}: ${error.message}`);
        await device.screenshot(join(ARTIFACTS, `failed-${look}-${mode}-${fileName(pictures[0])}${attempt > 0 ? "-again" : ""}.png`)).catch(() => {});
      }
    }
    const missing = wanted.filter((name) => !taken.has(name));
    results.push({
      test: `${LOOKS[look]}, ${mode}: ${wanted.join(", ")}`,
      result: missing.length > 0 ? "FAIL" : "PASS",
      seconds: Math.round((Date.now() - started) / 1000),
      detail: [missing.length > 0 ? `Missing: ${missing.join(", ")}.` : "", problems.length > 0 ? `${missing.length > 0 ? "" : "On another try, after: "}${problems.at(-1)}` : ""].filter(Boolean).join(" "),
    });
  };

  // The look can only be chosen once the phone is paired, so the pairing screen is always the first look's.
  await startUnpaired(device);
  for (const mode of ask.themes) {
    await theme(mode);
    await group("classic", mode, ["pair"], ({ shot }) => shot("pair"), async () => {
      if (mode !== ask.themes[0]) await device.relaunch();
      await device.waitFor("Pairing link", 60_000);
    });
  }
  await pair(device, pc);
  await pc.allowDownloads(true);

  for (const look of ask.looks) {
    await home();
    await device.tapOn("Settings");
    await device.tapOn("General");
    await press(LOOKS[look]);
    await sleep(1000);

    for (const mode of ask.themes) {
      console.log(`\n▶ ${LOOKS[look]}, ${mode}`);
      await theme(mode);
      const go = (pictures, body, again) => group(look, mode, pictures, body, again);

      await go(SCREENS.library, async ({ shot, wants }) => {
        await shot("library", 1500);
        if (wants("library-menu")) {
          await device.tapOn("Library options");
          await shot("library-menu");
          await back();
        }
        if (!wants("library-list", "library-selected")) return;
        await device.tapOn("List");
        await device.waitFor(/^Sort: /);
        try {
          await shot("library-list", 1200);
          if (!wants("library-selected")) return;
          await device.tapOn(`Select ${FIRST_ALBUM}`);
          await device.waitFor("1 selected");
          await shot("library-selected");
          await back();
        } finally {
          await device.tapOn("Grid").catch(() => {});
        }
      });

      await go(SCREENS.album, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(TILE);
        await shot("album", 2200);
        if (wants("album-scrolled")) {
          await device.drag(0.45);
          await device.drag(0.45);
          await shot("album-scrolled", 1500);
          await device.drag(-0.45);
          await device.drag(-0.45);
        }
        if (wants("album-menu")) {
          await device.tapOn(/^(Account|.*) options$/);
          await shot("album-menu");
          await back();
        }
        if (wants("album-select")) {
          await device.tapOn("Select");
          await device.waitFor("Select items");
          for (const tile of matching(await device.nodes(), PHOTO).filter((node) => node.top > height * 0.2 && node.bottom < height * 0.8).slice(0, 2)) await device.tap(tile.x, tile.y);
          await shot("album-select");
        }
      });

      await go(SCREENS.photo, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(PHOTO);
        await sleep(1500);
        await device.tapOn(PHOTO);
        await device.waitFor("Close");
        await shot("photo", 2000);
        if (!wants("photo-menu")) return;
        await device.tapOn("More options");
        await shot("photo-menu");
      });

      await go(SCREENS.video, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(TILE);
        await sleep(1200);
        await device.tapOn("Videos");
        await device.tapOn(VIDEO);
        await device.waitFor("Close");
        await shot("video", 2500);
        /** The bars leave a video that plays; a tap on it brings them back. */
        const control = async (wanted) => {
          if (!matching(await device.nodes(), wanted)[0]) await device.tap(width / 2, height * 0.35);
          await device.tapOn(wanted);
        };
        if (wants("video-speed")) {
          await control("Playback speed");
          await shot("video-speed");
          await device.tapOn("Playback speed").catch(() => {});
        }
        if (wants("video-fullscreen")) {
          await control("Fullscreen");
          await shot("video-fullscreen", 1500);
          await back();
        }
      });

      await go(SCREENS.favorites, async ({ shot, wants }) => {
        await device.tapOn("Favorites");
        await device.waitFor(TILE);
        await shot("favorites", 2200);
        if (!wants("favorites-scrolled")) return;
        await device.drag(0.5);
        await shot("favorites-scrolled", 1200);
      });

      await go(SCREENS.download, async ({ shot, wants }) => {
        await device.tapOn("Download");
        await device.waitFor("Download options");
        await shot("download", 1500);
        if (!wants("download-options")) return;
        await device.tapOn(/^Options/);
        await sleep(600);
        await device.drag(0.4);
        await shot("download-options");
      });

      await go(SCREENS.history, async ({ shot, wants }) => {
        await device.tapOn("History");
        await device.waitFor(/^aurora, Done$/);
        await shot("history", 1200);
        if (!wants("run")) return;
        await device.tapOn(/^aurora, Done$/);
        await device.waitFor("Log");
        await shot("run", 1200);
      });

      await go(SCREENS.search, async ({ shot }) => {
        await device.shell(`am start -W -a android.intent.action.VIEW -d "grabberx:///search" ${PACKAGE}`);
        await shot("search", 2500);
      });

      await go(SCREENS.settings, async ({ shot, wants }) => {
        await device.tapOn("Settings");
        for (const section of ["General", "Downloads", "Motion", "Phone", "Storage", "Drive"]) {
          const name = `settings-${section.toLowerCase()}`;
          if (section !== "General" && !wants(name) && !(section === "Phone" && wants("question"))) continue;
          await device.tapOn(section);
          await shot(name, 1500);
          if (section === "General" && wants("settings-look")) {
            await device.scrollTo("Material 3");
            await device.drag(0.3);
            await shot("settings-look", 1000);
          }
          if (section === "Phone" && wants("question")) {
            await press(/^Unpair/);
            await shot("question", 900);
            await back();
          }
        }
      });

      await go(SCREENS.press, async ({ shot, wants }) => {
        // Over pictures, where the bend and the light of a press can be seen.
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(TILE);
        await device.drag(0.12);
        await sleep(1500);
        const hold = async (name, node, slideTo) => {
          if (!wants(name)) return;
          if (!(await device.down(node.x, node.y))) throw new Error("Holding a finger down needs an emulator that allows root (a google_apis image, not google_play).");
          await sleep(400);
          if (slideTo) await device.slide(slideTo.x, slideTo.y);
          await shot(name, 500);
          await device.up();
          await sleep(900);
        };
        const nodes = await device.nodes();
        const at = (label) => matching(nodes, label).sort((a, b) => b.y - a.y)[0];
        const [from, to] = [at("Library"), at("Favorites")];
        await hold("press-button", at(/^Back to /));
        if (!wants("press-tab")) return;
        // The button's press may have gone back to the library, which has the same tabs.
        await hold("press-tab", from, { x: from.x + (to.x - from.x) * 0.45, y: from.y });
      });

      await go(SCREENS.tune, async ({ shot, wants }) => {
        await device.tapOn("Settings");
        await device.tapOn("General");
        const choose = async (label) => {
          await press(label);
          // Back to where the pieces of glass over the stripes are in view.
          await device.scrollTo("Preview", { up: true });
        };
        await device.scrollTo("Preview");
        try {
          if (wants("tune-frosted")) {
            await choose("Frosted");
            await press("Tint: Pink");
            await device.scrollTo("Preview", { up: true });
            await shot("tune-frosted");
            await press("Reset the glass");
            await device.scrollTo("Preview", { up: true });
          }
          if (!wants("tune-bezel", "tune-radial")) return;
          await choose("Clear");
          await press("Fine-tune");
          for (const bend of ["Bezel", "Radial"]) {
            await choose(bend);
            await shot(`tune-${bend.toLowerCase()}`);
          }
        } finally {
          await press("Reset the glass").catch(() => {});
        }
      });

      for (const route of ask.routes) {
        await go([route], async ({ shot }) => {
          await device.shell(`am start -W -a android.intent.action.VIEW -d 'grabberx://${route}' ${PACKAGE}`);
          await shot(route, 3000);
        });
      }

      await go(
        SCREENS.away,
        async ({ shot, wants }) => {
          await shot("away-library", 1500);
          if (!wants("away-offline")) return;
          await device.tapOn("Offline");
          await shot("away-offline", 1500);
        },
        async () => {
          pc.plug(false);
          await device.relaunch();
          await device.waitFor("Offline", 60_000);
          await sleep(1500);
        },
      ).finally(() => pc.plug(true));
    }
  }
  await device.nightMode("auto");
  return results;
}
