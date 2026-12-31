// TEMPORARY, only on this side branch: pictures and measurements of the PC app's screens for a design review. Not for main.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, readdirSync, copyFileSync, chmodSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
await import("./load-app.mjs");
const { makeLibrary, seedState, freePorts } = await import("./lib/pc.mjs");
const { makeSheets, writeReadme } = await import("./lib/pictures.mjs");
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const require = createRequire(join(repo, "apps/desktop/package.json"));
const { chromium } = require("@playwright/test");
const ART = fileURLToPath(new URL(".artifacts/", import.meta.url));
mkdirSync(ART, { recursive: true });
const words = process.argv.slice(2).join(" ").split(/\s+/);
const look = words.includes("glass") ? "glass" : words.includes("material") ? "shadcn" : "classic";
const theme = words.includes("dark") ? "dark" : "light";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const data = { look, theme, motions: {}, shifts: {}, interrupts: {}, facts: {} };

const root = join(tmpdir(), `gx-${Date.now()}`);
const media = join(root, "media");
const home = join(root, "home");
const bare = join(root, "bare");
for (const d of [media, home, bare, join(root, "nomedia")]) mkdirSync(d, { recursive: true });
const fake = join(root, "gallery-dl");
writeFileSync(fake, `#!/bin/bash
if [ "$1" = "--version" ]; then echo 1.32.23; exit 0; fi
case "$*" in
 *harbor*) sleep 1; echo "[twitter][error] HttpError: '429 Too Many Requests' for 'https://x.com/i/api'" >&2; exit 4;;
esac
n=0
while [ $n -lt 400 ]; do for f in "${media}"/aurora/Image/*.jpg; do n=$((n+1)); sleep 0.35; echo "$f"; [ $((n%5)) = 0 ] && echo "# $f"; done; done
`);
chmodSync(fake, 0o755);
await makeLibrary(media, "ffmpeg");
await seedState(home, media, fake, true);

const build = spawnSync("npm", ["run", "build"], { cwd: repo, env: { ...process.env, GATHER_HOME: bare, GATHER_MEDIA_ROOT: media }, encoding: "utf8" });
if (build.status !== 0) { console.error(build.stdout.slice(-3000), build.stderr.slice(-3000)); process.exit(1); }
async function serve(homeDir, mediaDir) {
  const [port, gate] = await freePorts(2);
  const env = { ...process.env, GATHER_HOME: homeDir, GATHER_MEDIA_ROOT: mediaDir, GATHER_PORT: String(port), GATHER_MOBILE_PORT: String(gate), GATHER_GALLERY_DL: fake, GATHER_FFMPEG: "ffmpeg", GATHER_TEST_RECYCLE_DIR: join(root, "bin"), GATHER_LINKS_BASE: "http://127.0.0.1:9", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" };
  mkdirSync(join(root, "bin"), { recursive: true });
  const child = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port), join("apps", "desktop")], { cwd: repo, env, stdio: "inherit" });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 240; i++) { if (await fetch(base + "/settings").then((r) => r.ok, () => false)) break; await sleep(500); }
  return { base, child };
}
const empty = await serve(bare, join(root, "nomedia"));
const full = await serve(home, media);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"], ignoreDefaultArgs: ["--hide-scrollbars"] });

