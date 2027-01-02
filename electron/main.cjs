const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, nativeTheme, screen, session, shell, utilityProcess } = require("electron");
const lib = require("./lib.cjs");

const repoRoot = path.join(__dirname, "..");
/** What the installer put under `resources`, or where the same thing is in a run from source. */
const bundled = (packaged, ...source) => (app.isPackaged ? path.join(process.resourcesPath, ...packaged) : path.join(repoRoot, ...source));
// State and settings live here, never in the install folder, so an update or uninstall cannot touch them.
const home = process.env.GATHER_HOME || path.join(app.getPath("appData"), "gather");
app.setPath("userData", path.join(home, "electron"));

// Packaged, the server is one archive (scripts/after-pack.cjs); from source it is the build's folder.
const serverDir = bundled(["server.asar"], "apps", "desktop", ".next", "standalone");
const seedGalleryDlPath = process.env.GATHER_GALLERY_DL_SEED || bundled(["gallery-dl", "gallery-dl.exe"], "build", "gallery-dl", "gallery-dl.exe");
const galleryDlPath = process.env.GATHER_GALLERY_DL || path.join(home, "bin", "gallery-dl.exe");
// ffmpeg ships inside the installer, so offline video copies and video thumbnails work with nothing else installed.
const ffmpegPath = process.env.GATHER_FFMPEG || bundled(["ffmpeg", "ffmpeg.exe"], "build", "ffmpeg", "ffmpeg.exe");
const smoothPath = process.env.GATHER_SMOOTH || bundled(["smooth"], "build", "svpflow", "bin");
const lsfgPath = process.env.GATHER_LSFG || bundled(["lsfg"], "build", "lsfg", "bin");
const rifePath = process.env.GATHER_RIFE || bundled(["rife"], "build", "neural", "bin");
const similarPath = process.env.GATHER_SIMILAR || bundled(["similar"], "build", "similar");
const extractorsPath = process.env.GATHER_EXTRACTORS || bundled(["extractors"], "scripts", "extractors");
const iconPath = path.join(__dirname, "icon.png");

const SHUTDOWN_GRACE_MS = 10000;
const SERVER_START_ATTEMPTS = 3;
// The same port every launch: localStorage (look, theme, view choices) belongs to the origin, port included.
const APP_PORT = 47821;
// grabberX lives in the tray for days; a check at start alone would miss every release after it.
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
// A downloaded update that had to wait (the user was busy) is looked at again this often.
const UPDATE_RETRY_MS = 5 * 60 * 1000;
// The installer restarts grabberX; a marker this fresh means "come back in the tray, not as a window".
const START_HIDDEN_MS = 10 * 60 * 1000;
const INSTALL_STUCK_MS = 30 * 1000;
const SCREEN_SETTLE_MS = 400;
const bootedAt = Date.now();
/**
 * Sent on every request from the window (`x-gather-local`), and to the server as GATHER_LOCAL_KEY: the server answers
 * nothing without it, so another program or Windows user on this PC can't drive it over loopback. New each launch.
 */
// The packaged smoke test (scripts/smoke-packaged.mjs) gives its own, so it can ask the server for pages.
const localKey = (process.env.GATHER_SMOKE && process.env.GATHER_LOCAL_KEY) || randomBytes(32).toString("base64url");
/** The only web permissions the app's pages use: copying a command, and a video's full screen. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);
// Next puts inline scripts and styles on its pages, so those stay; scripts from anywhere else, plugins, framing, a
// changed <base> and forms posting away are refused, which takes most of the sting out of any script injected later.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

let log;
let win = null;
let tray = null;
let server = null;
let serverExited = false;
let origin = null;
let quitting = false;
let updater = null;
let updateState = { state: "idle" };
/** Set when the tray asked for the check, so its result comes back as a balloon. */
let trayCheckPending = false;
let updateNoticeVersion = "";
/** Windows drops a notification whose object is garbage-collected before it is clicked, so the last of each is kept. */
const notices = new Map();

