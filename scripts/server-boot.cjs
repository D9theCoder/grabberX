// The packaged server's entry (copied to the top of Next's standalone output as boot.cjs). Windows scans a file the first time a program
// reads it, and Node reads one module at a time: about 25 ms each, 15 s in all on a first start. A side thread reads
// the files the boot needs many at once, ahead of the requires, so the scans overlap.
const path = require("node:path");
const { Worker } = require("node:worker_threads");

try {
  const files = require("./boot-files.json").map((file) => path.join(__dirname, file));
  const body = `
    const { readFile } = require("node:fs/promises");
    const { workerData: files } = require("node:worker_threads");
    let next = 0;
    for (let lane = 0; lane < 48; lane++) {
      (async () => {
        while (next < files.length) await readFile(files[next++]).catch(() => {});
      })();
    }
  `;
  new Worker(body, { eval: true, workerData: files }).unref();
} catch (error) {
  console.error("grabberX: could not read the server's files ahead.", error);
}

require("./apps/desktop/server.js");
