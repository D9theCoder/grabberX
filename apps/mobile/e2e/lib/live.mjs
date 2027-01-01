// The running debug app, asked through Metro's debugger: where each word and button is, which page is open, which look is on. It answers
// in 20 ms where uiautomator takes seconds, and opens a page without a restart.
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { PACKAGE, sleep } from "./device.mjs";
import { METRO } from "./own-phone.mjs";

const sharp = createRequire(new URL("../../../desktop/package.json", import.meta.url))("sharp");
const ADB = join(process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk"), "platform-tools", "adb");
export const PICTURE_WIDTH = 480;

/** Runs in the app. React's own tree is walked, without what is hidden: the other tabs stay mounted behind the one in front. */
function helpers() {
  const HOST = 5;
  const WORDS = 6;
  const OFFSCREEN = 22;
  const hidden = ({ tag, memoizedProps: props, memoizedState }) => {
    if (tag === OFFSCREEN) return memoizedState !== null;
    if (tag !== HOST || !props) return false;
    const styles = [props.style].flat(9).filter(Boolean);
    return props.activityState === 0 || props.accessibilityElementsHidden === true || styles.some((style) => style.display === "none");
  };
  const walk = (visit, skip = () => false) => {
    const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    for (const id of hook.renderers.keys()) {
      for (const root of hook.getFiberRoots(id)) {
        const stack = [root.current];
        while (stack.length > 0) {
          const fiber = stack.pop();
          const found = visit(fiber);
          if (found !== undefined) return found;
          if (fiber.sibling) stack.push(fiber.sibling);
          if (fiber.child && !skip(fiber)) stack.push(fiber.child);
        }
      }
    }
    return undefined;
  };
  const box = (fiber) => {
    const node = fiber?.stateNode?.node;
    const rect = node && globalThis.nativeFabricUIManager.getBoundingClientRect(node, true);
    return rect && rect[2] > 0 && rect[3] > 0 ? [...rect] : null;
  };
  globalThis.__live = {
    module: (end) => {
      for (const [, entry] of globalThis.__r.getModules()) if (entry.verboseName?.replaceAll("\\", "/").endsWith(end)) return entry.publicModule.exports;
      throw new Error(`No module ${end}`);
    },
    setLook: (look) =>
      walk(({ memoizedProps: props }) => {
        if (typeof props?.value?.setLook !== "function") return undefined;
        props.value.setLook(look);
        return true;
      }),
    nodes: () => {
      const out = [];
      walk((fiber) => {
        const props = fiber.memoizedProps;
        const words = fiber.tag === WORDS ? props : fiber.tag === HOST ? props?.accessibilityLabel : null;
        if (!words || hidden(fiber)) return;
        let host = fiber;
        while (host && host.tag !== HOST) host = host.return;
        const rect = box(host);
        if (rect) out.push({ label: String(words), x: rect[0], y: rect[1], width: rect[2], height: rect[3] });
      }, hidden);
      return out;
    },
  };
}

export async function openLive(device) {
  const targets = await (await fetch(`http://127.0.0.1:${METRO}/json/list`).catch(() => { throw new Error("Metro isn't running. Start `npm run phone -w apps/mobile` first and leave it running."); })).json();
  const target = targets.filter((one) => one.appId === PACKAGE).at(-1);
  if (!target) throw new Error("grabberX Test isn't connected to Metro. Is it open on the phone?");
  const socket = new WebSocket(target.webSocketDebuggerUrl, { headers: { Origin: `http://127.0.0.1:${METRO}` } });
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("The app's debugger didn't answer."));
  });
  const waiting = new Map();
  let count = 0;
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(data);
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  const ask = async (expression) => {
    const id = ++count;
    const answered = new Promise((resolve) => waiting.set(id, resolve));
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    const answer = await Promise.race([answered, sleep(10_000)]);
    if (!answer) throw new Error("The app doesn't answer. It stops while it isn't in front.");
    const problem = answer.error ?? answer.result.exceptionDetails;
    if (problem) throw new Error(JSON.stringify(problem).slice(0, 400));
    return answer.result.result.value;
  };
  await ask(`(${helpers})()`);

  const onScreen = ({ x, y, width, height }) => {
    const [middle, centre] = [(x + width / 2) * device.density, (y + height / 2) * device.density];
    return middle > 0 && middle < device.width && centre > 0 && centre < device.height;
  };
  const live = {
    close: () => socket.close(),
    setLook: (look) => ask(`__live.setLook(${JSON.stringify(look)})`),
    /** A call of expo-router's router, such as `push("/new")`. */
    route: (call) => ask(`(__live.module("expo-router/build/imperative-api.js").router.${call}, true)`),
    /** The Library, with nothing over it. */
    async home() {
      await ask(`(() => { const { router } = __live.module("expo-router/build/imperative-api.js"); if (router.canDismiss()) router.dismissAll(); router.navigate("/"); return true; })()`);
      await sleep(1100);
    },
    nodes: async () => (await ask("__live.nodes()")).filter(onScreen),
    async find(wanted) {
      const fits = wanted instanceof RegExp ? ({ label }) => wanted.test(label) : ({ label }) => label === wanted;
      const found = (await live.nodes()).filter(fits);
      // A tile under the tab bar gives the tap to a tab.
      const clear = found.filter(({ y, height }) => (y + height / 2) * device.density > device.height * 0.15 && (y + height) * device.density < device.height * 0.86);
      return clear.at(-1) ?? found.at(-1);
    },
    async waitFor(wanted, timeout = 6000) {
      for (const end = Date.now() + timeout; ; await sleep(120)) {
        const node = await live.find(wanted);
        if (node) return node;
        if (Date.now() > end) throw new Error(`No ${wanted}. On screen: ${[...new Set((await live.nodes()).map(({ label }) => label))].join(" | ").slice(0, 400)}`);
      }
    },
    async tap(wanted) {
      const { x, y, width, height } = await live.waitFor(wanted);
      await device.tap((x + width / 2) * device.density, (y + height / 2) * device.density);
    },
    /** Taps until `then` is there: a tap is lost while a page still slides. */
    async open(wanted, then) {
      for (let go = 1; ; go++) {
        await live.tap(wanted);
        try {
          return await live.waitFor(then, 2500);
        } catch (error) {
          if (go === 3) throw error;
        }
      }
    },
    /** Zipped on the phone, as USB is what takes the time. Looks before and after that no other app is in front. */
    async picture(file) {
      const front = async () => {
        if (!(await device.inFront())) throw new Error("grabberX Test isn't in front, so the screen is left alone.");
      };
      const take = async () => (await promisify(execFile)(ADB, ["-s", device.serial, "exec-out", "screencap | gzip -1"], { encoding: "buffer", maxBuffer: 1 << 26, timeout: 6000 })).stdout;
      await front();
      const raw = gunzipSync(await take().catch(take));
      await front();
      const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)];
      await sharp(raw.subarray(raw.length - width * height * 4), { raw: { width, height, channels: 4 } }).resize({ width: PICTURE_WIDTH }).jpeg({ quality: 88 }).toFile(file);
    },
  };
  return live;
}

/** Pictures side by side, five to a row. */
export async function sheet(files, out, columns = 5) {
  const height = Math.max(...(await Promise.all(files.map(async (file) => (await sharp(file).metadata()).height)))) + 10;
  const width = PICTURE_WIDTH + 10;
  await sharp({ create: { width: Math.min(columns, files.length) * width, height: Math.ceil(files.length / columns) * height, channels: 3, background: "#3a3a3f" } })
    .composite(files.map((input, index) => ({ input, left: (index % columns) * width, top: Math.floor(index / columns) * height })))
    .jpeg({ quality: 86 })
    .toFile(out);
}