function pageHtml(title, body) {
  const background = windowBackground();
  const ink = background === "#1c1c1e" ? "#f5f5f7" : "#1d1d1f";
  const html = `<!doctype html><meta charset="utf-8"><title>grabberX</title>
<body style="font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:${background};color:${ink}">
<main style="max-width:34rem;padding:2rem"><h1 style="font-size:1.25rem;margin:0 0 .75rem">${lib.escapeHtml(title)}</h1>${body}</main></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/** `body` is markup: what comes from elsewhere goes into it through `lib.escapeHtml`. Another navigation replacing the page rejects the load, which is nothing to report. */
async function showPage(title, body) {
  if (win && !win.isDestroyed()) await win.loadURL(pageHtml(title, body)).catch(() => {});
}

const SPLASH_BAR = `<style>.bar{width:12rem;height:2px;overflow:hidden;background:rgb(128 128 128/.25)}
.bar::after{content:"";display:block;width:40%;height:100%;background:currentColor;animation:go 1s ease-in-out infinite}
@keyframes go{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
@media (prefers-reduced-motion:reduce){.bar::after{animation:none}}</style><div class="bar"></div>`;

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

const readSettings = () => readJson(path.join(home, "settings.json"), {});
const themeFile = () => path.join(app.getPath("userData"), "theme.txt");
const updateAttemptFile = () => path.join(app.getPath("userData"), "update-attempt.json");
const startHiddenFile = () => path.join(app.getPath("userData"), "start-hidden");

/** True once after an update that was installed while grabberX sat in the tray. */
function consumeStartHidden() {
  try {
    const age = Date.now() - fs.statSync(startHiddenFile()).mtimeMs;
    fs.rmSync(startHiddenFile(), { force: true });
    return age < START_HIDDEN_MS;
  } catch {
    return false;
  }
}

/** The page's last theme, so the window never flashes light before a dark page loads. */
function windowBackground() {
  let theme = "";
  try {
    theme = fs.readFileSync(themeFile(), "utf8").trim();
  } catch {
    /* first run */
  }
  const dark = theme === "dark" || (theme !== "light" && nativeTheme.shouldUseDarkColors);
  return backgroundOf(dark);
}

const backgroundOf = (dark) => (dark ? "#1c1c1e" : "#f7f7f9");

/** Only a media file inside the library folder, whatever the page asks for. Checks realpath against symlinks. */
function libraryMediaPath(filePath) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) return null;
  if (!/\.(jpe?g|png|webp|gif|mp4|webm|mov|m4v)$/i.test(filePath)) return null;
  const settings = readSettings();
  const rootDir = typeof settings.mediaRoot === "string" ? settings.mediaRoot : process.env.GATHER_MEDIA_ROOT;
  if (!rootDir) return null;
  const target = path.resolve(filePath);
  const root = path.resolve(rootDir);
  if (!isInside(root, target)) return null;
  try {
    return isInside(fs.realpathSync(root), fs.realpathSync(target)) ? target : null;
  } catch {
    return null;
  }
}

function isInside(root, target) {
  const inside = path.relative(root, target);
  return inside !== "" && !inside.startsWith("..") && !path.isAbsolute(inside);
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const windowShown = () => Boolean(win && !win.isDestroyed() && win.isVisible());

// The screen the window is on, which on a PC with two is not always the main one.
function windowScreenRate() {
  return win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).displayFrequency || null : null;
}

/** Tells the page when a drag, a snap or a display change leaves the window on a screen with another rate. */
function watchScreenRate() {
  const watched = win;
  let told = windowScreenRate();
  let timer = null;
  const check = () => {
    // A window dragged along the border between two screens would otherwise flip back and forth.
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (watched.isDestroyed()) return;
      const rate = windowScreenRate();
      if (rate === null || rate === told) return;
      told = rate;
      watched.webContents.send("gather:screen-rate", rate);
    }, SCREEN_SETTLE_MS);
  };
  watched.on("move", check);
  watched.on("resize", check);
  const changes = ["display-added", "display-removed", "display-metrics-changed"];
  for (const event of changes) screen.on(event, check);
  watched.once("closed", () => {
    clearTimeout(timer);
    for (const event of changes) screen.off(event, check);
  });
}

function notify(kind, body, onClick) {
  const notice = new Notification({ title: "grabberX", body, icon: iconPath });
  notice.on("click", () => {
    showWindow();
    onClick();
  });
  notice.show();
  notices.set(kind, notice);
}

/** What ended, as the server described it. Clicking opens History. */
function showEndedNotice(kind, body) {
  if (!Notification.isSupported()) return;
  notify(kind, body, () => {
    if (win && origin) void win.loadURL(`${origin}/history`);
  });
}

/** How far the user's own downloads are, on the taskbar. */
function showQueueProgress(value) {
  if (win && !win.isDestroyed()) win.setProgressBar(value);
}

const reading = new Map();
/** One window at a time: two sites' checks at once would leave a person guessing which is which. */
let readingLine = Promise.resolve();

function readForServer({ id, url }, child) {
  const abort = new AbortController();
  reading.set(id, abort);
  readingLine = readingLine.then(async () => {
    const answer = abort.signal.aborted
      ? { problem: "closed" }
      : await require("./browse.cjs").browse({ url }, { signal: abort.signal }).catch((error) => ({ problem: "failed", detail: String(error) }));
    reading.delete(id);
    if (child === server && !serverExited) child.postMessage({ kind: "browsed", id, ...answer });
  });
}

function handleServerMessage(message) {
  const request = lib.parseBrowseMessage(message);
  if (request?.kind === "browse") return readForServer(request, server);
  if (request) return reading.get(request.id)?.abort();
  const event = lib.parseServerMessage(message);
  if (!event) return;
  if (event.kind === "queue-progress") return showQueueProgress(event.value);
  if (event.kind === "scheduled-pass") {
    log.line(`automatic updates: ${event.body}`);
    showEndedNotice("scheduled", event.body);
  } else if (!win || win.isDestroyed() || !win.isFocused()) {
    // In front, the window shows it itself.
    showEndedNotice("queue", event.body);
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: windowBackground(),
    title: "grabberX",
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const updatedHidden = consumeStartHidden();
  const atLogin = lib.startedAtLogin(process.argv);
  const startHidden = updatedHidden || atLogin;
  if (startHidden) log.line(`${updatedHidden ? "updated while in the tray" : "started by Windows at sign-in"}; starting hidden`);
  win.once("ready-to-show", () => {
    // The packaged smoke test only asks the server, so it opens no window on the machine that runs it.
    if (!startHidden && process.env.GATHER_SMOKE !== "1") win.show();
  });
  win.on("close", async (event) => {
    if (quitting) return;
    event.preventDefault();
    // Without a tray (the server never started) there is nothing to hide into.
    if (tray && lib.closesToTray(readSettings())) {
      win.hide();
      log.line("window closed; the app keeps running in the tray");
      void maybeAutoInstall();
      return;
    }
    if (await confirmQuit()) app.quit();
  });
  win.on("closed", () => {
    win = null;
  });
  watchScreenRate();
}

/** The key on the window's requests to the server, the permissions its pages get, and their content security policy. */
function guardSession() {
  const own = (url) => Boolean(origin) && lib.isOwnOrigin(url, origin);
  const web = session.defaultSession;
  web.webRequest.onBeforeSendHeaders((details, callback) => {
    if (own(details.url)) details.requestHeaders["x-gather-local"] = localKey;
    callback({ requestHeaders: details.requestHeaders });
  });
  web.webRequest.onHeadersReceived((details, callback) => {
    if (!own(details.url) || (details.resourceType !== "mainFrame" && details.resourceType !== "subFrame")) return callback({});
    callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [CONTENT_SECURITY_POLICY] } });
  });
  web.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(ALLOWED_PERMISSIONS.has(permission) && own(details?.requestingUrl ?? ""));
  });
  web.setPermissionCheckHandler((_contents, permission, requestingOrigin) => ALLOWED_PERMISSIONS.has(permission) && own(requestingOrigin));
}

function guardNavigation() {
  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (lib.isOwnOrigin(url, origin) || url.startsWith("data:")) return;
    event.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
}

function startServerProcess(port) {
  const env = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    GATHER_PACKAGED: "1",
    GATHER_PORT: String(port),
    GATHER_LOCAL_KEY: localKey,
    GATHER_HOME: home,
    GATHER_MEDIA_ROOT: process.env.GATHER_MEDIA_ROOT || path.join(app.getPath("pictures"), "grabberX"),
    GATHER_GALLERY_DL: galleryDlPath,
    ...(fs.existsSync(ffmpegPath) ? { GATHER_FFMPEG: ffmpegPath } : {}),
    ...(fs.existsSync(smoothPath) ? { GATHER_SMOOTH: smoothPath } : {}),
    ...(fs.existsSync(lsfgPath) ? { GATHER_LSFG: lsfgPath } : {}),
    ...(fs.existsSync(rifePath) ? { GATHER_RIFE: rifePath } : {}),
    ...(fs.existsSync(similarPath) ? { GATHER_SIMILAR: similarPath } : {}),
    ...(fs.existsSync(extractorsPath) ? { GATHER_EXTRACTORS: extractorsPath } : {}),
    GATHER_APP_VERSION: app.getVersion(),
    GATHER_APP_DIR: app.isPackaged ? path.dirname(process.execPath) : repoRoot,
    // Thumbnails, image headers and file reads all share libuv's pool; the default 4 lets a big folder starve page loads.
    UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || "16",
    // V8 keeps the compiled server here, so later starts skip compiling it. Node drops stale entries itself.
    NODE_COMPILE_CACHE: path.join(app.getPath("userData"), "compile-cache"),
  };
  delete env.ELECTRON_RUN_AS_NODE;

  serverExited = false;
  const child = utilityProcess.fork(path.join(serverDir, "boot.cjs"), [], {
    env,
    // No process can start inside an archive.
    cwd: app.isPackaged ? process.resourcesPath : serverDir,
    stdio: "pipe",
    serviceName: "gather-server",
  });
  child.stdout?.on("data", (chunk) => log.write(chunk.toString()));
  child.stderr?.on("data", (chunk) => log.write(chunk.toString()));
  child.on("message", handleServerMessage);
  child.on("exit", (code) => {
    log.line(`server exited with code ${code}`);
    // A server given up on can exit after the next one has started, which must not count as that one's exit.
    if (child !== server) return;
    serverExited = true;
    if (!quitting && origin) {
      void showPage("grabberX stopped", `<p>The local server exited unexpectedly (code ${lib.escapeHtml(code)}).</p><p>Close and reopen grabberX. Details are in <code>${lib.escapeHtml(log.file)}</code>.</p>`);
    }
  });
  return child;
}

async function startServer() {
  let lastError;
  for (let attempt = 1; attempt <= SERVER_START_ATTEMPTS; attempt += 1) {
    const port = await lib.findFreePort(attempt === 1 ? APP_PORT : 0);
    log.line(`starting the server on port ${port} (attempt ${attempt})`);
    const forkedAt = Date.now();
    server = startServerProcess(port);
    try {
      await lib.waitForHealth(`http://127.0.0.1:${port}`, { shouldGiveUp: () => serverExited });
      origin = `http://127.0.0.1:${port}`;
      log.line(`server ready in ${Date.now() - forkedAt} ms`);
      return;
    } catch (error) {
      lastError = error;
      log.line(`the server did not come up: ${error.message}`);
      if (!serverExited) server.kill();
    }
  }
  throw lastError;
}

