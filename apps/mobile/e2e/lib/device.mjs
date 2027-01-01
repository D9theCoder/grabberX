// The Android device under test, driven through adb: its screen as a tree of nodes and as pixels, fingers, frame
// timing and the log.
import { execFile, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sharp = createRequire(new URL("../../../desktop/package.json", import.meta.url))("sharp");
export const TEST_PACKAGE = "com.grabberx.mobile.test";
export const PACKAGE = process.env.GRABBERX_VARIANT === "test" ? TEST_PACKAGE : "com.grabberx.mobile";
/** An emulator without a graphics card (E2E_SLOW) can take ten seconds over a screen, so every wait there may last longer. */
const PATIENCE = process.env.E2E_SLOW === "1" ? 3 : 1;
const FILM_WIDTH = 540;
const IN_FRONT = `dumpsys window | grep mCurrentFocus | grep -q '${PACKAGE}/'`;
const NOT_IN_FRONT = "grabberX Test isn't in front, so the screen is left alone.";
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SDK = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");
const EXE = process.platform === "win32" ? ".exe" : "";
const ADB = join(SDK, "platform-tools", `adb${EXE}`);
const EMULATOR = join(SDK, "emulator", `emulator${EXE}`);

const adbRaw = async (args, options = {}) => (await run(ADB, args, { maxBuffer: 64 * 1024 * 1024, timeout: 180_000, ...options })).stdout;

/**
 * The attached emulator, or one started from the AVD in E2E_AVD (default "gx"). E2E_SERIAL picks another device, and
 * E2E_GPU how the emulator draws: "host" uses the PC's graphics card, "lavapipe" none. What the emulator says
 * goes to `emulatorLog`, because it can stop by itself.
 */
export async function findOrStartDevice(log, emulatorLog) {
  const attached = (await adbRaw(["devices"]))
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === "device")
    .map((parts) => parts[0]);
  const serial = process.env.E2E_SERIAL ?? attached.find((name) => name.startsWith("emulator-"));
  if (serial) {
    // The tests erase the app's data, which on a real phone is the pairing and every kept file.
    if (!serial.startsWith("emulator-") && PACKAGE !== TEST_PACKAGE && process.env.E2E_ALLOW_PHONE !== "1") {
      throw new Error(`${serial} is not an emulator. These tests erase the app's data; set E2E_ALLOW_PHONE=1 to run them on it anyway.`);
    }
    return new Device(serial, false);
  }
  const avd = process.env.E2E_AVD ?? "gx";
  log(`Starting the ${avd} emulator`);
  const window = process.env.E2E_WINDOW ? [] : ["-no-window"];
  const output = openSync(emulatorLog, "w");
  const child = spawn(EMULATOR, ["-avd", avd, "-port", "5554", "-gpu", process.env.E2E_GPU ?? "host", "-no-snapshot-save", "-no-boot-anim", "-no-audio", ...window], {
    detached: true,
    stdio: ["ignore", output, output],
  });
  closeSync(output);
  child.unref();
  return new Device("emulator-5554", true);
}

const entities = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const decode = (text) =>
  text.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/&(amp|lt|gt|quot|apos);/g, (entity) => entities[entity]);

function parseNodes(xml) {
  return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, attributes]) => {
    // A value holding a double quote is written between single quotes.
    const at = Object.fromEntries([...attributes.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)].map(([, key, double, single]) => [key, decode(double ?? single)]));
    const [left, top, right, bottom] = at.bounds.match(/-?\d+/g).map(Number);
    return {
      text: at.text,
      desc: at["content-desc"],
      checked: at.checked === "true",
      enabled: at.enabled === "true",
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    };
  });
}

/** Nodes whose text or description is `wanted`, or matches it. */
export function matching(nodes, wanted) {
  const test = wanted instanceof RegExp ? (value) => wanted.test(value) : (value) => value === wanted;
  return nodes.filter((node) => (node.desc && test(node.desc)) || (node.text && test(node.text)));
}

/**
 * Long-lived non-PTY `adb shell -T` process so repeated commands (tap, swipe, dumpsys, uiautomator) skip spawning a
 * fresh Windows `adb.exe` + socket handshake (~200 ms -> ~5 ms each). Commands run strictly sequentially via a queue.
 */
