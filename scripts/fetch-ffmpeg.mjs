// Downloads the pinned ffmpeg.exe that the installer ships, so offline video copies and video thumbnails work
// without the user installing anything. The binary is not committed (about 100 MB).
// The archive's SHA-256 is the one gyan.dev publishes for this release; a mismatch refuses to ship it.
// The build is GPL (it contains x264), so its licence text travels with it. Source: https://ffmpeg.org/download.html
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const VERSION = "9.1";
const ASSET = `ffmpeg-${VERSION}-essentials_build.zip`;
const ZIP_SHA256 = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";
const URL = `https://github.com/GyanD/codexffmpeg/releases/download/${VERSION}/${ASSET}`;

const root = process.cwd();
const outDir = join(root, "build", "ffmpeg");
const exePath = join(outDir, "ffmpeg.exe");
const stampPath = join(outDir, ".archive-sha256");

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

async function download(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

// A zip read from memory (stored or deflated entries, no zip64), so no unzip tool has to exist on the build machine.
function readZipEntries(zip, wanted) {
  let eocd = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 65557); at--) {
    if (zip.readUInt32LE(at) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new Error("The archive has no central directory.");
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const found = new Map();
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("The archive's central directory is damaged.");
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    const key = wanted.find((suffix) => name.endsWith(suffix));
    if (!key) continue;
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(dataAt, dataAt + compressed);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
    if (data === null || data.length !== size) throw new Error(`${name} could not be unpacked.`);
    found.set(key, data);
  }
  return found;
}

await mkdir(outDir, { recursive: true });
const stamped = (await exists(stampPath)) ? (await readFile(stampPath, "utf8")).trim() : "";
if ((await exists(exePath)) && stamped === ZIP_SHA256) {
  console.log("ffmpeg seed already present and verified");
} else {
  const local = process.env.GATHER_FFMPEG_SEED;
  const zip = local ? await readFile(local) : await download(URL);
  if (sha256(zip) !== ZIP_SHA256) {
    throw new Error(`${ASSET} does not match the pinned SHA-256. Refusing to ship it.`);
  }
  const entries = readZipEntries(zip, ["/bin/ffmpeg.exe", "/LICENSE"]);
  const exe = entries.get("/bin/ffmpeg.exe");
  const licence = entries.get("/LICENSE");
  if (!exe || !licence) throw new Error(`${ASSET} does not contain bin/ffmpeg.exe and LICENSE.`);
  await writeFile(exePath, exe);
  await writeFile(join(outDir, "LICENSE.txt"), licence);
  await writeFile(stampPath, `${ZIP_SHA256}\n`);
  console.log(`ffmpeg ${VERSION} saved to build/ffmpeg/ffmpeg.exe`);
}