function stopServer() {
  return new Promise((resolve) => {
    if (!server || serverExited) return resolve();
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      log.line("the server did not stop in time; killing it");
      server.kill();
      done();
    }, SHUTDOWN_GRACE_MS);
    server.once("exit", done);
    server.on("message", (message) => {
      if (message === "shutdown-done") log.line("the server stopped its runs and is exiting");
    });
    server.postMessage("shutdown");
  });
}

async function confirmQuit() {
  const active = origin ? await lib.activeRuns(origin) : 0;
  if (active === 0) return true;
  const { response } = await dialog.showMessageBox({
    type: "warning",
    buttons: ["Stop downloads and quit", "Keep running"],
    defaultId: 1,
    cancelId: 1,
    title: "grabberX",
    message:
      active === null
        ? "grabberX didn't answer, so downloads may still be running."
        : `${active} download${active === 1 ? " is" : "s are"} still running.`,
    detail: "Quitting stops them. Files already saved are kept, and the next run continues where it left off.",
  });
  return response === 0;
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip("grabberX");
  refreshTrayMenu();
  tray.on("click", showWindow);
}

function refreshTrayMenu() {
  if (!tray) return;
  const updateItem =
    updateState.state === "ready"
      ? { label: `Restart to update to ${updateState.version}`, click: () => void installUpdate() }
      : {
          label: updateState.state === "downloading" ? `Downloading update… ${updateState.percent}%` : "Check for updates",
          enabled: updater !== null && updateState.state !== "checking" && updateState.state !== "downloading",
          click: () => {
            trayCheckPending = true;
            checkForUpdates();
          },
        };
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open grabberX", click: showWindow },
      updateItem,
      { type: "separator" },
      {
        label: "Quit",
        click: async () => {
          if (await confirmQuit()) app.quit();
        },
      },
    ]),
  );
}

