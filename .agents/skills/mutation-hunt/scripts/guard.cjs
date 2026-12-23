// Lab only: mutated code may touch nothing but temporary folders, this PC's own ports and harmless programs.
const fs = require("node:fs"), net = require("node:net"), cp = require("node:child_process"), path = require("node:path"), os = require("node:os"), mod = require("node:module"), dns = require("node:dns");
if (!globalThis.__guard) {
  globalThis.__guard = true;
  const tmp = path.resolve(fs.realpathSync.native(os.tmpdir())).toLowerCase() + path.sep;
  const tmp2 = path.resolve(os.tmpdir()).toLowerCase() + path.sep;
  const { fileURLToPath } = require("node:url");
  const ok = (p) => {
    if (typeof p === "number") return true;
    if (p instanceof URL) p = fileURLToPath(p);
    if (typeof p !== "string" && !Buffer.isBuffer(p)) return true;
    let full = path.resolve(String(p)).toLowerCase().replace(/^\\\\\?\\/, "");
    if (/nul$/.test(full) || full.startsWith("\\\\.\\")) return true;
    for (const root of [tmp, tmp2]) if (full.startsWith(root)) { const first = full.slice(root.length).split(path.sep)[0]; return first !== "" && first !== "claude" ? true : full.includes(".stryker-tmp"); }
    return false;
  };
  const refuse = (name, p) => Object.assign(new Error(`GUARD ${name} ${p}`), { code: "EPERM" });
  const one = { rm: 1, rmdir: 1, unlink: 1, writeFile: 1, appendFile: 1, mkdir: 1, truncate: 1, utimes: 1, mkdtemp: 1, chmod: 1 }, two = { rename: 1, copyFile: 1, cp: 1, link: 1, symlink: 1 };
  const wrap = (o, key, count, kind) => {
    const real = o[key]; if (typeof real !== "function") return;
    o[key] = function (...a) {
      const ps = a.slice(0, count);
      const checked = count === 2 && !/rename/.test(key) ? [a[1]] : ps;
      const bad = checked.find((p) => !ok(p));
      if (bad !== undefined) { const e = refuse(key, bad); if (kind === "promise") return Promise.reject(e); if (kind === "cb") { const cb = a.at(-1); if (typeof cb === "function") { process.nextTick(cb, e); return; } } throw e; }
      return real.apply(this, a);
    };
  };
  for (const [set, count] of [[one, 1], [two, 2]]) for (const k of Object.keys(set)) { wrap(fs.promises, k, count, "promise"); wrap(fs, k, count, "cb"); wrap(fs, k + "Sync", count, "sync"); }
  const writes = (f) => (typeof f === "string" ? /[wa+]/.test(f) : typeof f === "number" ? (f & 3) !== 0 || (f & fs.constants.O_CREAT) !== 0 : false);
  for (const [o, k, kind] of [[fs.promises, "open", "promise"], [fs, "open", "cb"], [fs, "openSync", "sync"]]) { const real = o[k]; o[k] = function (...a) { if (writes(a[1]) && !ok(a[0])) { const e = refuse(k, a[0]); if (kind === "promise") return Promise.reject(e); if (kind === "cb") { process.nextTick(a.at(-1), e); return; } throw e; } return real.apply(this, a); }; }
  const cws = fs.createWriteStream; fs.createWriteStream = function (p, ...r) { if (!ok(p)) throw refuse("createWriteStream", p); return cws.call(this, p, ...r); };
  const local = (h) => h === undefined || h === "localhost" || h === "::1" || h === "::" || h === "0.0.0.0" || /^127\./.test(h);
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...a) {
    const o = Array.isArray(a[0]) ? a[0][0] : a[0]; const host = typeof o === "object" && o ? (o.path ? "localhost" : o.host) : typeof a[1] === "string" ? a[1] : undefined;
    if (!local(host)) { process.nextTick(() => this.destroy(Object.assign(new Error("GUARD net"), { code: "ECONNREFUSED" }))); return this; }
    return connect.apply(this, a);
  };
  for (const k of ["lookup"]) { const real = dns[k]; dns[k] = function (h, ...r) { if (!local(h)) { const cb = r.at(-1); process.nextTick(cb, Object.assign(new Error("GUARD dns"), { code: "ENOTFOUND" })); return; } return real.call(this, h, ...r); }; const rp = dns.promises[k]; dns.promises[k] = async function (h, ...r) { if (!local(h)) throw Object.assign(new Error("GUARD dns"), { code: "ENOTFOUND" }); return rp.call(this, h, ...r); }; }
  const fine = (exe) => { const b = path.basename(String(exe)).toLowerCase(); return String(exe) === process.execPath || /^(node|ffmpeg|ffprobe)(\.exe)?$/.test(b) || b.startsWith("no-gallery-dl") || ok(exe) && path.isAbsolute(String(exe)); };
  // taskkill only for processes this test process started itself.
  const mine = (globalThis.__pids ??= new Set());
  const kills = (exe, args) => /^taskkill(\.exe)?$/.test(path.basename(String(exe)).toLowerCase()) && Array.isArray(args) && args.some((a) => mine.has(Number(a)));
  for (const k of ["spawn", "execFile", "spawnSync", "execFileSync"]) { const real = cp[k]; const g = function (exe, ...r) { const child = real.call(this, fine(exe) || kills(exe, r[0]) ? exe : "guarded-no-such-program.exe", ...r); if (child && child.pid) mine.add(child.pid); return child; }; Object.defineProperties(g, Object.getOwnPropertyDescriptors(real)); cp[k] = g; }
  for (const k of ["exec", "execSync", "fork"]) cp[k] = () => { throw new Error("GUARD exec"); };
  mod.syncBuiltinESMExports();
}
