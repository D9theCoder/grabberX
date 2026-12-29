// Gets what "More like this" runs on: ONNX Runtime for Windows and the DINOv2 model that says how alike two pictures
// look (ADR-54). Neither is committed (about 60 MB together). Each is pinned by its SHA-256; a mismatch refuses to ship it.
// ONNX Runtime is MIT (Microsoft), DINOv2 is Apache-2.0 (Meta); both licences travel in LICENSES.txt.
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { pinned } from "../download.mjs";

const ORT = "1.31.1";
const NODE_SHA256 = "d7a3de2b1bba92614abc74af909cc0ba4f4dd5347735418794edeb58cfef2d22";
const COMMON_SHA256 = "967acac0c2a22122461e526aeda07305da7289d94f276920d8a6919483f07bfc";
const MODEL_COMMIT = "c2bb04a51fab207c420665f1946016107bffc701";
const MODEL_SHA256 = "3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917";
const NATIVE = "bin/napi-v6/win32/x64";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "..", "build", "similar");
const stamp = join(out, ".pins");
const pins = `${NODE_SHA256}\n${COMMON_SHA256}\n${MODEL_SHA256}\n`;
const npm = (name) => `https://registry.npmjs.org/${name}/-/${name}-${ORT}.tgz`;

/** The files of an npm archive that `wanted` names, written under `lib/<name>`: electron-builder leaves out a folder called node_modules. */
async function unpack(name, bytes, wanted) {
  const tar = gunzipSync(bytes);
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const text = (from, length) => tar.toString("utf8", at + from, at + from + length).replace(/\0.*$/s, "");
    const path = `${text(345, 155) ? `${text(345, 155)}/` : ""}${text(0, 100)}`.replace(/^package\//, "");
    const size = Number.parseInt(text(124, 12), 8);
    if (tar[at + 156] !== 0x35 && !path.includes("..") && wanted(path)) {
      const target = join(out, "lib", name, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, tar.subarray(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

if (existsSync(stamp) && (await readFile(stamp, "utf8")) === pins) {
  console.log("The picture model is already present and verified");
} else {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const [node, common, model] = await Promise.all([
    pinned(npm("onnxruntime-node"), process.env.GATHER_ORT_SEED, NODE_SHA256, "onnxruntime-node does not match the pinned SHA-256."),
    pinned(npm("onnxruntime-common"), undefined, COMMON_SHA256, "onnxruntime-common does not match the pinned SHA-256."),
    pinned(`https://huggingface.co/Xenova/dinov2-small/resolve/${MODEL_COMMIT}/onnx/model_quantized.onnx`, process.env.GATHER_DINO_SEED, MODEL_SHA256, "The DINOv2 model does not match the pinned SHA-256."),
  ]);
  // Without the graphics card's libraries (DirectML, dxcompiler): 36 MB that the processor doesn't need.
  const code = (path) => path === "package.json" || /^dist\/(?!esm\/).*\.js$/.test(path);
  await unpack("onnxruntime-node", node, (path) => code(path) || path === `${NATIVE}/onnxruntime.dll` || path === `${NATIVE}/onnxruntime_binding.node`);
  await unpack("onnxruntime-common", common, (path) => code(path) || path === "dist/cjs/package.json");
  await writeFile(join(out, "model.onnx"), model);
  await writeFile(stamp, pins);
  console.log(`ONNX Runtime ${ORT} and the picture model saved to build/similar`);
}
await copyFile(join(here, "worker.cjs"), join(out, "worker.cjs"));
await copyFile(join(here, "LICENSES.txt"), join(out, "LICENSES.txt"));