function setUpdateState(next) {
  if (next === updateState) return;
  const changedState = next.state !== updateState.state;
  updateState = next;
  if (win && !win.isDestroyed()) win.webContents.send("gather:update-state", updateState);
  if (changedState) refreshTrayMenu();
  if (trayCheckPending && ["current", "downloading", "error"].includes(next.state)) {
    trayCheckPending = false;
    const content =
      next.state === "current"
        ? `grabberX ${app.getVersion()} is up to date.`
        : next.state === "downloading"
          ? `grabberX ${next.version} is downloading. It installs once grabberX is in the tray with nothing downloading.`
          : `Couldn't check for updates: ${next.message}`;
    tray?.displayBalloon?.({ title: "grabberX", content });
  }
}

function checkForUpdates() {
  if (!updater) return updateState;
  if (updateState.state === "checking" || updateState.state === "downloading" || updateState.state === "ready") {
    return updateState;
  }
  setUpdateState({ state: "checking" });
  // Failures arrive through the "error" event as well; this catch only keeps the rejection handled.
  updater.checkForUpdates().catch((error) => {
    log.line(`update check failed: ${error.message}`);
    setUpdateState(lib.nextUpdateState(updateState, "error", error));
  });
  return updateState;
}

/**
 * Installs the downloaded update: stops the server's runs, then runs the installer silently and restarts gather.
 * `automatic` skips the "downloads are still running" question (the caller already checked there are none);
 * `hidden` brings grabberX back in the tray.
 */
