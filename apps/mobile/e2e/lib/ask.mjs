// What pictures are asked for, in words: `npm run screens -w apps/mobile -- glass dark album`, or `[screens: glass dark
// album]` in a commit message on GitHub. Words for looks, themes and screens each narrow the choice; none means all.

export const LOOKS = { classic: "Classic", glass: "Liquid Glass", material: "Material 3" };
export const THEMES = ["light", "dark"];

/**
 * Every screen the tour photographs, in groups that start from a fresh app. A word picks a group or one picture of it.
 * `only` is for what one look alone has.
 */
export const SCREENS = {
  library: ["library", "library-menu", "library-list", "library-selected", "set-account"],
  album: ["album", "album-scrolled", "album-filter", "album-menu", "album-select", "album-stories", "album-stories-menu", "update-limits"],
  photo: ["photo", "photo-menu"],
  video: ["video", "video-speed", "video-fullscreen"],
  favorites: ["favorites", "favorites-scrolled"],
  download: ["download", "download-options", "download-stories"],
  history: ["history", "run"],
  search: ["search"],
  settings: ["settings-general", "settings-look", "settings-downloads", "settings-motion", "settings-phone", "settings-storage", "settings-drive", "question"],
  press: ["press-button", "press-tab"],
  tune: ["tune-frosted", "tune-bezel", "tune-radial"],
  away: ["away-library", "away-offline"],
  pair: ["pair"],
};
/** A finger on the glass, and its settings: only Liquid Glass answers to them. */
const GLASS_ONLY = ["press", "tune"];

const groupOf = (picture) => Object.keys(SCREENS).find((group) => SCREENS[group].includes(picture));

/** The words between the brackets of `[screens]` or `[screens: …]`; null when the message has none. */
export function askedIn(message) {
  const found = /\[screens(?::([^\]]*))?\]/i.exec(message ?? "");
  return found ? (found[1] ?? "").trim() : null;
}

/**
 * `test` runs the tests instead, all of them or those named after it; a word that starts with a slash is the address of
 * a screen inside the app. Throws on a word that means nothing, with those that do.
 */
export function readAsk(text) {
  const test = /^tests?\b[\s,:]*(.*)$/is.exec(text.trim());
  if (test) return { tests: test[1].trim() };
  const words = text.split(/[\s,]+/).filter(Boolean);
  const looks = [];
  const themes = [];
  const pictures = [];
  const routes = [];
  for (const word of words) {
    const lower = word.toLowerCase();
    if (/^\/[\w\-./?=&%()[\]]*$/.test(word)) routes.push(word);
    else if (Object.hasOwn(LOOKS, lower)) looks.push(lower);
    else if (THEMES.includes(lower)) themes.push(lower);
    else if (Object.hasOwn(SCREENS, lower)) pictures.push(...SCREENS[lower]);
    else if (groupOf(lower)) pictures.push(lower);
    else {
      throw new Error(
        `"${word}" is no look, theme or screen. Looks: ${Object.keys(LOOKS).join(", ")}. Themes: ${THEMES.join(", ")}. Screens: ${Object.keys(SCREENS).join(", ")}. ` +
          'Or an address in the app such as /storage-kept, or "test" for the tests.',
      );
    }
  }
  const everything = pictures.length === 0 && routes.length === 0;
  const chosen = new Set(everything ? Object.values(SCREENS).flat() : pictures);
  // A look can only be chosen once the phone is paired, so the pairing screen is always Classic.
  if (everything && looks.length > 0 && !looks.includes("classic")) chosen.delete("pair");
  return {
    looks: looks.length > 0 ? Object.keys(LOOKS).filter((look) => looks.includes(look)) : Object.keys(LOOKS),
    themes: themes.length > 0 ? THEMES.filter((theme) => themes.includes(theme)) : THEMES,
    routes: [...new Set(routes)],
    /** Whether `look` has this picture, and it was asked for. */
    wants: (look, picture) => chosen.has(picture) && (look === "glass" || !GLASS_ONLY.includes(groupOf(picture))),
  };
}

/** An ask as one part for each emulator that works on it: a look in one theme each, the tests in one go, as they build on each other. */
export function partsOf(text) {
  const ask = readAsk(text);
  if (ask.tests !== undefined) return [{ name: "tests", asked: text }];
  const rest = text.split(/[\s,]+/).filter((word) => word && !Object.hasOwn(LOOKS, word.toLowerCase()) && !THEMES.includes(word.toLowerCase()));
  return ask.looks.flatMap((look) => ask.themes.map((theme) => ({ name: `${look}-${theme}`, asked: [look, theme, ...rest].join(" ") })));
}

// On GitHub: the message of the commit to what the workflow's next steps are told.
if (import.meta.main) {
  const asked = askedIn(process.env.MESSAGE);
  if (asked === null) throw new Error("The commit's message has no [screens] in it.");
  console.log(`asked=${asked.replace(/\s+/g, " ")}\nparts=${JSON.stringify(partsOf(asked))}`);
}