const watch = () => {
  window.__shifts = [];
  const name = (n) => { const e = n?.nodeType === 1 ? n : n?.parentElement; if (!e) return "?"; const one = (x) => x.tagName.toLowerCase() + (x.id ? "#" + x.id : "") + "." + [...x.classList].slice(0, 3).join("."); return [e.parentElement && one(e.parentElement), one(e)].filter(Boolean).join(" > "); };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__shifts.push({ t: Math.round(e.startTime), v: +e.value.toFixed(4), input: e.hadRecentInput, src: e.sources.slice(0, 4).map((s) => ({ n: name(s.node), from: [s.previousRect.x, s.previousRect.y, s.previousRect.width, s.previousRect.height].map(Math.round), to: [s.currentRect.x, s.currentRect.y, s.currentRect.width, s.currentRect.height].map(Math.round) })) }); }).observe({ type: "layout-shift", buffered: true });
};
async function open(base, { width = 1280, height = 820, reduced = false, scale = 1 } = {}) {
  const context = await browser.newContext({ baseURL: base, viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: reduced ? "reduce" : "no-preference", colorScheme: theme });
  await context.addCookies([{ name: "gather-look", value: look, url: base }]);
  await context.addInitScript(([l, t]) => { localStorage.setItem("gather-look", l); localStorage.setItem("gather-theme", t); }, [look, theme]);
  await context.addInitScript(watch);
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", (e) => results.push({ test: "page error", result: "FAIL", detail: e.message, seconds: 0 }));
  return page;
}
const go = async (page, path) => { await page.goto(path); await page.waitForLoadState("networkidle", { timeout: 12000 }).catch(() => {}); await sleep(look === "glass" ? 1500 : 500); };
const shot = async (page, name, wait = 500) => { await sleep(look === "glass" ? wait + 700 : wait); await page.screenshot({ path: join(ART, `pc-${look}-${theme}-${name}.png`) }); console.log("  " + name); };
/** What is animating just after `act`, read from the browser itself. */
const motions = async (page, name, act) => {
  await page.evaluate(() => { window.__seen = new Map(); window.__on = true; const tick = () => { if (!window.__on) return; for (const a of document.getAnimations()) { if (window.__seen.has(a)) continue; const t = a.effect?.getTiming?.() ?? {}; const el = a.effect?.target; const frames = a.effect?.getKeyframes?.() ?? []; const props = [...new Set(frames.flatMap((f) => Object.keys(f).filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k))))]; const pick = (f) => f && Object.fromEntries(props.slice(0, 4).map((p) => [p, String(f[p]).slice(0, 60)])); window.__seen.set(a, { kind: a.constructor.name, name: a.animationName ?? a.transitionProperty ?? "", on: el ? `${el.tagName.toLowerCase()}[${el.getAttribute("role") ?? ""}|${(el.getAttribute("aria-label") ?? "").slice(0, 30)}].${String(el.className?.baseVal ?? el.className).slice(0, 50)}` : "", ms: t.duration, delay: t.delay, ease: String(t.easing === "linear" && frames[0]?.easing ? frames[0].easing : t.easing).slice(0, 60), props, from: pick(frames[0]), to: pick(frames.at(-1)) }); } requestAnimationFrame(tick); }; tick(); });
  await act();
  await sleep(700);
  data.motions[name] = await page.evaluate(() => { window.__on = false; const all = [...window.__seen.values()]; const by = new Map(); for (const m of all) { const k = JSON.stringify([m.kind, m.name, m.ms, m.ease, m.props]); by.set(k, by.has(k) ? { ...by.get(k), times: by.get(k).times + 1 } : { ...m, times: 1 }); } return [...by.values()].slice(0, 14); });
};
/** Opacity and scale of `selector` in every frame while `act` runs. */
const trace = async (page, name, selector, act) => {
  await page.evaluate((sel) => { window.__trace = []; window.__tr = true; const s = performance.now(); const tick = () => { if (!window.__tr) return; const e = document.querySelector(sel); if (e) { const c = getComputedStyle(e); const m = new DOMMatrix(c.transform); window.__trace.push([Math.round(performance.now() - s), +(+c.opacity).toFixed(3), +(m.a * (parseFloat(c.scale) || 1)).toFixed(3)]); } else window.__trace.push([Math.round(performance.now() - s), null, null]); requestAnimationFrame(tick); }; tick(); }, selector);
  await act();
  await sleep(600);
  data.interrupts[name] = await page.evaluate(() => { window.__tr = false; return window.__trace; });
};
const part = async (name, body) => {
  const started = Date.now();
  try { await body(); results.push({ test: `pc ${look} ${theme}: ${name}`, result: "PASS", seconds: Math.round((Date.now() - started) / 1000), detail: "" }); }
  catch (e) { console.log(`✗ ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); results.push({ test: `pc ${look} ${theme}: ${name}`, result: "FAIL", seconds: Math.round((Date.now() - started) / 1000), detail: e.message.split("\n").slice(0, 4).join(" | ") }); }
};
const btn = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" }).first();

await part("empty", async () => {
  const page = await open(empty.base);
  await go(page, "/welcome"); await shot(page, "00-welcome");
  await btn(page, "Continue").click().catch(() => {}); await sleep(1500);
  for (const [path, name] of [["/", "01-empty-download"], ["/library", "02-empty-library"], ["/new", "03-empty-new"], ["/favorites", "04-empty-favorites"], ["/history", "05-empty-history"], ["/library?view=duplicates", "06-empty-duplicates"], ["/library?view=search", "07-empty-search"]]) { await go(page, path); await shot(page, name); }
  await page.context().close();
});
await part("pages", async () => {
  const page = await open(full.base);
  for (const [path, name] of [["/", "10-download"], ["/library", "11-library"], ["/library/aurora", "12-album"], ["/library/lumen", "13-album-stories"], ["/new", "14-new"], ["/favorites", "15-favorites"], ["/history", "16-history"], ["/library?view=duplicates", "17-duplicates"], ["/library?view=storage", "18-storage"], ["/library?view=search&q=nov", "19-search"], ["/settings", "20-settings-general"], ["/settings?tab=downloads", "21-settings-downloads"], ["/settings?tab=motion", "22-settings-motion"], ["/settings?tab=phones", "23-settings-phones"], ["/settings?tab=storage", "24-settings-storage"], ["/settings?tab=drive", "25-settings-drive"], ["/library/Kyoto%20trip%2C%20spring%202026%20(film%20scans%2C%20second%20roll)", "26-album-long-name"], ["/library/nobody_here", "27-album-missing"]]) {
    await go(page, path); await sleep(400);
    data.shifts[path] = await page.evaluate(() => window.__shifts);
    data.facts[path] = await page.evaluate(() => { const v = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.bottom > 0 && r.top < innerHeight; }; const act = [...document.querySelectorAll("button,a,[role=radio],[role=tab],input,select")].filter(v); const small = act.filter((e) => { const r = e.getBoundingClientRect(); return r.height < 28; }).map((e) => `${(e.getAttribute("aria-label") || e.innerText || "").slice(0, 30)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`); const sizes = {}; for (const e of document.querySelectorAll("body *")) { if (!v(e) || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue; const c = getComputedStyle(e); const k = `${c.fontSize}/${c.fontWeight}`; sizes[k] = (sizes[k] ?? 0) + 1; } return { controls: act.length, small: small.slice(0, 20), sizes, height: document.documentElement.scrollHeight }; });
    await shot(page, name, 100);
    if (/settings|storage/.test(path)) { await page.evaluate(() => scrollTo(0, 700)); if ((await page.evaluate(() => scrollY)) > 60) await shot(page, name + "-b", 200); await page.evaluate(() => scrollTo(0, 1500)); if ((await page.evaluate(() => scrollY)) > 900) await shot(page, name + "-c", 200); }
  }
  await page.context().close();
});
await part("library things", async () => {
  const page = await open(full.base);
  await go(page, "/library");
  await page.locator('[data-album-id="aurora"]').hover(); await shot(page, "30-cover-hover", 300);
  await motions(page, "library context menu open", () => page.locator('[data-album-id="aurora"]').click({ button: "right" }));
  await shot(page, "31-context-menu", 200);
  await motions(page, "library context menu close", () => page.keyboard.press("Escape"));
  for (const [item, name] of [["Rename…", "32-rename"], ["Update settings…", "33-update-settings"], ["Delete folder…", "34-delete-folder"], ["Set account…", "35-set-account"], ["Add files…", "36-add-files"]]) {
    await page.locator('[data-album-id="aurora"]').click({ button: "right" }); await sleep(500);
    await motions(page, `dialog ${item} open`, () => page.getByRole("menuitem", { name: item }).click());
    await shot(page, name, 200); await page.keyboard.press("Escape"); await sleep(500);
  }
  await btn(page, "Select").click(); await page.locator('[data-album-id="aurora"]').click(); await page.locator('[data-album-id="harbor"]').click(); await shot(page, "37-library-selected");
  await page.keyboard.press("Escape");
  await page.getByRole("radio", { name: "List" }).click(); await sleep(600); await shot(page, "38-library-list");
  await page.getByRole("radio", { name: "Grid" }).click();
  await motions(page, "picker open", () => page.getByRole("combobox", { name: "Sort accounts" }).or(page.getByRole("button", { name: /Sort accounts/ })).first().click());
  await shot(page, "39-picker"); await page.keyboard.press("Escape");
  await sleep(500);
  await motions(page, "Ctrl+K open", () => page.keyboard.press("Control+k")); await shot(page, "40-go-to"); await page.keyboard.type("a"); await shot(page, "41-go-to-typed", 200); await motions(page, "Ctrl+K close", () => page.keyboard.press("Escape"));
  await btn(page, "New folder").click(); await shot(page, "42-new-folder"); await page.keyboard.press("Escape"); await sleep(400);
  await btn(page, "Tidy up").click(); await shot(page, "43-tidy"); await page.keyboard.press("Escape"); await sleep(400);
  await page.getByRole("searchbox").first().fill("zzz"); await shot(page, "44-library-no-match");
  await page.context().close();
});
await part("updates", async () => {
  const page = await open(full.base);
  await go(page, "/library");
  const b = page.getByRole("button", { name: /^(Updates|Checking for updates)/ }).first();
  await motions(page, "updates panel open", () => b.click()); await shot(page, "50-updates");
  await motions(page, "updates panel close", () => b.click()); await sleep(300);
  await trace(page, "updates panel, closed 90 ms into opening", '[role=region][aria-label=Updates]', async () => { await b.click(); await sleep(90); await b.click(); });
  await trace(page, "updates panel, opened again 60 ms into closing", '[role=region][aria-label=Updates]', async () => { await b.click(); await sleep(600); await b.click(); await sleep(60); await b.click(); });
  await page.keyboard.press("Escape"); await sleep(400);
  await trace(page, "delete dialog, Escape 100 ms into opening", "[role=alertdialog]", async () => { await page.locator('[data-album-id="jo"]').click({ button: "right" }); await sleep(400); await page.getByRole("menuitem", { name: "Delete folder…" }).click(); await sleep(100); await page.keyboard.press("Escape"); });
  await page.context().close();
});
await part("album things", async () => {
  const page = await open(full.base);
  await go(page, "/library");
  await motions(page, "album open", () => page.locator('[data-album-id="aurora"] a').first().click()); await sleep(800); await shot(page, "60-album-from-card");
  await page.mouse.wheel(0, 900); await shot(page, "61-album-scrolled");
  await page.locator("[data-index]").nth(6).hover(); await shot(page, "62-tile-hover", 300);
  await page.locator("[data-index]").nth(6).click({ button: "right" }); await shot(page, "63-tile-menu"); await page.keyboard.press("Escape"); await sleep(300);
  await btn(page, "Select").click(); await page.locator("[data-index]").nth(5).click(); await page.locator("[data-index]").nth(6).click(); await shot(page, "64-album-selected");
  await page.keyboard.press("Delete"); await shot(page, "65-delete-question"); await page.keyboard.press("Escape"); await sleep(400); await page.keyboard.press("Escape"); await sleep(400);
  await motions(page, "filter change", () => page.getByRole("radio", { name: "Videos" }).first().click()); await shot(page, "66-videos");
  await page.getByRole("radio", { name: "All" }).first().click(); await sleep(500);
  await page.setViewportSize({ width: 720, height: 820 }); await shot(page, "67-album-720"); await go(page, "/library"); await shot(page, "68-library-720"); await go(page, "/settings"); await shot(page, "69-settings-720");
  await page.setViewportSize({ width: 1920, height: 1080 }); await go(page, "/library"); await shot(page, "70-library-1920"); await go(page, "/settings"); await shot(page, "71-settings-1920"); await go(page, "/"); await shot(page, "72-download-1920");
  await page.context().close();
});
await part("viewer", async () => {
  const page = await open(full.base, { width: 1440, height: 900 });
  await go(page, "/library/aurora");
  await motions(page, "viewer open", () => page.locator("[data-index]").nth(3).click()); await shot(page, "80-viewer", 900);
  await motions(page, "viewer arrow key", () => page.keyboard.press("ArrowRight")); await sleep(300);
  await page.keyboard.press("i"); await shot(page, "81-viewer-details"); await page.keyboard.press("i");
  await motions(page, "viewer close", () => page.keyboard.press("Escape"));
  await page.getByRole("radio", { name: "Videos" }).first().click(); await sleep(700);
  await page.locator("[data-index]").first().click(); await sleep(1500); await page.mouse.move(700, 500); await shot(page, "82-video", 300);
  await btn(page, /^Playback speed/).click(); await shot(page, "83-video-speed", 300); await page.keyboard.press("Escape"); await sleep(300);
  if (await page.getByRole("dialog").count()) { await btn(page, /Motion settings|^Smooth motion/).click().catch(() => {}); await shot(page, "84-video-motion", 300); }
  await page.context().close();
});
await part("download", async () => {
  const page = await open(full.base);
  await go(page, "/");
  const field = page.getByRole("combobox", { name: "Account" });
  await field.click(); await field.pressSequentially("a", { delay: 60 }); await shot(page, "90-suggestions", 600);
  await field.fill("this handle is not valid!"); await shot(page, "91-invalid", 700);
  await field.fill("aurora"); await sleep(700); await page.keyboard.press("Escape");
  await motions(page, "options open", () => btn(page, /^Options/).click()); await shot(page, "92-options"); await page.evaluate(() => scrollTo(0, 600)); await shot(page, "93-options-b"); await page.evaluate(() => scrollTo(0, 0)); await btn(page, /^Options/).click(); await sleep(300);
  await btn(page, "Terminal command").click(); await shot(page, "94-command"); await btn(page, "Terminal command").click(); await sleep(300);
  await btn(page, "Download").click(); await sleep(2500); await shot(page, "95-running"); await sleep(6000); await shot(page, "96-running-later");
  data.shifts["run on screen"] = await page.evaluate(() => window.__shifts.slice(-20));
  await page.getByRole("button", { name: /^Tasks/ }).first().click().catch(() => {}); await shot(page, "97-tasks"); await page.keyboard.press("Escape");
  const page2 = page; await go(page2, "/library"); await page2.getByRole("button", { name: /^(Updates|Checking)/ }).first().click(); await shot(page2, "98-updates-running"); await page2.keyboard.press("Escape");
  await go(page, "/history"); await shot(page, "99-history-running");
  await go(page, "/"); const f2 = page.getByRole("combobox", { name: "Account" }); if (await f2.count()) { await f2.fill("harbor"); await sleep(700); await page.keyboard.press("Escape"); await page.getByRole("button", { name: /^(Download|Queue)$/ }).first().click(); await sleep(9000); await shot(page, "9a-failed"); }
  await page.context().close();
});
await part("reduced motion", async () => {
  const page = await open(full.base, { reduced: true });
  await go(page, "/library");
  await motions(page, "reduced: context menu", () => page.locator('[data-album-id="aurora"]').click({ button: "right" })); await page.keyboard.press("Escape");
  await motions(page, "reduced: updates", () => page.getByRole("button", { name: /^(Updates|Checking)/ }).first().click()); await page.keyboard.press("Escape");
  await motions(page, "reduced: segmented", () => page.getByRole("radio", { name: "List" }).click());
  data.facts.reducedTransitions = await page.evaluate(() => [...document.querySelectorAll("button")].slice(0, 5).map((b) => getComputedStyle(b).transitionDuration + " " + getComputedStyle(b).transitionProperty));
  await page.context().close();
});
await browser.close();
full.child.kill(); empty.child.kill();
writeFileSync(join(ART, `pc-${look}-${theme}-data.json`), JSON.stringify(data));
writeFileSync(join(ART, "report.json"), JSON.stringify({ asked: words.join(" "), results }, null, 2));
await writeReadme(ART, { asked: words.join(" "), sheets: [] }).catch(() => {});
process.exit(0);
