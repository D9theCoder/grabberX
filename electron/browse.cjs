// Reads a page the way a person's browser does, for a site that gives a downloader nothing (ADR-43): one behind a
// browser check, one drawn by scripts, one that loads its pictures while it is scrolled. The page gets a session of its
// own, no preload, no permissions and no downloads, and can't reach this PC or its network.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { BrowserWindow, session } = require("electron");
const { mayAsk, nextPageOf, SharedNames, webAddress } = require("./lib.cjs");

const PARTITION = "persist:sites";
const LOAD_MS = 30_000;
/** Some checks let a browser through by themselves within a few seconds. The rest want a person, in a browser of their own. */
const CHECK_ALONE_MS = 12_000;
const SCROLL_MS = 40_000;
const MAX_PAGES = 30;
const ALL_MS = 5 * 60_000;
/** An advertisement before a video is shorter than this, so what is shorter is waited past. */
const PLAY_MS = 25_000;
const LONG_S = 60;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs in the page, on the phone too. */
const PAGE = readFileSync(join(__dirname, "page", "page.js"), "utf8");
const ask = (want) => `(() => { ${PAGE}\nreturn grabberxPage("${want}"); })()`;
const NOTE = ask("note");
const STATE = ask("state");
const READ = ask("read");
const PLAYER = ask("player");

/** The session its pages share, so a check that was passed counts the next time too. */
function siteSession() {
  const web = session.fromPartition(PARTITION);
  if (web.grabberxReady) return web;
  web.grabberxReady = true;
  web.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  web.setPermissionCheckHandler(() => false);
  web.on("will-download", (event) => event.preventDefault());
  web.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !mayAsk(details.url, allowedHosts) });
  });
  // Electron's own name in it makes checks refuse a window that a person is looking at.
  web.setUserAgent(web.getUserAgent().replace(/ (?:grabberX|gather[\w-]*|Electron)\/\S+/gi, ""));
  return web;
}

/** Hosts the user asked for by name, which may be on their own network. Only while their page is read. */
const allowedHosts = new SharedNames();
/** The window that hears of answers now: the session has room for one listener. */
let listening = null;

/** What the browser would send to the sites these addresses are of, and nothing it holds of any other. */
async function cookiesOf(web, addresses) {
  const found = new Map();
  const asked = new Set();
  for (const address of addresses) {
    const url = webAddress(address);
    if (!url || asked.has(url.hostname)) continue;
    asked.add(url.hostname);
    // By address also gives the ones of the domain above it, and by domain those of its other paths and names below it.
    for (const filter of [{ url: address }, { domain: url.hostname.replace(/^www\./, "") }]) {
      for (const { name, value, domain, path } of await web.cookies.get(filter)) found.set(`${domain}\n${path}\n${name}`, { name, value, domain, path });
    }
  }
  return [...found.values()];
}

/**
 * Opens `url`, waits for it, scrolls it to its end, and does the same for the pages after it. Never shown: a check
 * that doesn't pass by itself is for the person's own browser. Returns what was read, or why nothing was.
 */
async function browse({ url }, { signal } = {}) {
  const asked = webAddress(url);
  if (!asked) return { problem: "failed", detail: "That isn't an address on the web." };
  const web = siteSession();
  const letGo = allowedHosts.hold(asked.hostname);
  const window = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    title: "grabberX",
    autoHideMenuBar: true,
    webPreferences: { session: web, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false, autoplayPolicy: "no-user-gesture-required" },
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  // The first list a frame asks for names the others, one for each quality.
  const lists = new Map();
  listening = contents;
  web.webRequest.onResponseStarted((details) => {
    if (details.webContentsId !== contents.id || details.statusCode >= 400) return;
    const type = Object.entries(details.responseHeaders ?? {}).find(([name]) => name.toLowerCase() === "content-type")?.[1]?.[0] ?? "";
    if (!/\.(m3u8|mpd)(\?|$)/i.test(details.url) && !/mpegurl|dash\+xml/i.test(type)) return;
    const frame = details.frame?.frameTreeNodeId ?? 0;
    if (!lists.has(frame)) lists.set(frame, { url: details.url, referer: details.frame?.url || details.referrer || "" });
  });
  let playing = false;
  // A press on a player can be taken by an advertisement that leads away.
  contents.on("will-navigate", (event) => playing && event.preventDefault());
  const stop = () => !window.isDestroyed() && window.destroy();
  signal?.addEventListener("abort", stop, { once: true });
  const deadline = Date.now() + ALL_MS;
  const run = (code) => contents.executeJavaScript(code, true);

  try {
    const pages = [];
    const visited = new Set();
    for (let next = url; next && !visited.has(next) && pages.length < MAX_PAGES && Date.now() < deadline; ) {
      visited.add(next);
      lists.clear();
      await Promise.race([contents.loadURL(next).catch(() => {}), wait(LOAD_MS)]);
      if (!(await passCheck(window, run))) return pages.length > 0 ? done(pages) : { problem: "check" };
      await scroll(run);
      const page = await run(READ);
      playing = true;
      const { streams, look } = await play(contents, lists).finally(() => (playing = false));
      pages.push({ url: page.url, title: page.title, html: page.html, seen: page.seen, streams, look });
      next = nextPageOf(page);
    }
    return await done(pages);
  } catch (error) {
    return { problem: window.isDestroyed() ? "closed" : "failed", detail: String(error?.message ?? error) };
  } finally {
    signal?.removeEventListener("abort", stop);
    if (listening === contents) {
      listening = null;
      web.webRequest.onResponseStarted(null);
    }
    letGo();
    stop();
  }

  async function done(pages) {
    const addresses = [url, ...pages.flatMap((page) => [page.url, ...page.streams.flatMap((stream) => [stream.url, stream.referer])])];
    return { pages, userAgent: contents.getUserAgent(), cookies: await cookiesOf(web, addresses) };
  }
}

