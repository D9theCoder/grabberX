// Fails when a release APK lost code that is only found by name. R8 can't see such a use, so it removes or empties the
// class without a word (docs/postmortems/2026-12-21-phone-pairing-https.md).
// Usage: node scripts/check-apk.mjs <file.apk>
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/** Class -> methods that must still be in it. Add whatever gets a new keep rule for being called by name. */
const REQUIRED = {
  // Made by Android's security framework: without it no phone can pair or talk HTTPS to the PC.
  "Lexpo/modules/grabberxsystem/PcTrustFactory;": ["<init>", "engineInit", "engineGetTrustManagers"],
  // Looked up by name by Android's X509TrustManagerExtensions / Conscrypt for host-aware TLS pinning.
  "Lexpo/modules/grabberxsystem/PinFallbackTrustManager;": ["checkServerTrusted"],
  // Called by grabberx_engine.py.
  "Lexpo/modules/grabberxdownloads/LineSink;": ["onLine"],
  // Bound to the native libraries by name: LSFG's, RIFE's and open-svpflow's.
  "Lexpo/modules/grabberxsmooth/LsfgNative;": ["create", "attach", "claim", "push", "draw", "ready", "give", "cut", "detach", "close", "importShaders", "isWhole"],
  "Lexpo/modules/grabberxsmooth/RifeNative;": ["create", "attach", "claim", "push", "draw", "ready", "give", "cut", "detach", "close"],
  "Lexpo/modules/grabberxsmooth/SmoothNative;": ["open", "describe", "push", "render", "close"],
};

/** The Python the phone's own downloads run (ADR-36, ADR-42), from the folders its build.gradle names. */
const PYTHON = ["grabberx_engine.pyc", "grabberx_walk.pyc", "grabberx_page.pyc", "grabberx_tiktok.pyc"];

/** What each smooth motion engine runs in. An app without one still starts, and only says so when that engine is chosen. */
const LIBRARIES = ["libgrabberx_smooth.so", "libgrabberx_lsfg.so", "libgrabberx_neural.so"];

function filesIn(apk, wanted) {
  const end = apk.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("This isn't an APK.");
  const found = [];
  let at = apk.readUInt32LE(end + 16);
  for (let left = apk.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = apk.readUInt16LE(at + 28);
    const name = apk.toString("utf8", at + 46, at + 46 + nameLength);
    if (wanted.test(name)) {
      const local = apk.readUInt32LE(at + 42);
      const start = local + 30 + apk.readUInt16LE(local + 26) + apk.readUInt16LE(local + 28);
      const data = apk.subarray(start, start + apk.readUInt32LE(at + 20));
      found.push(apk.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data));
    }
    at += 46 + nameLength + apk.readUInt16LE(at + 30) + apk.readUInt16LE(at + 32);
  }
  return found;
}

/** The names of the methods each wanted class still declares. */
function methodsIn(dex, wanted) {
  const u32 = (at) => dex.readUInt32LE(at);
  let at = 0;
  const uleb = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = dex[at++];
      value |= (byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  const string = (index) => {
    at = u32(u32(60) + index * 4);
    uleb();
    return dex.toString("utf8", at, dex.indexOf(0, at));
  };
  const classes = new Map();
  for (let index = 0; index < u32(96); index++) {
    const def = u32(100) + index * 32;
    const name = string(u32(u32(68) + u32(def) * 4));
    if (!wanted.has(name)) continue;
    const methods = new Set();
    classes.set(name, methods);
    if (u32(def + 24) === 0) continue;
    at = u32(def + 24);
    const [statics, fields, ...counts] = [uleb(), uleb(), uleb(), uleb()];
    for (let skip = (statics + fields) * 2; skip > 0; skip--) uleb();
    for (const count of counts) {
      for (let left = count, method = 0; left > 0; left--) {
        method += uleb();
        uleb();
        uleb();
        const next = at;
        methods.add(string(u32(u32(92) + method * 8 + 4)));
        at = next;
      }
    }
  }
  return classes;
}

/** SVE's `ptrue`, `rdvl` and `addvl`, which stand in nearly every function that uses it: the bits that say so, and their value. */
const SVE = [
  [0xff3ffc10, 0x2518e000],
  [0xfffff800, 0x04bf5000],
  [0xffe0f800, 0x04205000],
];

/** How often a 64-bit ARM library uses SVE. A phone without it ends the app at the first of them. */
function sveIn(library) {
  let found = 0;
  const headers = Number(library.readBigUInt64LE(32));
  for (let index = 0; index < library.readUInt16LE(56); index++) {
    const at = headers + index * library.readUInt16LE(54);
    // Only what is loaded to be run: the rest is data, which can look like anything.
    if (library.readUInt32LE(at) !== 1 || (library.readUInt32LE(at + 4) & 1) === 0) continue;
    const start = Number(library.readBigUInt64LE(at + 8));
    const end = start + Number(library.readBigUInt64LE(at + 32));
    for (let word = start; word + 4 <= end; word += 4) {
      const code = library.readUInt32LE(word);
      if (SVE.some(([mask, value]) => (code & mask) >>> 0 === value)) found++;
    }
  }
  return found;
}

const file = process.argv[2];
if (!file) throw new Error("Usage: node scripts/check-apk.mjs <file.apk>");
const wanted = new Set(Object.keys(REQUIRED));
const apk = readFileSync(file);
const present = new Map(filesIn(apk, /^classes\d*\.dex$/).flatMap((dex) => [...methodsIn(dex, wanted)]));
const missing = Object.entries(REQUIRED).flatMap(([name, methods]) =>
  !present.has(name) ? [name] : methods.filter((method) => !present.get(name).has(method)).map((method) => `${name} ${method}`),
);
if (missing.length > 0) {
  console.error(`R8 removed code this app finds by name:\n  ${missing.join("\n  ")}\nAdd a keep rule to the module's consumer-rules.pro.`);
  process.exit(1);
}
// A zip of its own, which holds its files' names as they are.
const python = Buffer.concat(filesIn(apk, /^assets\/chaquopy\/app\.imy$/));
const lost = PYTHON.filter((name) => !python.includes(name));
if (lost.length > 0) {
  console.error(`The phone's Python isn't all in this app: ${lost.join(", ")}.`);
  process.exit(1);
}
const libraries = LIBRARIES.filter((name) => filesIn(apk, new RegExp(`^lib/arm64-v8a/${name}$`)).length === 0);
if (libraries.length > 0) {
  console.error(`Smooth motion's libraries aren't all in this app: ${libraries.join(", ")}.`);
  process.exit(1);
}
// Smooth motion's libraries never ask the processor what it can (docs/postmortems/2026-12-31-rife-ended-the-app.md).
const picky = LIBRARIES.filter((name) => sveIn(filesIn(apk, new RegExp(`^lib/arm64-v8a/${name}$`))[0]) > 0);
if (picky.length > 0) {
  console.error(`Most phones can't run these libraries, which use SVE: ${picky.join(", ")}.`);
  process.exit(1);
}
// What the window that reads a page asks it (PageActivity.kt, ADR-43).
if (!filesIn(apk, /^assets\/page\.js$/)[0]?.includes("function grabberxPage")) {
  console.error("The script that reads a page in the phone's window isn't in this app.");
  process.exit(1);
}
console.log(`${file}: the code found by name is all there.`);