async function installUpdate({ automatic = false, hidden = false } = {}) {
  if (!updater || updateState.state !== "ready" || quitting) return false;
  if (!automatic && !(await confirmQuit())) return false;
  const { version } = updateState;
  log.line(`restarting to install ${version} (${automatic ? (hidden ? "automatic, in the tray" : "automatic, at start") : "asked"})`);
  try {
    fs.writeFileSync(updateAttemptFile(), JSON.stringify({ version, at: new Date().toISOString() }));
    if (hidden) fs.writeFileSync(startHiddenFile(), version);
  } catch (error) {
    log.line(`could not record the update attempt: ${error.message}`);
  }
  quitting = true;
  if (windowShown()) await showPage(`Updating grabberX to ${version}…`, "<p>grabberX restarts by itself in a moment.</p>");
  await stopServer();
  try {
    updater.quitAndInstall(true, true);
  } catch (error) {
    await recoverFromInstall(version, error);
    return false;
  }
  // A successful install quits grabberX long before this fires; still running means the installer never started.
  setTimeout(() => void recoverFromInstall(version), INSTALL_STUCK_MS);
  return true;
}

/** Puts grabberX back the way it was when the installer did not start: server running, window on the app, tray working. */
async function recoverFromInstall(version, error) {
  if (!quitting) return;
  log.line(`the installer for ${version} did not start${error ? ` (${error.message})` : ""}; starting grabberX again`);
  try {
    fs.rmSync(startHiddenFile(), { force: true });
  } catch {
    /* only a startup hint */
  }
  quitting = false;
  try {
    await startServer();
    if (win && !win.isDestroyed()) await win.loadURL(origin);
  } catch (startError) {
    log.line(`could not start again: ${startError.message}`);
    await showPage("grabberX couldn't start", `<p>${lib.escapeHtml(startError.message)}</p><p>Close and reopen grabberX.</p>`);
    return;
  }
  // The attempt file now blocks another silent try for a while, so this asks the user instead.
  updateNoticeVersion = "";
  showUpdateNotice(version);
}

