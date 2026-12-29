// Turns a picture into 384 numbers that say what it looks like. It is a thread of its own because ONNX Runtime holds the
// thread that asks it, which would stop the server for 50 ms a picture. It lives outside server.asar, beside the libraries
// Windows has to load from the disk.
const { parentPort, workerData } = require("node:worker_threads");
const { join } = require("node:path");

// The packages are in "lib", as electron-builder leaves out a folder called node_modules.
process.env.NODE_PATH = join(__dirname, "lib");
require("node:module").Module._initPaths();
const ort = require("onnxruntime-node");

const PIXELS = workerData.side * workerData.side;
const MEAN = [0.485, 0.456, 0.406];
const SPREAD = [0.229, 0.224, 0.225];

const session = ort.InferenceSession.create(join(__dirname, "model.onnx"), { executionProviders: ["cpu"], intraOpNumThreads: workerData.threads, interOpNumThreads: 1 });

parentPort.on("message", async ({ id, rgb }) => {
  try {
    const model = await session;
    const input = new Float32Array(3 * PIXELS);
    for (let at = 0; at < PIXELS; at++) for (let c = 0; c < 3; c++) input[c * PIXELS + at] = (rgb[at * 3 + c] / 255 - MEAN[c]) / SPREAD[c];
    const result = await model.run({ [model.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, workerData.side, workerData.side]) });
    const output = result[model.outputNames[0]];
    // The first token stands for the whole picture.
    const look = output.data.slice(0, output.dims[2]);
    const length = Math.hypot(...look) || 1;
    parentPort.postMessage({ id, look: Int8Array.from(look, (value) => Math.round(Math.max(-1, Math.min(1, value / length)) * 127)) });
  } catch (error) {
    parentPort.postMessage({ id, error: String(error) });
  }
});
