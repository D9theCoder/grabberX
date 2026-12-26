// What pictures are asked for, in words: `npm run screens -w apps/mobile -- glass dark album`, or `[screens: glass dark
// album]` in a commit message on GitHub. Words for looks, themes and screens each narrow the choice; none means all.

/** `liquid` is Liquid Glass with its other glass type, which only comes when it is named. */
export const LOOKS = { classic: "Classic", glass: "Liquid Glass", liquid: "Liquid Glass of the Liquid type", material: "Material 3" };
export const isGlass = (look) => look === "glass" || look === "liquid";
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
  tune: ["tune-frosted", "tune-clear", "tune-bezel", "tune-radial", "tune-library", "tune-menu", "tune-album"],
  motion: [
    "motion-tabs", "motion-shrink", "motion-press", "motion-menu", "motion-picks", "motion-type", "motion-melt", "motion-slider", "motion-switch",
    "motion-picker", "motion-search", "motion-dialog", "motion-pages", "motion-viewer", "motion-return", "motion-notice", "motion-tilt", "motion-none",
  ],
  away: ["away-library", "away-offline"],
  pair: ["pair"],
};
/** A finger on the glass, its settings and the glass while it moves: only Liquid Glass answers to them. */
const GLASS_ONLY = ["press", "tune", "motion"];
/** Hybrid has no bend shape. */
const LIQUID_ONLY = ["tune-bezel", "tune-radial"];
/** Films take longer than all the pictures together, so nothing brings them but their name. */
const ON_REQUEST = ["motion"];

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
  const chosen = new Set(everything ? Object.keys(SCREENS).flatMap((group) => (ON_REQUEST.includes(group) ? [] : SCREENS[group])) : pictures);
  // A look can only be chosen once the phone is paired, so the pairing screen is always Classic.
  if (everything && looks.length > 0 && !looks.includes("classic")) chosen.delete("pair");
  return {
    looks: Object.keys(LOOKS).filter((look) => (looks.length > 0 ? looks.includes(look) : look !== "liquid")),
    themes: themes.length > 0 ? THEMES.filter((theme) => themes.includes(theme)) : THEMES,
    routes: [...new Set(routes)],
    /** Nothing but films. */
    films: routes.length === 0 && [...chosen].every((picture) => ON_REQUEST.includes(groupOf(picture))),
    /** Whether `look` has this picture, and it was asked for. */
    wants: (look, picture) => chosen.has(picture) && (isGlass(look) || !GLASS_ONLY.includes(groupOf(picture))) && (look === "liquid" || !LIQUID_ONLY.includes(picture)),
  };
}

/**
 * An ask as one part for each emulator that works on it: a look in one theme each, its films apart from its pictures, and the tests in one
 * go, as they build on each other.
 */
export function partsOf(text) {
  const ask = readAsk(text);
  if (ask.tests !== undefined) return [{ name: "tests", asked: text }];
  const rest = text.split(/[\s,]+/).filter((word) => word && !Object.hasOwn(LOOKS, word.toLowerCase()) && !THEMES.includes(word.toLowerCase()));
  const isFilm = (word) => ON_REQUEST.includes(word.toLowerCase()) || ON_REQUEST.includes(groupOf(word.toLowerCase()));
  const films = rest.filter(isFilm);
  const still = rest.filter((word) => !isFilm(word));
  const shares = films.length > 0 && still.length > 0 ? [["", still], ["-films", films]] : [["", rest]];
  const parts = ask.looks.flatMap((look) => ask.themes.flatMap((theme) => shares.map(([name, share]) => ({ name: `${look}-${theme}${name}`, asked: [look, theme, ...share].join(" "), look }))));
  // Only Liquid Glass has films, so another look needs no emulator for them.
  const busy = parts.filter(({ asked, look }) => {
    const { routes, wants } = readAsk(asked);
    return routes.length > 0 || Object.values(SCREENS).flat().some((picture) => wants(look, picture));
  });
  return (busy.length > 0 ? busy : parts).map(({ name, asked }) => ({ name, asked }));
}

// On GitHub: the message of the commit to what the workflow's next steps are told.
if (import.meta.main) {
  const asked = askedIn(process.env.MESSAGE);
  if (asked === null) throw new Error("The commit's message has no [screens] in it.");
  console.log(`asked=${asked.replace(/\s+/g, " ")}\nparts=${JSON.stringify(partsOf(asked))}`);
}