class PersistentShell {
  #serial;
  #proc = null;
  #buf = "";
  #seq = 0;
  #pending = null;
  #queue = Promise.resolve();

  constructor(serial) {
    this.#serial = serial;
  }

  #ensure() {
    if (this.#proc && this.#proc.exitCode === null && !this.#proc.killed && this.#proc.stdin.writable) return this.#proc;
    this.close();
    const proc = spawn(ADB, ["-s", this.#serial, "shell", "-T"], { stdio: ["pipe", "pipe", "pipe"] });
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      this.#buf += chunk;
      this.#flush();
    });
    const failAll = (reason) => {
      if (this.#proc === proc) this.#proc = null;
      this.#buf = "";
      if (this.#pending) {
        const cur = this.#pending;
        this.#pending = null;
        clearTimeout(cur.timer);
        cur.reject(new Error(reason));
      }
    };
    proc.on("error", (err) => failAll(err.message));
    proc.on("close", (code) => failAll(`adb shell exited (${code ?? "signal"})`));
    this.#proc = proc;
    return proc;
  }

  #flush() {
    const cur = this.#pending;
    if (!cur) return;
    const match = cur.pattern.exec(this.#buf);
    if (!match) return;
    const out = this.#buf.slice(0, match.index);
    this.#buf = this.#buf.slice(match.index + match[0].length);
    this.#pending = null;
    clearTimeout(cur.timer);
    const code = Number(match[1]);
    if (code !== 0) {
      cur.reject(new Error(`adb shell command failed (exit ${code}): ${out.trim().slice(0, 200)}`));
    } else {
      cur.resolve(out);
    }
  }

  run(command, timeoutMs = 180_000) {
    const job = () =>
      new Promise((resolve, reject) => {
        const proc = this.#ensure();
        const id = ++this.#seq;
        const marker = `__GX_END_${id}__`;
        const pattern = new RegExp(`\\r?\\n?${marker}:(\\d+)\\r?\\n`);
        const timer = setTimeout(() => {
          this.close();
          reject(new Error(`adb shell timed out after ${timeoutMs}ms: ${command.slice(0, 120)}`));
        }, timeoutMs);
        this.#pending = { pattern, resolve, reject, timer };
        proc.stdin.write(`{ ${command}\n}; printf '\\n${marker}:%d\\n' "$?"\n`);
      });
    const next = this.#queue.then(job, job);
    this.#queue = next.catch(() => {});
    return next;
  }

  close() {
    if (this.#proc) {
      const proc = this.#proc;
      this.#proc = null;
      try {
        proc.stdin.end("exit\n");
      } catch {
        /* ignore */
      }
      proc.kill();
    }
    this.#buf = "";
    if (this.#pending) {
      const cur = this.#pending;
      this.#pending = null;
      clearTimeout(cur.timer);
      cur.reject(new Error("adb shell closed"));
    }
  }
}

export class Device {
  #shell;
  #shellReady = false;

  constructor(serial, started) {
    this.serial = serial;
    /** Whether this run booted it, and so shuts it down. */
    this.started = started;
    this.#shell = new PersistentShell(serial);
  }

  adb(...args) {
    return adbRaw(["-s", this.serial, ...args]);
  }

