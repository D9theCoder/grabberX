// A site with three pictures, for the phone to download from by itself. gallery-dl takes a link to a picture as it is.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";

const sharp = createRequire(new URL("../../../desktop/package.json", import.meta.url))("sharp");
const hash = (data) => createHash("sha256").update(data).digest("hex");
/** More than one part of an upload to the PC (PHONE_PART_BYTES). */
const BIG_BYTES = 19 * 1024 * 1024;

export class PictureSite {
  #asked = new Map();
  #served = new Map();

  async start() {
    const picture = (a, b) =>
      sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1500"><rect width="100%" height="100%" fill="${a}"/><circle cx="600" cy="750" r="420" fill="${b}"/><path d="M0 0L1200 1500M1200 0L0 1500" stroke="#fff" stroke-width="40"/></svg>`))
        .jpeg()
        .toBuffer();
    const big = await picture("#0a3d62", "#f6b93b");
    this.files = {
      "small.jpg": await picture("#b71540", "#78e08f"),
      // What follows a JPEG's end is ignored when it is shown, and makes it as big as a camera's.
      "big.jpg": Buffer.concat([big, randomBytes(BIG_BYTES - big.length)]),
      "slow.jpg": await picture("#222222", "#eeeeee"),
    };
    this.server = http.createServer((request, response) => {
      const name = request.url.split("/").at(-1);
      const data = this.files[name];
      if (!data) return void response.writeHead(404).end();
      this.#asked.set(name, this.asked(name) + 1);
      response.writeHead(200, { "content-type": "image/jpeg", "content-length": data.length, "last-modified": "Tue, 01 Dec 2026 10:00:00 GMT" });
      // The slow one sends its beginning and then nothing more.
      if (name === "slow.jpg") return void response.write(data.subarray(0, 1000));
      response.end(data, () => this.#served.set(name, this.served(name) + 1));
    });
    await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = this.server.address().port;
  }

  url = (name) => `http://127.0.0.1:${this.port}/${name}`;
  asked = (name) => this.#asked.get(name) ?? 0;
  served = (name) => this.#served.get(name) ?? 0;
  isOwn = (data) => Object.values(this.files).some((file) => hash(file) === hash(data));

  stop() {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(resolve));
  }
}
