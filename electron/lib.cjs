// Helpers for main.cjs that do not need Electron, so vitest can run them.
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

/**
 * `preferred` if it is free, otherwise any free loopback port. Another process could grab it before the server does,
 * so callers retry.
 */
function findFreePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", (error) => {
      if (preferred) findFreePort().then(resolve, reject);
      else reject(error);
    });
    server.listen(preferred, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: timeoutMs }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`HTTP ${response.statusCode}`));
        try {
          resolve(JSON.parse(body));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
  });
}

/** Polls /api/health until it answers. `shouldGiveUp` lets the caller stop early when the server process died. */
async function waitForHealth(baseUrl, { timeoutMs = 60000, intervalMs = 40, shouldGiveUp = () => false } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = new Error("not started");
  while (Date.now() < deadline) {
    if (shouldGiveUp()) throw new Error("The server stopped before it was ready.");
    try {
      return await getJson(`${baseUrl}/api/health`, 2000);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`The server did not answer within ${Math.round(timeoutMs / 1000)}s (${lastError.message}).`);
}

/** The number of running downloads, or null when the server did not answer (busy or down), which means "unknown". */
async function activeRuns(baseUrl) {
  try {
    const health = await getJson(`${baseUrl}/api/health`, 2000);
    return Number(health.activeRuns) || 0;
  } catch {
    return null;
  }
}

/** Appends to `<dir>/gather.log` and keeps one older file, so logs never grow without bound. */
function createLog(dir, maxBytes = 1024 * 1024) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "gather.log");
  const size = () => {
    try {
      return fs.statSync(file).size;
    } catch {
      return 0; // no log yet
    }
  };
  const rotate = () => {
    if (size() < maxBytes) return;
    try {
      fs.renameSync(file, path.join(dir, "gather.1.log"));
    } catch {
      /* held open elsewhere: keep appending */
    }
  };
  rotate();
  // Counted from what the file already holds, so a log carried over from the last start still rotates at the cap.
  let written = size();
  return {
    file,
    write(text) {
      try {
        fs.appendFileSync(file, text);
        written += Buffer.byteLength(text);
        if (written >= maxBytes) {
          written = 0;
          rotate();
        }
      } catch {
        /* logging must never take the app down */
      }
    },
    line(message) {
      this.write(`${new Date().toISOString()} [shell] ${message}\n`);
    },
  };
}

/** What `gallery-dl --version` prints, or null when it can't be asked. */
function galleryDlVersion(exe) {
  return new Promise((resolve) => {
    execFile(exe, ["--version"], { timeout: 20_000, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout.trim()));
  });
}

/** Whether version `a` came before `b`. A daily build ("1.33.0-dev:2026.12.26") comes before the release of its number. */
function isOlderGalleryDl(a, b) {
  const [left, right] = [a, b].map((version) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-dev:(\d{4})\.(\d{2})\.(\d{2}))?$/.exec(version ?? "");
    return match && [1, 2, 3].map((part) => Number(match[part])).concat(match[4] ? Number(match[4] + match[5] + match[6]) : Infinity);
  });
  if (!left || !right) return false;
  const at = left.findIndex((part, index) => part !== right[index]);
  return at !== -1 && left[at] < right[at];
}

/**
 * Copies the bundled gallery-dl next to the user's state on first run, and over an older copy there once for each
 * `release` of grabberX: sites change, and a copy nobody updated misses files without a word. One the user updated
 * further stays. `versionOf` is for tests.
 */