  async shell(asked) {
    // Somebody's own phone keeps its settings, whatever a test would like.
    if (this.#isOwnPhone && /\bsettings put\b|\bcmd (connectivity|uimode)\b|\bsvc\b|\bwm (size|density) \w/.test(asked)) return "";
    const looksOrTouches = /\binput (tap|swipe|text|key(?!event KEYCODE_WAKEUP))|\buiautomator\b/.test(asked);
    const command = this.#isOwnPhone && looksOrTouches ? `if ${IN_FRONT}; then ${asked}\nelse echo "${NOT_IN_FRONT}"; false; fi` : asked;
    if (!this.#shellReady) return this.adb("shell", command);
    try {
      return await this.#shell.run(command);
    } catch (error) {
      // If adbd restarted or the pipe dropped, fall back to a one-shot call once so a transient break never flakes.
      if (error instanceof Error && /adb shell (exited|closed)/.test(error.message)) {
        return this.adb("shell", command);
      }
      throw error;
    }
  }

  /** On somebody's own phone nothing but the test app is ever touched, read or pictured. */
  async #onlyOurs() {
    if (this.#isOwnPhone && !(await this.inFront())) throw new Error(NOT_IN_FRONT);
  }

  async inFront() {
    return (await this.shell(`if ${IN_FRONT}; then echo yes; fi`)).trim() === "yes";
  }

  async locked() {
    return /isKeyguardShowing=true|mDreamingLockscreen=true/.test(await this.shell("dumpsys window | grep -E 'isKeyguardShowing|mDreamingLockscreen' || true"));
  }

  get #isOwnPhone() {
    return !this.serial.startsWith("emulator-") && PACKAGE === TEST_PACKAGE;
  }

  async ready() {
    await this.adb("wait-for-device");
    await this.until("the device to boot", async () => (await this.shell("getprop sys.boot_completed")).trim() === "1", 240_000);
    await this.until("the package manager", async () => (await this.shell("pm path android")).includes("package:"), 60_000);
    // Root is only for sending two fingers at once; without it the pinch checks are skipped.
    if (this.serial.startsWith("emulator-")) {
      this.#shell.close();
      await this.adb("root").catch(() => {});
      await this.adb("wait-for-device");
    }
    // adbd is now settled (and rooted on emulator): enable the persistent shell for all subsequent commands.
    this.#shellReady = true;
    // The phone is somebody's own: its settings stay as they are.
    if (this.#isOwnPhone) return this.#measure(await this.shell("input keyevent KEYCODE_WAKEUP; wm size; wm density"));
    // Wake, enable animations, and read screen geometry in one adb shell round-trip.
    const info = await this.shell(
      "input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; svc power stayon true; " +
        "settings put global window_animation_scale 1; " +
        "settings put global transition_animation_scale 1; " +
        "settings put global animator_duration_scale 1; " +
        // Or Google's keyboard covers the first field that is typed in with a page about writing with a pen.
        "settings put secure stylus_handwriting_enabled 0; settings put global stylus_handwriting_enabled 0; " +
        "wm size; wm density",
    );
    this.#measure(info);
  }

  /** From what `wm size; wm density` say. A size set by hand wins over the screen's own; both are lines of the answer. */
  #measure(info) {
    const [width, height] = [...info.matchAll(/(\d+)x(\d+)/g)].at(-1).slice(1).map(Number);
    this.width = width;
    this.height = height;
    this.density = Number(info.match(/density: (\d+)/g).at(-1).match(/\d+/)[0]) / 160;
  }

  /** Gives the screen `width` px with everything on it as large as it was, for fewer pixels to draw. Without `width` it is itself again. */
  async resize(width) {
    const share = width / this.width;
    const change = width
      ? `wm size ${width}x${Math.round(this.height * share)}; wm density ${Math.round(this.density * 160 * share)}`
      : "wm size reset; wm density reset";
    this.#measure(await this.shell(`${change}; wm size; wm density`));
  }

  /** Dark or light for the whole phone, as its settings would: "yes", "no", or "auto" to go back to what it was. */
  nightMode(mode) {
    return this.shell(`cmd uimode night ${mode}`);
  }

  async until(what, check, timeout = 20_000, every = 250) {
    const end = Date.now() + timeout * PATIENCE;
    for (;;) {
      const result = await check().catch(() => false);
      if (result) return result;
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
      await sleep(every);
    }
  }

  /** Everything on screen. uiautomator gives up while something keeps moving, so it is asked again. */
  async nodes() {
    let last = "";
    for (let attempt = 0; attempt < 8; attempt++) {
      // Runs inside the persistent shell (zero adb.exe spawns per UI dump).
      last = await this.shell("rm -f /sdcard/gx-ui.xml && uiautomator dump /sdcard/gx-ui.xml >/dev/null 2>&1 && cat /sdcard/gx-ui.xml").catch(
        (error) => error.message,
      );
      const xmlStart = last.indexOf("<hierarchy");
      if (xmlStart !== -1 && last.includes("</hierarchy>")) return parseNodes(last.slice(xmlStart));
      await sleep(250);
    }
    throw new Error(`The screen couldn't be read: ${last.trim().slice(0, 200)}`);
  }

  async #waitForNodes(wanted, timeout = 20_000) {
    let seen = [];
    try {
      return await this.until(
        String(wanted),
        async () => {
          seen = await this.nodes();
          const hit = matching(seen, wanted)[0];
          // A slow emulator's own launcher may stop answering, and its dialog covers the app.
          const stuck = !hit && seen.some((node) => / isn't responding$/.test(node.text)) && matching(seen, "Wait")[0];
          if (stuck) await this.tap(stuck.x, stuck.y);
          return hit ? { hit, nodes: seen } : false;
        },
        timeout,
        150,
      );
    } catch (error) {
      const on = [...new Set(seen.map((node) => node.desc || node.text).filter(Boolean))].slice(0, 25).join(" | ");
      throw new Error(`${error.message} On screen: ${on || "nothing readable"}`);
    }
  }

  /** The first node matching `wanted`, once there is one. */
  async waitFor(wanted, timeout = 20_000) {
    return (await this.#waitForNodes(wanted, timeout)).hit;
  }

  /** Taps the node matching `wanted`; of several, the lowest, which for a tab's name is the tab. */
  async tapOn(wanted, timeout) {
    // Reuse the nodes waitFor already fetched instead of running uiautomator a second time.
    const { nodes } = await this.#waitForNodes(wanted, timeout);
    const node = matching(nodes, wanted).sort((a, b) => b.y - a.y)[0];
    await this.tap(node.x, node.y);
    return node;
  }

  /** Opens Settings from the button at the top of a tab, on the section named by `section`. */
  async openSettings(section) {
    await this.tapOn("Settings");
    await this.waitFor(/^Back to /);
    if (section) await this.tapOn(section);
  }

  /** Scrolls down (or up) until `wanted` sits clear of the bars at both ends of the screen. */
  async scrollTo(wanted, { up = false, swipes = 14 } = {}) {
    let before;
    for (let i = 0; i <= swipes; i++) {
      const found = matching(await this.nodes(), wanted);
      const node = found.find(({ top, bottom }) => top > this.height * 0.1 && bottom < this.height * 0.86);
      if (node) return node;
      // At the end of the page nothing moves any more, and what is there lies clear of the bars.
      if (found[0] && found[0].top === before) return found[0];
      before = found[0]?.top;
      await this.drag(up ? -0.25 : 0.25);
    }
    throw new Error(`Scrolled ${swipes} times without finding ${wanted}.`);
  }

  /** Moves the content by a share of the screen, slowly enough that it stops where the finger does. Positive reads on. */
  async drag(share, ms = 500) {
    const from = Math.round(this.height * (0.5 + share / 2));
    const to = Math.round(this.height * (0.5 - share / 2));
    const x = Math.round(this.width * 0.5);
    await this.swipe(x, from, x, to, ms);
    await sleep(250);
  }

  tap(x, y) {
    return this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  swipe(x1, y1, x2, y2, ms = 300) {
    return this.shell(`input swipe ${[x1, y1, x2, y2].map(Math.round).join(" ")} ${ms}`);
  }

  back() {
    return this.shell("input keyevent 4");
  }

  type(text) {
    return this.shell(`input text '${text}'`);
  }

  async screenshot(file) {
    await this.#onlyOurs();
    // Raw screencap + host-side libvips PNG encoding is ~10-40x faster than emulator CPU zlib compression.
    let png = null;
    try {
      const raw = (await run(ADB, ["-s", this.serial, "exec-out", "screencap"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })).stdout;
      if (raw.length >= 16) {
        const w = raw.readUInt32LE(0);
        const h = raw.readUInt32LE(4);
        const fmt = raw.readUInt32LE(8);
        const bodyBytes = w * h * 4;
        const header = raw.length - bodyBytes;
        if ((fmt === 1 || fmt === 2) && (header === 12 || header === 16) && w > 0 && h > 0) {
          png = await sharp(raw.subarray(header), { raw: { width: w, height: h, channels: 4 } })
            .png({ compressionLevel: 1 })
            .toBuffer();
        }
      }
    } catch {
      png = null;
    }
    if (!png) {
      png = (await run(ADB, ["-s", this.serial, "exec-out", "screencap", "-p"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })).stdout;
    }
    await this.#onlyOurs();
    if (file) await writeFile(file, png);
    return png;
  }

  /** Until the screen looks the same twice in a row: an emulator without a graphics card takes seconds over a menu or a push. */
  async still(timeout = 12_000) {
    await this.#onlyOurs();
    const end = Date.now() + timeout;
    for (let before = null; Date.now() < end; ) {
      const { stdout } = await run(ADB, ["-s", this.serial, "exec-out", "screencap"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
      // The clock and the network speed in the phone's own status bar never rest.
      const below = stdout.subarray(Math.round(this.height * 0.05) * this.width * 4);
      if (before?.equals(below)) return;
      before = below;
      await sleep(350);
    }
  }

  /**
   * Whether Android left the app's window part of the way down. Its splash screen moves the window up by 20 dp as it goes, and on a slow
   * emulator that can stop halfway: everything then lies too low until the app starts again.
   */
  async lowered() {
    const { stdout } = await run(ADB, ["-s", this.serial, "exec-out", "screencap"], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
    const row = stdout.readUInt32LE(0) * 4;
    const pixels = stdout.length - stdout.readUInt32LE(0) * stdout.readUInt32LE(4) * 4;
    const black = (y) => {
      for (let at = pixels + y * row; at < pixels + (y + 1) * row; at += 4) if (stdout[at] + stdout[at + 1] + stdout[at + 2] > 0) return false;
      return true;
    };
    return black(0) && !black(Math.round(this.height * 0.03));
  }

  /** Whether it is still there. An emulator can stop by itself. */
  async here() {
    const devices = await adbRaw(["devices"], { timeout: 20_000 }).catch(() => "");
    return devices.split("\n").some((line) => /^(\S+)\s+device\b/.exec(line)?.[1] === this.serial);
  }

  async launch() {
    await this.shell(`am start -W -n ${PACKAGE}/.MainActivity`);
  }

  async relaunch() {
    await this.shell(`am force-stop ${PACKAGE} && am start -W -n ${PACKAGE}/.MainActivity`);
  }

  async pid() {
    return (await this.shell(`pidof ${PACKAGE} || true`)).trim();
  }

  async resetFrames() {
    await this.shell(`dumpsys gfxinfo ${PACKAGE} reset`);
  }

  /** What Android measured since the last reset, and the last 120 frames one by one. */
  async frames() {
    const text = await this.shell(`dumpsys gfxinfo ${PACKAGE} framestats`);
    const number = (pattern) => Number(pattern.exec(text)?.[1] ?? Number.NaN);
    const each = [];
    let columns = null;
    let inside = false;
    for (const line of text.split(/\r?\n/)) {
      if (line === "---PROFILEDATA---") {
        inside = !inside;
        columns = null;
      } else if (inside && !columns) {
        columns = line.split(",");
      } else if (inside) {
        const values = line.split(",");
        const ms = (name) => Number(values[columns.indexOf(name)]) / 1e6;
        each.push({ start: ms("IntendedVsync"), done: ms("FrameCompleted"), record: ms("SyncQueued") - ms("DrawStart"), sync: ms("IssueDrawCommandsStart") - ms("SyncStart") });
      }
    }
    return {
      frames: number(/Total frames rendered: (\d+)/),
      janky: number(/Janky frames: (\d+)/),
      jankyPercent: number(/Janky frames: \d+ \(([\d.]+)%\)/),
      p50: number(/50th percentile: (\d+)ms/),
      p90: number(/90th percentile: (\d+)ms/),
      p95: number(/95th percentile: (\d+)ms/),
      p99: number(/99th percentile: (\d+)ms/),
      each: each.filter((frame) => frame.done > 0).sort((a, b) => a.start - b.start),
      // Frame times are on the clock that stops while the device sleeps; /proc/uptime is on the one that doesn't.
      asleep: number(/Realtime: (\d+)/) - number(/Uptime: (\d+)/),
    };
  }

  /** Taps, and times the first frame drawn after it and the last one before the screen came to rest. */
  async tapAndTime(x, y) {
    await this.resetFrames();
    const uptime = Number((await this.shell(`cat /proc/uptime; input tap ${Math.round(x)} ${Math.round(y)}`)).trim().split(/\s+/)[0]) * 1000;
    await sleep(1500);
    const { each, asleep } = await this.frames();
    const tapped = uptime - asleep;
    const after = each.filter((frame) => frame.start >= tapped);
    if (after.length === 0) return null;
    let last = after[0];
    for (const frame of after.slice(1)) {
      if (frame.start - last.done > 120) break;
      last = frame;
    }
    return { first: after[0].done - tapped, settled: last.done - tapped };
  }

  /**
   * Films the screen while `action` goes on, 540 px wide, to `file` (MP4). Android writes a frame only when something changed.
   * The commands that `action` sends go through the other connection, so they don't wait for the film to end.
   */
  async film(file, action) {
    await this.#onlyOurs();
    const there = "/sdcard/gx-film.mp4";
    const size = `${FILM_WIDTH}x${Math.round((this.height * FILM_WIDTH) / this.width / 2) * 2}`;
    const filming = this.adb("shell", `screenrecord --size ${size} --bit-rate 16000000 --time-limit 120 ${there}`);
    filming.catch(() => {});
    await sleep(1500);
    try {
      await action();
    } finally {
      await this.shell("pkill -INT screenrecord || true");
      await filming.catch(() => {});
    }
    try {
      await this.#onlyOurs();
      await this.adb("pull", there, file);
    } finally {
      await this.shell(`rm -f ${there}`);
    }
  }

  /** How long the phone's animations last, against normal; 0 is its "Remove animations". An app reads it as it starts. */
  animations(scale) {
    return this.shell(["window_animation_scale", "transition_animation_scale", "animator_duration_scale"].map((name) => `settings put global ${name} ${scale}`).join("; "));
  }

  /** Taps one spot after another, `gap` seconds apart. Without root each takes most of a second to start. */
  async taps(spots, gap = 0.15) {
    const screen = await this.touchScreen();
    if (!screen) {
      for (const { x, y } of spots) await this.tap(x, y);
      return;
    }
    const lift = [this.#send(screen, 3, 47, 0), this.#send(screen, 3, 57, -1), this.#send(screen, 1, 330, 0), this.#send(screen, 0, 0, 0)];
    const lines = spots.flatMap(({ x, y }) => [...this.#fingerAt(screen, x, y, { first: true }), this.#send(screen, 1, 330, 1), this.#send(screen, 0, 0, 0), "sleep 0.06", ...lift, `sleep ${gap}`]);
    await this.shell(lines.join("; "));
  }

  async touchScreen() {
    if (this.touch !== undefined) return this.touch;
    const devices = (await this.shell("getevent -pl 2>/dev/null || true")).split(/add device \d+: /).slice(1);
    const screens = devices.filter((device) => device.includes("ABS_MT_POSITION_X"));
    const chosen = screens.find((device) => /multi_touch_1"/.test(device)) ?? screens[0];
    const max = (axis) => Number(new RegExp(`ABS_MT_POSITION_${axis}\\s*:.*?max (\\d+)`).exec(chosen)?.[1]);
    const root = (await this.shell("id -u")).trim() === "0";
    this.touch = chosen && root ? { path: chosen.split(/\s/)[0], maxX: max("X"), maxY: max("Y") } : null;
    return this.touch;
  }

  /**
   * Two fingers around (x, y), side by side or one above the other, moving from `from` pixels apart to `to`. False
   * without root.
   */
  async pinch(x, y, from, to, { vertical = false, steps = 16 } = {}) {
    const screen = await this.touchScreen();
    if (!screen) return false;
    const send = (type, code, value) => `sendevent ${screen.path} ${type} ${code} ${value}`;
    const [EV_SYN, EV_KEY, EV_ABS, BTN_TOUCH, SLOT, ID, POSITION_X, POSITION_Y, PRESSURE] = [0, 1, 3, 330, 47, 57, 53, 54, 58];
    const finger = (slot, from) => [
      send(EV_ABS, SLOT, slot),
      send(EV_ABS, POSITION_X, Math.round(((vertical ? x : x + from) / this.width) * screen.maxX)),
      send(EV_ABS, POSITION_Y, Math.round(((vertical ? y + from : y) / this.height) * screen.maxY)),
      send(EV_ABS, PRESSURE, 50),
    ];
    const lines = [send(EV_ABS, SLOT, 0), send(EV_ABS, ID, 101), send(EV_ABS, SLOT, 1), send(EV_ABS, ID, 102), send(EV_KEY, BTN_TOUCH, 1)];
    for (let step = 0; step <= steps; step++) {
      const apart = from + ((to - from) * step) / steps;
      lines.push(...finger(0, -apart / 2), ...finger(1, apart / 2), send(EV_SYN, 0, 0), "sleep 0.016");
    }
    lines.push(send(EV_ABS, SLOT, 0), send(EV_ABS, ID, -1), send(EV_ABS, SLOT, 1), send(EV_ABS, ID, -1), send(EV_KEY, BTN_TOUCH, 0), send(EV_SYN, 0, 0));
    await this.shell(lines.join("; "));
    return true;
  }

  /**
   * One finger that stays on the screen between calls, so the screen can be looked at while it is being dragged.
   * `down` is false without root.
   */
  async down(x, y) {
    const screen = await this.touchScreen();
    if (!screen) return false;
    this.finger = { x, y };
    await this.shell([...this.#fingerAt(screen, x, y, { first: true }), this.#send(screen, 1, 330, 1), this.#send(screen, 0, 0, 0)].join("; "));
    return true;
  }

  /** Moves the finger that is down to (x, y) in `steps` frames. */
  async slide(x, y, { steps = 20 } = {}) {
    const screen = await this.touchScreen();
    const lines = [];
    for (let step = 1; step <= steps; step++) {
      const at = (from, to) => from + ((to - from) * step) / steps;
      lines.push(...this.#fingerAt(screen, at(this.finger.x, x), at(this.finger.y, y)), this.#send(screen, 0, 0, 0), "sleep 0.016");
    }
    this.finger = { x, y };
    await this.shell(lines.join("; "));
  }

  /** Lifts the finger, after `rest` seconds with it still, so that it leaves with no speed. */
  async up(rest = 0.2) {
    const screen = await this.touchScreen();
    await this.shell(
      [`sleep ${rest}`, this.#send(screen, 3, 47, 0), this.#send(screen, 3, 57, -1), this.#send(screen, 1, 330, 0), this.#send(screen, 0, 0, 0)].join("; "),
    );
  }

  #send(screen, type, code, value) {
    return `sendevent ${screen.path} ${type} ${code} ${value}`;
  }

  #fingerAt(screen, x, y, { first = false } = {}) {
    const [EV_ABS, SLOT, ID, POSITION_X, POSITION_Y, PRESSURE] = [3, 47, 57, 53, 54, 58];
    return [
      this.#send(screen, EV_ABS, SLOT, 0),
      ...(first ? [this.#send(screen, EV_ABS, ID, 101)] : []),
      this.#send(screen, EV_ABS, POSITION_X, Math.round((x / this.width) * screen.maxX)),
      this.#send(screen, EV_ABS, POSITION_Y, Math.round((y / this.height) * screen.maxY)),
      this.#send(screen, EV_ABS, PRESSURE, 50),
    ];
  }

  async clearLog() {
    if (this.#isOwnPhone) return;
    // Room for a whole run: Android keeps a few minutes unless told otherwise, and what went wrong is often older.
    await this.adb("logcat", "-G", "16M").catch(() => {});
    await this.adb("logcat", "-b", "all", "-c").catch(() => {});
  }

  /** Crashes, native crashes, "not responding" and uncaught JavaScript errors of the app since the log was cleared. */
  async faults() {
    // What other apps on somebody's own phone say is nobody's business here.
    const own = this.#isOwnPhone ? await this.pid() : "";
    if (this.#isOwnPhone && !own) return { faults: ["The app isn't running."], log: "" };
    const log = await this.adb("logcat", "-d", "-b", "main,system,crash", ...(own ? [`--pid=${own}`] : []));
    const lines = log.split(/\r?\n/);
    const faults = lines.filter(
      (line, i) =>
        line.includes(`ANR in ${PACKAGE}`) ||
        (line.includes("FATAL EXCEPTION") && lines.slice(i, i + 4).some((next) => next.includes(PACKAGE))) ||
        (line.includes("Fatal signal") && line.includes("grabberx")) ||
        / E ReactNativeJS:/.test(line),
    );
    return { faults, log };
  }

  async shutdown() {
    if (!(await this.here())) return void this.#shell.close();
    await this.shell("svc power stayon false").catch(() => {});
    this.#shellReady = false;
    this.#shell.close();
    await this.adb("emu", "kill");
    await this.until("the emulator to close", async () => !(await adbRaw(["devices"])).includes(this.serial), 60_000);
  }
}
