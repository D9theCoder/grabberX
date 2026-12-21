// Fails when a release APK lost code that is only found by name. R8 can't see such a use, so it removes or empties the
// class without a word (docs/postmortems/2026-12-21-phone-pairing-https.md).
// Usage: node scripts/check-apk.mjs <file.apk>
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

/** Class -> methods that must still be in it. Add whatever gets a new keep rule for being called by name. */
const REQUIRED = {
  // Made by Android's security framework: without it no phone can pair or talk HTTPS to the PC.
  "Lexpo/modules/grabberxsystem/PcTrustFactory;": ["<init>", "engineInit", "engineGetTrustManagers"],
  // Called by grabberx_engine.py.
  "Lexpo/modules/grabberxdownloads/LineSink;": ["onLine"],
};

function dexFiles(apk) {
  const end = apk.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0) throw new Error("This isn't an APK.");
  const found = [];
  let at = apk.readUInt32LE(end + 16);
  for (let left = apk.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = apk.readUInt16LE(at + 28);
    const name = apk.toString("utf8", at + 46, at + 46 + nameLength);
    if (/^classes\d*\.dex$/.test(name)) {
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

const file = process.argv[2];
if (!file) throw new Error("Usage: node scripts/check-apk.mjs <file.apk>");
const wanted = new Set(Object.keys(REQUIRED));
const present = new Map(dexFiles(readFileSync(file)).flatMap((dex) => [...methodsIn(dex, wanted)]));
const missing = Object.entries(REQUIRED).flatMap(([name, methods]) =>
  !present.has(name) ? [name] : methods.filter((method) => !present.get(name).has(method)).map((method) => `${name} ${method}`),
);
if (missing.length > 0) {
  console.error(`R8 removed code this app finds by name:\n  ${missing.join("\n  ")}\nAdd a keep rule to the module's consumer-rules.pro.`);
  process.exit(1);
}
console.log(`${file}: the code found by name is all there.`);