function showUpdateNotice(version) {
  if (updateNoticeVersion === version || !Notification.isSupported()) return;
  updateNoticeVersion = version;
  notify("update", `grabberX ${version} is ready. Click to restart and update.`, () => void installUpdate());
}

/** Installs a downloaded update when nobody is using grabberX; otherwise asks once with a notification. */
async function maybeAutoInstall() {
  if (updateState.state !== "ready" || quitting) return;
  const { version } = updateState;
  const activeRuns = origin ? await lib.activeRuns(origin) : 0;
  if (updateState.state !== "ready" || quitting) return;
  const decision = lib.autoInstallDecision({
    version,
    sinceBootMs: Date.now() - bootedAt,
    windowVisible: windowShown(),
    activeRuns,
    lastAttempt: readJson(updateAttemptFile(), null),
    now: Date.now(),
  });
  if (decision === "visible" || decision === "hidden") {
    await installUpdate({ automatic: true, hidden: decision === "hidden" });
    return;
  }
  if (decision === "blocked" && updateNoticeVersion !== version) {
    log.line(`installing ${version} was already tried and grabberX is still on ${app.getVersion()}; waiting for the user`);
  }
  showUpdateNotice(version);
}

function setupUpdater() {
  if (!app.isPackaged || process.env.GATHER_NO_UPDATE === "1") {
    updateState = { state: "unavailable" };
    return;
  }
  try {
    const { autoUpdater } = require("electron-updater");
    const note = (level) => (message) => log.line(`updater ${level}: ${message}`);
    autoUpdater.logger = { info: note("info"), warn: note("warn"), error: note("error"), debug() {} };
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.disableWebInstaller = true;
    const config = lib.updateConfigFile(process.resourcesPath, home);
    if (config) autoUpdater.updateConfigPath = config;
    for (const event of ["checking-for-update", "update-not-available", "update-available", "download-progress", "update-downloaded"]) {
      autoUpdater.on(event, (payload) => setUpdateState(lib.nextUpdateState(updateState, event, payload)));
    }
    autoUpdater.on("update-downloaded", () => void maybeAutoInstall());
    autoUpdater.on("error", (error) => {
      log.line(`updater error: ${error?.message ?? error}`);
      setUpdateState(lib.nextUpdateState(updateState, "error", error));
    });
    updater = autoUpdater;
    refreshTrayMenu();
    checkForUpdates();
    setInterval(checkForUpdates, UPDATE_CHECK_MS).unref();
    setInterval(() => void maybeAutoInstall(), UPDATE_RETRY_MS).unref();
  } catch (error) {
    updateState = { state: "unavailable" };
    log.line(`updater unavailable: ${error.message}`);
  }
}

/** Null where grabberX can't be started by Windows. */
function startsWithWindows() {
  if (!app.isPackaged || process.platform !== "win32") return null;
  return lib.startsWithWindows(app.getLoginItemSettings({ args: [lib.AT_LOGIN] }));
}