async function passCheck(window, run) {
  for (const until = Date.now() + CHECK_ALONE_MS; ; ) {
    // While a page changes to the next one, nothing can be asked of it.
    const state = await run(STATE).catch(() => null);
    if (window.isDestroyed()) return false;
    if (state && !state.check) return true;
    if (Date.now() > until) return false;
    await wait(500);
  }
}

async function scroll(run) {
  const until = Date.now() + SCROLL_MS;
  let still = 0;
  let before = "";
  await wait(1000);
  // The end of the page three times over, with nothing new: a list that loads more has had the time to.
  while (still < 3 && Date.now() < until) {
    const seen = await run(NOTE);
    await run(ask("scroll"));
    await wait(450);
    const { height, at } = await run(STATE);
    const now = `${seen} ${height}`;
    still = at >= height - 4 && now === before ? still + 1 : 0;
    before = now;
  }
  await run(NOTE);
}

/** Starts the page's player as a person would, and notes what it plays. `look` says in the log what was there. */
async function play(contents, lists) {
  const files = new Map();
  const large = new Set();
  let kind;
  let clicks = 0;
  const started = Date.now();
  for (let turn = 0; Date.now() - started < PLAY_MS; turn += 1) {
    let running = false;
    let main = null;
    for (const frame of contents.mainFrame.framesInSubtree) {
      const id = frame.frameTreeNodeId;
      const address = frame.url;
      const player = await Promise.race([frame.executeJavaScript(PLAYER, true).catch(() => null), wait(2000)]);
      if (!player) continue;
      if (frame === contents.mainFrame || frame.parent === null) main = player;
      large.add(id);
      running ||= player.playing;
      for (const { url, seconds } of player.files) {
        // The page says this address itself, so it was not stopped on the way like one it asks for.
        if (!webAddress(url) || !mayAsk(url, allowedHosts)) continue;
        if (seconds >= (files.get(id)?.seconds ?? 0)) files.set(id, { url, referer: address, seconds });
      }
    }
    if (!main) break;
    kind = main.kind;
    const enough = [...lists.keys()].some((id) => id === 0 || large.has(id)) || [...files.values()].some(({ seconds }) => seconds >= LONG_S);
    if (enough && turn > 0) break;
    if (!enough && !running && turn % 3 === 1 && clicks < 4) {
      clicks += 1;
      const at = { x: main.x, y: main.y, button: "left", clickCount: 1 };
      contents.sendInputEvent({ type: "mouseMove", x: main.x, y: main.y });
      contents.sendInputEvent({ type: "mouseDown", ...at });
      contents.sendInputEvent({ type: "mouseUp", ...at });
    }
    await wait(1000);
  }
  if (!kind) return { streams: [], look: "no player" };
  const streams = [...lists].filter(([id]) => id === 0 || large.has(id)).map(([, list]) => list);
  for (const [id, { url, referer }] of files) if (!lists.has(id)) streams.push({ url, referer });
  return { streams, look: `a player (${kind}), pressed ${clicks}x, videos found: ${streams.length}` };
}

module.exports = { browse };