async function seedGalleryDl(seedPath, targetPath, release, versionOf = galleryDlVersion) {
  if (!fs.existsSync(seedPath)) return fs.existsSync(targetPath) ? "present" : "no-seed";
  const compared = `${targetPath}.seed`;
  const isNew = !fs.existsSync(targetPath);
  if (!isNew) {
    if (fs.existsSync(compared) && fs.readFileSync(compared, "utf8") === release) return "present";
    const [own, bundled] = await Promise.all([versionOf(targetPath), versionOf(seedPath)]);
    // One that didn't answer is asked again at the next start.
    if (!own || !bundled) return "present, version unknown";
    if (!isOlderGalleryDl(own, bundled)) {
      fs.writeFileSync(compared, release);
      return `present (${own})`;
    }
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  // Swapped in whole, so a copy that is cut off never stands in the place of one that works.
  fs.copyFileSync(seedPath, `${targetPath}.new`);
  fs.renameSync(`${targetPath}.new`, targetPath);
  fs.writeFileSync(compared, release);
  return isNew ? "copied" : "renewed";
}

/** True when `url` is on the app's own origin; everything else opens in the user's browser. */
function isOwnOrigin(url, origin) {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/**
 * A message the server sends up from the utility process: a finished scheduled pass, how far the user's own downloads
 * are, and that all of them ended. Anything else (a shutdown reply, a malformed payload) is ignored rather than shown.
 */
function parseServerMessage(message) {
  if (!message || typeof message !== "object") return null;
  if (message.kind === "queue-progress") {
    // Electron's own values: below 0 takes the bar away, and above 1 shows one that only moves.
    if (message.value === null) return { kind: "queue-progress", value: 2 };
    if (typeof message.value !== "number" || !Number.isFinite(message.value)) return null;
    return { kind: "queue-progress", value: message.value < 0 ? -1 : Math.min(1, message.value) };
  }
  if (message.kind !== "scheduled-pass" && message.kind !== "queue-ended") return null;
  const body = typeof message.body === "string" ? message.body.trim() : "";
  if (!body) return null;
  return { kind: message.kind, body: body.slice(0, 300) };
}

/** The server asks for a page to be read in a browser window, or to stop reading it. Only for an address on the web. */
function parseBrowseMessage(message) {
  if (!message || typeof message !== "object" || !Number.isInteger(message.id)) return null;
  if (message.kind === "browse-stop") return { kind: "browse-stop", id: message.id };
  if (message.kind !== "browse" || typeof message.url !== "string" || !/^https?:\/\//i.test(message.url)) return null;
  return { kind: "browse", id: message.id, url: message.url };
}

/** Closing the window hides grabberX in the tray unless the user turned that off in Settings. */
function closesToTray(settings) {
  return !(settings && typeof settings === "object" && settings.closeToTray === false);
}

/** Where the releases are. The same three values CI gives electron-builder, and the folder name it makes up itself. */
const RELEASES = ["provider: github", "owner: D9theCoder", "repo: grabberX", "updaterCacheDirName: grabberx-updater", ""].join("\n");

/**
 * The file electron-updater has to read, or null for the one that lies in the app. A build made on a PC has none, and
 * without it neither the check nor the download works.
 */
function updateConfigFile(resources, home) {
  if (fs.existsSync(path.join(resources, "app-update.yml"))) return null;
  const file = path.join(home, "app-update.yml");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, RELEASES);
  return file;
}

/** Why a check failed, in words that say what to do. What Windows or Chromium said is in the log. */
function updateProblem(error) {
  const said = String(error?.message ?? error ?? "").split(/\r?\n/)[0].slice(0, 200);
  if (/ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|PROXY)|ENOTFOUND|EAI_AGAIN/.test(said)) {
    return "this PC is offline. Connect to the internet and try again.";
  }
  if (/ERR_(CONNECTION|TIMED_OUT)|ETIMEDOUT|ECONNRE|HttpError|\b(403|404|429|5\d\d)\b/.test(said)) {
    return "GitHub didn't answer. Try again in a few minutes.";
  }
  if (/^E(NOENT|ACCES|PERM|BUSY)\b/.test(said)) return "a file of the updater can't be read. Install grabberX again from GitHub.";
  return said || "unknown error";
}

/**
 * The updater's state as the page and the tray show it, from one electron-updater event.
 * States: idle, checking, current, downloading, ready, error, unavailable.
 */
function nextUpdateState(previous, event, payload) {
  const now = new Date().toISOString();
  switch (event) {
    case "checking-for-update":
      // A check while a download runs or waits must not hide it.
      return previous.state === "downloading" || previous.state === "ready" ? previous : { state: "checking" };
    case "update-not-available":
      return { state: "current", checkedAt: now };
    case "update-available":
      return { state: "downloading", version: String(payload?.version ?? ""), percent: 0 };
    case "download-progress": {
      const percent = Math.max(0, Math.min(100, Math.floor(Number(payload?.percent) || 0)));
      if (previous.state === "downloading" && previous.percent === percent) return previous;
      return { state: "downloading", version: previous.version ?? "", percent };
    }
    case "update-downloaded":
      return { state: "ready", version: String(payload?.version ?? previous.version ?? "") };
    case "error": {
      if (previous.state === "ready") return previous;
      return { state: "error", message: updateProblem(payload), checkedAt: now };
    }
    default:
      return previous;
  }
}

/** How long after launch a downloaded update still counts as "found at start". */
const STARTUP_INSTALL_MS = 2 * 60 * 1000;
/** A failed silent install must not turn every launch into another install. */
const RETRY_INSTALL_MS = 6 * 60 * 60 * 1000;

/**
 * Whether to install a downloaded update now, without the user pressing anything.
 * - "visible": right after launch, before the user has started any work, restart into the new version.
 * - "hidden": the window is hidden in the tray, so restart quietly and stay in the tray.
 * - "wait": the user is using the app or a download runs; ask with a notification instead.
 * - "blocked": the same version was already tried recently, so the silent install failed; ask instead.
 */
function autoInstallDecision({ version, sinceBootMs, windowVisible, activeRuns, lastAttempt, now }) {
  // A server too busy to answer may be running downloads; installing would kill them.
  if (activeRuns === null || activeRuns > 0) return "wait";
  if (lastAttempt && lastAttempt.version === version && now - Date.parse(lastAttempt.at) < RETRY_INSTALL_MS) {
    return "blocked";
  }
  if (!windowVisible) return "hidden";
  if (sinceBootMs < STARTUP_INSTALL_MS) return "visible";
  return "wait";
}

/** On the command line Windows starts grabberX with at sign-in, so it comes up in the tray and not as a window. */
const AT_LOGIN = "--at-login";
const startedAtLogin = (argv) => Array.isArray(argv) && argv.includes(AT_LOGIN);

/** What to tell Windows. `enabled` also undoes a "Disabled" from Task Manager; the uninstaller knows the name. */
const loginItem = (on) => ({ openAtLogin: on, enabled: on, name: "grabberX", args: [AT_LOGIN] });

/**
 * Windows' own answer, which counts what was switched off in Task Manager. Not `openAtLogin`: Electron looks for that
 * under its default name only, never under the one given here.
 */
const startsWithWindows = (settings) => (settings?.launchItems ?? []).some((item) => item.name === "grabberX" && item.enabled);

/** Shorthand, octal, or hex IPv4 forms (e.g. `127.1`, `0177.0.0.1`, `0x7f000001`) rejected by strict parsers but accepted by OS resolvers. */
const NUMERIC_HOST = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/;

/** This PC or its own network, by address or by name. A page from the web has no business there. */
function isLocalHost(host) {
  const name = String(host ?? "").trim().replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();
  if (!name) return false;
  if (net.isIPv4(name)) return LOCAL.check(name, "ipv4");
  if (net.isIPv6(name)) return LOCAL.check(name, "ipv6");
  if (NUMERIC_HOST.test(name)) return true;
  return !name.includes(".") || /\.(local|localhost|internal|lan|home)$/.test(name);
}

/** A web address as a URL, or null for anything else a page can hold. */
function webAddress(address) {
  const url = typeof address === "string" && URL.canParse(address) ? new URL(address) : null;
  return url && /^(https?|wss?):$/.test(url.protocol) ? url : null;
}

/** Whether a page may ask for this. Only the network and the disk are held back: a `data:` or `blob:` address reaches nobody. */
function mayAsk(address, allowed) {
  const url = webAddress(address);
  if (url === null) return !/^\s*file:/i.test(address);
  return !isLocalHost(url.hostname) || allowed.has(url.hostname);
}

/** The page after this one, when the page names one of its own site. */
function nextPageOf({ url, next }) {
  const [here, there] = [webAddress(url), webAddress(next)];
  return here && there && here.host === there.host ? next : null;
}

/** Counts who uses each name. One is in the set for as long as anybody does. */
class SharedNames {
  #users = new Map();
  /** Returns how to let go of it, which counts once. */
  hold(name) {
    this.#users.set(name, (this.#users.get(name) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const left = this.#users.get(name) - 1;
      if (left > 0) this.#users.set(name, left);
      else this.#users.delete(name);
    };
  }
  has(name) {
    return this.#users.has(name);
  }
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Text from elsewhere (an error, a path) for a page the shell writes itself. */
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (sign) => ENTITIES[sign]);

const LOCAL = new net.BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16]]) {
  LOCAL.addSubnet(address, bits, "ipv4");
}
LOCAL.addAddress("::", "ipv6");
LOCAL.addAddress("::1", "ipv6");
LOCAL.addSubnet("fc00::", 7, "ipv6");
LOCAL.addSubnet("fe80::", 10, "ipv6");
LOCAL.addSubnet("ff00::", 8, "ipv6");
LOCAL.addSubnet("2001::", 32, "ipv6");
LOCAL.addSubnet("2002::", 16, "ipv6");
LOCAL.addSubnet("64:ff9b::", 96, "ipv6");

module.exports = {
  escapeHtml,
  mayAsk,
  nextPageOf,
  SharedNames,
  webAddress,
  isLocalHost,
  parseBrowseMessage,
  AT_LOGIN,
  loginItem,
  startedAtLogin,
  startsWithWindows,
  autoInstallDecision,
  closesToTray,
  nextUpdateState,
  updateConfigFile,
  findFreePort,
  waitForHealth,
  activeRuns,
  createLog,
  seedGalleryDl,
  isOlderGalleryDl,
  isOwnOrigin,
  parseServerMessage,
};