function registerIpc() {
  const fromApp = (event) => origin !== null && lib.isOwnOrigin(event.senderFrame?.url ?? "", origin);
  /** A request from any other page gets `refused` and nothing is done. */
  const handle = (channel, refused, run) => ipcMain.handle(`gather:${channel}`, (event, arg) => (fromApp(event) ? run(arg) : refused));
  const handleMediaFile = (channel, run) =>
    handle(channel, false, (filePath) => {
      const target = libraryMediaPath(filePath);
      return target ? run(target) : false;
    });

  handle("pick-folder", null, async (defaultPath) => {
    const result = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: typeof defaultPath === "string" && defaultPath ? defaultPath : undefined,
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
  handle("open-logs", undefined, async () => {
    await shell.openPath(path.dirname(log.file));
  });
  // Windows deletes a file with a path over 260 characters for good instead of recycling it. The server moves those.
  const SHELL_PATH_MAX = 240;
  handleMediaFile("trash-item", async (target) => {
    if (target.length > SHELL_PATH_MAX) return false;
    try {
      await shell.trashItem(target);
      return true;
    } catch (error) {
      log.line(`could not move a file to the Recycle Bin: ${error.message}`);
      return false;
    }
  });
  handleMediaFile("show-item", (target) => {
    shell.showItemInFolder(target);
    return true;
  });
  // openPath resolves to an error message, empty on success.
  handleMediaFile("open-item", async (target) => (await shell.openPath(target)) === "");
  handle("screen-rate", null, windowScreenRate);
  handle("update-state", null, () => updateState);
  handle("check-update", null, checkForUpdates);
  handle("install-update", false, () => installUpdate());
  // From source the program is Electron itself, which is nothing to start at sign-in.
  handle("starts-with-windows", null, startsWithWindows);
  handle("start-with-windows", null, (on) => {
    if (typeof on !== "boolean" || startsWithWindows() === null) return null;
    app.setLoginItemSettings(lib.loginItem(on));
    log.line(`start with Windows: ${on ? "on" : "off"}`);
    return startsWithWindows();
  });
  handle("set-theme", undefined, (theme) => {
    if (theme !== "light" && theme !== "dark") return;
    if (win) win.setBackgroundColor(backgroundOf(theme === "dark"));
    try {
      fs.writeFileSync(themeFile(), theme);
    } catch {
      /* only a startup color */
    }
  });
}

/** Writes what would otherwise vanish with a closed window into gather.log, without changing what happens next. */
function recordCrashes() {
  process.on("uncaughtExceptionMonitor", (error) => log.line(`main process error: ${error.stack ?? error}`));
  process.on("unhandledRejection", (reason) => log.line(`main process unhandled rejection: ${reason?.stack ?? reason}`));
  app.on("child-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") log.line(`${details.type} process gone: ${details.reason} (${details.exitCode})`);
  });
  app.on("web-contents-created", (_event, contents) => {
    contents.on("console-message", (event) => {
      if (event.level === "error") log.line(`page error: ${event.message.slice(0, 500)}`);
    });
  });
  let reloadedAt = 0;
  app.on("render-process-gone", (_event, contents, details) => {
    if (details.reason === "clean-exit") return;
    log.line(`window process gone: ${details.reason} (${details.exitCode})`);
    // One reload brings the window back; a page that crashes straight away again must not loop.
    if (quitting || !origin || Date.now() - reloadedAt < 60_000) return;
    reloadedAt = Date.now();
    void contents.loadURL(origin).catch(() => {});
  });
}

async function boot() {
  Menu.setApplicationMenu(null);
  log = lib.createLog(path.join(home, "logs"));
  recordCrashes();
  log.line(`grabberX ${app.getVersion()} starting (packaged=${app.isPackaged}, home=${home})`);

  registerIpc();
  guardSession();
  createWindow();
  void showPage("Starting grabberX…", SPLASH_BAR);

  // Before the server, which would hold the file open once a download runs.
  try {
    log.line(`gallery-dl seed: ${await lib.seedGalleryDl(seedGalleryDlPath, galleryDlPath, app.getVersion())} (${galleryDlPath})`);
  } catch (error) {
    // The one that is there goes on being used.
    log.line(`could not copy gallery-dl to ${galleryDlPath}: ${error.message}`);
  }

  try {
    await startServer();
  } catch (error) {
    log.line(`could not start: ${error.message}`);
    // Hidden there is no tray icon yet either, so nobody would ever see why.
    showWindow();
    await showPage("grabberX couldn't start", `<p>${lib.escapeHtml(error.message)}</p><p>Details are in <code>${lib.escapeHtml(log.file)}</code>.</p>`);
    return;
  }

  guardNavigation();
  createTray();
  setupUpdater();
  if (win) await win.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    // Windows started it at sign-in after the user already had.
    if (!lib.startedAtLogin(argv)) showWindow();
  });
  app.on("window-all-closed", () => {
    // Closing the last window quits through the "close" handler above; with a hidden window the tray keeps the app alive.
  });
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    if (!server || serverExited) return;
    event.preventDefault();
    stopServer().finally(() => app.quit());
  });
  app.whenReady().then(boot);
}
