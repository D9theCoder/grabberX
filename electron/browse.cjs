// Reads a page the way a person's browser does, for a site that gives a downloader nothing (ADR-43): one behind a
// browser check, one drawn by scripts, one that loads its pictures while it is scrolled. The page gets a session of its
// own, no preload, no permissions and no downloads, and can't reach this PC or its network.
const { BrowserWindow, session } = require("electron");
const { isLocalHost } = require("./lib.cjs");

const PARTITION = "persist:sites";
const LOAD_MS = 30_000;
/** Most checks let a real browser through by themselves within a few seconds. The rest want a person. */
const CHECK_ALONE_MS = 12_000;
const CHECK_PERSON_MS = 3 * 60_000;
const SCROLL_MS = 40_000;
const MAX_PAGES = 30;
const ALL_MS = 5 * 60_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs in the page. A list that drops what is scrolled past would lose it, so each element is noted when it is seen. */
const NOTE = `(() => {
  const seen = (window.__grabberx ??= new Set());
  const file = /\\.(jpe?g|png|webp|gif|mp4|webm|mov|m4v)(\\?|$)/i;
  for (const element of document.querySelectorAll("img, picture source, video, video source, a[href]")) {
    if (element.closest("header:not(article header), footer:not(article footer), nav, aside")) continue;
    if (element.tagName !== "A" && element.closest("a[href]") && file.test(element.closest("a[href]").href)) continue;
    if (element.tagName === "A" && !file.test(element.href)) continue;
    const copy = element.cloneNode(false);
    if (element.tagName === "IMG") {
      if (element.currentSrc) copy.setAttribute("src", element.currentSrc);
      if (element.naturalWidth) { copy.setAttribute("width", element.naturalWidth); copy.setAttribute("height", element.naturalHeight); }
    }
    const inPicture = element.tagName === "SOURCE" && element.parentElement.tagName === "PICTURE";
    seen.add(inPicture ? "<picture>" + copy.outerHTML + "<img></picture>" : copy.outerHTML);
  }
  return seen.size;
})()`;
const STATE = `(() => {
  const title = document.title;
  const check = /^(just a moment|attention required|checking your browser|verify you are human|one moment, please)/i.test(title)
    || !!document.querySelector("#challenge-form, #challenge-running, #challenge-stage, script[src*='/cdn-cgi/challenge-platform/h/']:not([src*='jsd'])") && document.body.innerText.length < 1500;
  return { check, height: document.documentElement.scrollHeight, at: scrollY + innerHeight };
})()`;
const READ = `(() => {
  const next = document.querySelector("link[rel~=next][href], a[rel~=next][href]");
  return { url: location.href, next: next ? next.href : null,
    html: document.documentElement.outerHTML, seen: [...(window.__grabberx ?? [])].join("\\n") };
})()`;

/** The session its pages share, so a check that was passed counts the next time too. */
function siteSession() {
  const web = session.fromPartition(PARTITION);
  if (web.grabberxReady) return web;
  web.grabberxReady = true;
  web.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  web.setPermissionCheckHandler(() => false);
  web.on("will-download", (event) => event.preventDefault());
  web.webRequest.onBeforeRequest((details, callback) => {
    let cancel = false;
    try {
      cancel = isLocalHost(new URL(details.url).hostname) && !allowedHosts.has(new URL(details.url).hostname);
    } catch {
      /* a data: or blob: address has no host */
    }
    callback({ cancel });
  });
  // Electron's own name in it makes checks refuse a window that a person is looking at.
  web.setUserAgent(web.getUserAgent().replace(/ (?:grabberX|gather[\w-]*|Electron)\/\S+/gi, ""));
  return web;
}

/** Hosts the user asked for by name, which may be on their own network. */
const allowedHosts = new Set();

/**
 * Opens `url`, waits for it, scrolls it to its end, and does the same for the pages after it. `mayShow`: a person is
 * there, so a check that doesn't pass by itself is shown to them. Returns what was read, or why nothing was.
 */
async function browse({ url, mayShow = false, icon }, { signal } = {}) {
  const web = siteSession();
  allowedHosts.add(new URL(url).hostname);
  const window = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    title: "grabberX",
    ...(icon ? { icon } : {}),
    autoHideMenuBar: true,
    webPreferences: { session: web, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
  });
  const contents = window.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const streams = new Set();
  const note = (details) => {
    if (details.webContentsId === contents.id && /\.(m3u8|mpd)(\?|$)/i.test(details.url)) streams.add(details.url);
  };
  web.webRequest.onCompleted(note);
  const stop = () => !window.isDestroyed() && window.destroy();
  signal?.addEventListener("abort", stop, { once: true });
  const deadline = Date.now() + ALL_MS + (mayShow ? CHECK_PERSON_MS : 0);
  const run = (code) => contents.executeJavaScript(code, true);

  try {
    const pages = [];
    const visited = new Set();
    for (let next = url; next && !visited.has(next) && pages.length < MAX_PAGES && Date.now() < deadline; ) {
      visited.add(next);
      await Promise.race([contents.loadURL(next).catch(() => {}), wait(LOAD_MS)]);
      if (!(await passCheck(window, run, mayShow))) return pages.length > 0 ? done(pages) : { problem: "check" };
      await scroll(run);
      const page = await run(READ);
      pages.push({ url: page.url, html: page.html, seen: page.seen, streams: [...streams] });
      streams.clear();
      next = page.next && new URL(page.next).host === new URL(page.url).host ? page.next : null;
    }
    return await done(pages);
  } catch (error) {
    return { problem: window.isDestroyed() ? "closed" : "failed", detail: String(error?.message ?? error) };
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
  }

  async function done(pages) {
    const cookies = await web.cookies.get({});
    return {
      pages,
      userAgent: contents.getUserAgent(),
      cookies: cookies.map(({ name, value, domain, path }) => ({ name, value, domain, path })),
    };
  }
}

async function passCheck(window, run, mayShow) {
  const started = Date.now();
  let shown = false;
  while (true) {
    // While a page changes to the next one, nothing can be asked of it.
    const state = await run(STATE).catch(() => null);
    if (window.isDestroyed()) return false;
    if (state && !state.check) {
      if (shown) window.hide();
      return true;
    }
    const waited = Date.now() - started;
    if (waited > CHECK_ALONE_MS && !shown) {
      if (!mayShow) return false;
      shown = true;
      window.on("page-title-updated", (event) => event.preventDefault());
      window.setTitle("Pass this site's check, and grabberX goes on");
      window.show();
    }
    if (waited > CHECK_PERSON_MS) return false;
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
    await run("window.scrollBy(0, innerHeight * 0.9)");
    await wait(450);
    const { height, at } = await run(STATE);
    const now = `${seen} ${height}`;
    still = at >= height - 4 && now === before ? still + 1 : 0;
    before = now;
  }
  await run(NOTE);
}

module.exports = { browse };
