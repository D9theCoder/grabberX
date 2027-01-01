// Pictures of the app's screens in every look and theme, to be judged by eye. Nothing is checked but that each screen is
// reached and the app doesn't crash. What can be asked for is in ask.mjs.
import { join } from "node:path";
import { isGlass, LOOKS, SCREENS } from "./ask.mjs";
import { matching, PACKAGE, sleep } from "./device.mjs";
import { layOut, motion } from "./motion.mjs";
import { ARTIFACTS, card, FIRST_ALBUM, pair, startUnpaired, TILE } from "./session.mjs";

const PHOTO = /^Photo \d+_\d+\./;
const VIDEO = /^Video \d+_\d+\./;
/** Spoken with the speed behind it. */
const PLAYBACK = /^Playback speed/;

/** An address in the app, such as /storage-kept, as part of a file's name. */
const fileName = (name) => name.replace(/^\//, "at-").replace(/[^\w-]+/g, "_");

/** Adds to `results`, and passes over what they already have, so it can go on with another emulator when one stops halfway. */
export async function tour({ device, pc }, ask, results = []) {
  const { width, height } = device;
  const log = (text) => console.log(`  ${text}`);

  /** The Library's list or grid. The app needs a moment to write it down, or a restart brings the other one back. */
  const view = async (name) => {
    await device.tapOn(name);
    await sleep(1500);
  };
  /** Starts the app afresh and waits until it is `ready`, and once more when Android left its window too low. */
  const start = async (ready, tries = 3) => {
    await device.relaunch();
    await ready();
    if (tries === 1 || !(await device.lowered())) return;
    console.log("  Android left the window too low: the app starts again");
    await start(ready, tries - 1);
  };
  const home = () =>
    start(async () => {
      await device.waitFor(new RegExp(`^${FIRST_ALBUM}(, [^,]+)?, \\d+ files?`), 60_000);
      if (!matching(await device.nodes(), card(FIRST_ALBUM))[0]) await view("Grid");
      await device.waitFor(card(FIRST_ALBUM));
      await sleep(1000);
    });
  const theme = async (name) => {
    await device.nightMode(name === "dark" ? "yes" : "no");
    await sleep(1000);
  };
  const press = async (wanted, options) => {
    const node = await device.scrollTo(wanted, options);
    await device.tap(node.x, node.y);
    await sleep(700);
  };
  /** Taps with `tap` until `there` says it worked: a slow emulator still draws the end of a scroll or a menu, which takes the first tap. */
  const surely = async (what, tap, there) => {
    for (let go = 0; go < 3; go++) {
      if (go > 0) console.log(`  ${what} did not take the tap: once more`);
      await tap();
      for (let look = 0; look < 12; look++) {
        if (there(await device.nodes())) return;
        await sleep(400);
      }
    }
    throw new Error(`${what} did not take three taps.`);
  };
  /** Taps what opens a menu or a question, and waits until there is something on the screen that wasn't. */
  const open = async (wanted, tap = () => device.tapOn(wanted)) => {
    const labels = async () => (await device.nodes()).map((node) => node.desc || node.text).filter(Boolean);
    const had = new Set(await labels());
    await tap();
    for (let look = 0; look < 12; look++) {
      if ((await labels()).filter((label) => !had.has(label)).length >= 2) return;
      await sleep(400);
    }
    throw new Error(`Nothing opened after a tap on ${wanted}.`);
  };
  /** The lowest that is clear of the bars at both ends: a tile under the tab bar gives the tap to a tab. */
  const inTheClear = (nodes, wanted) => matching(nodes, wanted).filter((node) => node.top > height * 0.2 && node.bottom < height * 0.8);
  const tapInTheClear = async (wanted) => {
    await device.waitFor(wanted);
    const node = inTheClear(await device.nodes(), wanted).at(-1);
    if (!node) throw new Error(`No ${wanted} is clear of the bars.`);
    await device.tap(node.x, node.y);
  };
  const back = async () => {
    await device.back();
    await sleep(700);
  };

  /** Runs one group of screens for one look and theme. A group that fails is tried once more from the start. */
  const group = async (look, mode, pictures, body, again = home) => {
    const wanted = pictures.filter((name) => name.startsWith("/") || ask.wants(look, name));
    const test = `${LOOKS[look]}, ${mode}: ${wanted.join(", ")}`;
    if (wanted.length === 0 || results.some((result) => result.test === test)) return;
    const taken = new Set();
    const shot = async (name, settle = 700) => {
      if (!wanted.includes(name)) return;
      await sleep(settle);
      // A video never comes to rest, and a finger that is held down only for so long.
      if (!/^(video|press)/.test(name)) await device.still();
      const file = `${look}-${mode}-${fileName(name)}.png`;
      await device.screenshot(join(ARTIFACTS, file));
      taken.add(name);
      log(file);
    };
    const film = async (name, part, action) => {
      if (!wanted.includes(name) || taken.has(name)) return;
      const file = join(ARTIFACTS, `${look}-${mode}-${name}`);
      await device.film(`${file}.mp4`, action);
      const frames = await layOut(`${file}.mp4`, part, `${file}.jpg`);
      taken.add(name);
      log(`${look}-${mode}-${name}: ${frames} frames that differ`);
    };
    const started = Date.now();
    const problems = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await again();
        await body({ shot, film, wants: (...names) => names.some((name) => wanted.includes(name) && !taken.has(name)) });
        break;
      } catch (error) {
        if (!(await device.here())) throw new Error(`The emulator stopped during "${test}": ${error.message.split("\n")[0]}`);
        problems.push(error.message);
        console.log(`  ✗ ${look}, ${mode}: ${error.message}`);
        await device.screenshot(join(ARTIFACTS, `failed-${look}-${mode}-${fileName(pictures[0])}${attempt > 0 ? "-again" : ""}.png`)).catch(() => {});
      }
    }
    const missing = wanted.filter((name) => !taken.has(name));
    results.push({
      test,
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
  await pc.allowManaging(true);

  for (const look of ask.looks) {
    await home();
    await device.openSettings("General");
    await press(isGlass(look) ? LOOKS.glass : LOOKS[look]);
    await sleep(1000);
    if (isGlass(look)) await press(look === "liquid" ? "Liquid" : "Hybrid");

    for (const mode of ask.themes) {
      console.log(`\n▶ ${LOOKS[look]}, ${mode}`);
      await theme(mode);
      const go = (pictures, body, again) => group(look, mode, pictures, body, again);

      await go(SCREENS.library, async ({ shot, wants }) => {
        await shot("library", 1500);
        if (wants("library-menu")) {
          await open("Library options");
          await shot("library-menu");
          await back();
        }
        if (!wants("library-list", "library-selected", "set-account")) return;
        await view("List");
        await device.waitFor(/^aurora, /);
        try {
          await shot("library-list", 1200);
          if (wants("library-selected")) {
            await device.tapOn("Library options");
            await device.tapOn("Select accounts");
            await device.tapOn(new RegExp(`^${FIRST_ALBUM}, `));
            await device.waitFor("1 selected");
            await shot("library-selected");
            await back();
          }
          if (!wants("set-account")) return;
          // No run says whose "meadow" is, so its menu asks for that in place of Update.
          const row = await device.waitFor(/^meadow, /);
          await open("meadow", () => device.swipe(row.x, row.y, row.x, row.y, 700));
          await device.tapOn(/^Set account…/);
          await device.waitFor("Set account of meadow");
          await shot("set-account", 1200);
          await back();
        } finally {
          await view("Grid").catch(() => {});
        }
      });

      await go(SCREENS.album, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(TILE);
        await shot("album", 2200);
        if (wants("album-scrolled")) {
          // A slow emulator moves the page less than the finger went.
          const filter = /^Filter and sort\./;
          for (let swipe = 0; swipe < 2 || (swipe < 8 && !matching(await device.nodes(), filter)[0]); swipe++) await device.drag(0.45);
          await shot("album-scrolled", 1500);
          await open(filter);
          await shot("album-filter");
          await back();
          await device.drag(-0.45);
          await device.drag(-0.45);
        }
        if (wants("album-menu")) {
          await open("Account options");
          await shot("album-menu");
          await back();
        }
        if (wants("album-select")) {
          await surely("Select", () => device.tapOn("Select"), (nodes) => matching(nodes, "Select items").length > 0);
          for (const tile of inTheClear(await device.nodes(), PHOTO).slice(0, 2)) await device.tap(tile.x, tile.y);
          await shot("album-select");
          await back();
        }
        if (wants("album-stories")) {
          await device.shell(`am start -W -a android.intent.action.VIEW -d "grabberx:///account/lumen" ${PACKAGE}`);
          await device.waitFor(/^Posts and stories, /);
          await shot("album-stories", 1500);
          await open(/^Posts and stories, /);
          await shot("album-stories-menu");
          await back();
        }
        if (wants("update-limits")) {
          await device.shell(`am start -W -a android.intent.action.VIEW -d "grabberx:///update-limits?name=lumen" ${PACKAGE}`);
          await device.waitFor(/^All new$/);
          await shot("update-limits", 1500);
        }
      });

      await go(SCREENS.photo, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(PHOTO);
        await sleep(1500);
        await tapInTheClear(PHOTO);
        // The bars leave a photo too, here before the screen is read for the first time; a tap on it brings them back.
        const control = async (wanted) => {
          if (!matching(await device.nodes(), wanted)[0]) await device.tap(width / 2, height * 0.35);
          await device.tapOn(wanted);
        };
        await sleep(3000);
        await device.until("the viewer's buttons", async () => {
          if (matching(await device.nodes(), "Close")[0]) return true;
          await device.tap(width / 2, height * 0.35);
          return false;
        });
        await shot("photo", 300);
        if (wants("photo-menu")) {
          await open("More options", () => control("More options"));
          await shot("photo-menu");
          await back();
        }
        if (!wants("photo-details")) return;
        await control("Details");
        await device.waitFor("Dimensions");
        await shot("photo-details", 1200);
      });

      await go(SCREENS.video, async ({ shot, wants }) => {
        await device.tapOn(card(FIRST_ALBUM));
        await device.waitFor(TILE);
        await sleep(1200);
        await device.tapOn("Videos");
        await sleep(1200);
        await tapInTheClear(VIDEO);
        await device.waitFor("Close");
        await shot("video", 2500);
        /** The bars leave a video that plays; a tap on it brings them back. */
        const control = async (wanted) => {
          if (!matching(await device.nodes(), wanted)[0]) await device.tap(width / 2, height * 0.35);
          await device.tapOn(wanted);
        };
        if (wants("video-speed")) {
          await open(PLAYBACK, () => control(PLAYBACK));
          await shot("video-speed");
          await device.tapOn(PLAYBACK).catch(() => {});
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
        if (wants("favorites-scrolled")) {
          await device.drag(0.5);
          await shot("favorites-scrolled", 1200);
          await device.drag(-0.5);
        }
        if (!wants("favorites-selected")) return;
        await device.tapOn("Select");
        await tapInTheClear(TILE);
        await device.waitFor("1 selected");
        await shot("favorites-selected", 1000);
      });

      await go(SCREENS.download, async ({ shot, wants }) => {
        await device.tapOn("Download");
        await device.waitFor(/^More options/);
        await shot("download", 1500);
        if (wants("download-options")) {
          await open(/^More options/);
          await sleep(600);
          await device.drag(0.4);
          await shot("download-options");
        }
        if (!wants("download-stories")) return;
        await device.shell(`am start -W -a android.intent.action.VIEW -d 'grabberx:///download?account=lumen&site=tiktok&asked=1' ${PACKAGE}`);
        await shot("download-stories", 1500);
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
        await device.openSettings();
        await shot("settings", 1500);
        for (const section of ["General", "Downloads", "Motion", "Phone", "Storage", "Drive"]) {
          const name = `settings-${section.toLowerCase()}`;
          if (section !== "General" && !wants(name) && !(section === "Phone" && wants("question"))) continue;
          await device.tapOn(section);
          await shot(name, 1500);
          if (section === "General" && wants("settings-look")) {
            // The look and what belongs to it: in Liquid Glass down to the piece of glass over the stripes.
            await device.scrollTo(isGlass(look) ? "Preview" : "Haptics");
            await device.drag(0.2);
            await shot("settings-look", 1000);
          }
          if (section === "Phone" && wants("question")) {
            await device.scrollTo("Unpair this phone");
            await open("Unpair this phone", () => press("Unpair this phone"));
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
        await device.openSettings("General");
        const choose = async (label) => {
          await surely(label, () => press(label), (nodes) => matching(nodes, label).some((node) => node.checked));
          // Back to where the pieces of glass over the stripes are in view.
          await device.scrollTo("Preview", { up: true });
        };
        await device.scrollTo("Preview");
        try {
          if (wants("tune-frosted")) {
            await choose("Soft");
            await choose("Tint: Pink");
            await shot("tune-frosted");
            await press("Reset the glass");
            await device.scrollTo("Preview", { up: true });
          }
          if (wants("tune-clear", "tune-library", "tune-menu", "tune-album")) {
            await choose("Clear");
            await choose("Tint: Blue");
            await shot("tune-clear");
            // Over pictures, with a strong colour.
            if (wants("tune-library", "tune-menu", "tune-album")) {
              await choose("Soft");
              await choose("Tint: Pink");
              await home();
              await shot("tune-library", 1500);
              await open("Library options");
              await shot("tune-menu");
              await back();
              await device.tapOn(card(FIRST_ALBUM));
              await device.waitFor(TILE);
              await shot("tune-album", 2200);
              await home();
              await device.openSettings("General");
            }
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

      await motion({ device, pc, go, home, look });

      for (const route of ask.routes) {
        await go([route], async ({ shot }) => {
          await device.shell(`am start -W -a android.intent.action.VIEW -d 'grabberx://${route}' ${PACKAGE}`);
          await shot(route, 3000);
        });
      }

      await go(SCREENS.new, async ({ shot }) => {
        // Only what came in after the first look at the library is new, so it comes now, and the Library is opened again for it.
        await pc.addPost();
        await start(() => device.waitFor(/^\d+ new posts?/, 60_000));
        await device.tapOn(/^\d+ new posts?/);
        await device.waitFor("Mark all seen");
        await shot("new", 2200);
      });

      await go(
        SCREENS.away,
        async ({ shot, wants }) => {
          await shot("away-library", 1500);
          if (!wants("away-offline")) return;
          // The PC being away is one thing, no connection at all another: the Library says that beside its title.
          await device.shell("cmd connectivity airplane-mode enable");
          await start(() => device.waitFor(/^Offline/, 60_000));
          await shot("away-offline", 2500);
        },
        async () => {
          await device.shell("cmd connectivity airplane-mode disable");
          pc.plug(false);
          await start(() => device.waitFor(/^PC away/, 60_000));
          // The notice about it leaves by itself.
          await sleep(4000);
        },
      ).finally(async () => {
        pc.plug(true);
        await device.shell("cmd connectivity airplane-mode disable").catch(() => {});
      });
    }
  }
  await device.nightMode("auto");
  return results;
}
