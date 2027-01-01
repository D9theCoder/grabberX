import { describe, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { openApp } from "./app-routes.mjs";

const router = { push: vi.fn() };
vi.mock("expo-router", () => ({ router }));
const { openSettings } = await import("./src/ui/go");

const TABS = ["(library)", "favorites", "download", "offline", "history", "search"];
const SECTIONS = ["general", "downloads", "motion", "phone", "storage", "drive", "pc", "advanced"].map((section) => ({ pathname: "/settings/[section]", params: { section } }));
const album = (path) => ({ pathname: `${path}/account/[name]`, params: { name: "alice" } });
/** What opens over the first screen of each tab. */
const DEEPER = {
  "(library)": [album(""), "/updates", "/duplicates", "/new", { pathname: "/update-limits", params: { name: "alice" } }],
  favorites: [album("/favorites")],
  download: [],
  offline: [album("/offline")],
  history: [{ pathname: "/history/[id]", params: { id: "run-1" } }, album("/history")],
  search: [album("/search"), { pathname: "/search/posts", params: { q: "sun" } }],
};
const FROM_SETTINGS = [...SECTIONS, { pathname: "/similar", params: { account: "alice", path: "Image/1.jpg" } }, "/processed", "/phone-storage", "/offline-accounts", "/storage-kept", "/storage-when", "/pair-again", album("/settings")];

/** Tabs pressed one after another, with some of each tab's screens opened: every place the app can be. */
const place = fc.array(fc.tuple(fc.constantFrom(...TABS), fc.array(fc.nat(9), { maxLength: 3 })), { maxLength: 5 });

function appAt(presses) {
  const app = openApp();
  for (const [tab, screens] of presses) {
    app.tab(tab);
    for (const screen of screens) if (DEEPER[tab].length > 0) app.push(DEEPER[tab][screen % DEEPER[tab].length]);
  }
  return app;
}

/** Only names the way back, so where it says the app is changes nothing here. */
const NAVIGATION = { getParent: () => undefined, getState: () => undefined };

let now = 0;
/** As the button at the top of a tab does it. */
function settings(app) {
  // Two presses in one moment count as one.
  vi.setSystemTime((now += 1000));
  router.push = app.push;
  openSettings(NAVIGATION);
}

/** The tabs with every screen in them, each by its key: one made anew would start at its top. */
const screensOf = (state) => state && { front: state.index, screens: state.routes.map(({ key, state: under }) => ({ key, ...screensOf(under) })) };
const tabsOf = (app) => screensOf(app.state.routes[0].state).screens;

describe("the way back out of Settings", () => {
  vi.useFakeTimers();

  holds("leaves every tab and every screen in it as it was, by any way back and from any depth", [place, fc.array(fc.nat(20), { maxLength: 3 }), fc.nat(5)], (presses, screens, again) => {
    const app = appAt(presses);
    const before = tabsOf(app);
    const front = app.front;

    settings(app);
    expect(app.front.at(-1)).toBe("(settings)/settings");
    for (const screen of screens) app.push(FROM_SETTINGS[screen % FROM_SETTINGS.length]);
    if (again === 0) settings(app);

    const steps = 1 + screens.length + (again === 0 ? 1 : 0);
    for (let step = 0; step < steps; step++) {
      expect(app.front).not.toEqual(front);
      expect(app.back()).toBe(true);
    }
    expect(app.front).toEqual(front);
    expect(tabsOf(app)).toEqual(before);
  });

  holds("closes for a tab pressed in the bar, which finds every tab as it was", [place, fc.array(fc.nat(20), { maxLength: 3 }), fc.constantFrom(...TABS)], (presses, screens, tab) => {
    const app = appAt(presses);
    const before = tabsOf(app);
    settings(app);
    for (const screen of screens) app.push(FROM_SETTINGS[screen % FROM_SETTINGS.length]);
    app.dismissAll();
    expect(tabsOf(app)).toEqual(before);
    app.tab(tab);
    expect(app.front.slice(0, 3)).toEqual(["__root", "(tabs)", tab]);
    const known = new Map(before[0].screens.map((screen) => [screen.key, screen]));
    for (const screen of tabsOf(app)[0].screens) if (known.get(screen.key)?.screens) expect(screen).toEqual(known.get(screen.key));
  });

  holds("closes for something another app shared, which opens Download in the same tabs", [place, fc.boolean()], (presses, open) => {
    const app = appAt(presses);
    const [tabs] = tabsOf(app);
    if (open) settings(app);
    app.dismissTo("/download");
    expect(app.front).toEqual(["__root", "(tabs)", "download"]);
    expect(tabsOf(app)).toHaveLength(1);
    expect(tabsOf(app)[0].key).toBe(tabs.key);
  });
});
