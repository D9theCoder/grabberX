import type { IncomingMessage } from "node:http";
import { request } from "node:http";
import { connect } from "node:net";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startGateway } from "@/server/mobile/gateway";
import type { GatewayHandle } from "@/server/mobile/gateway";
import { createMobileHooks, readBytes } from "@/server/mobile/hooks";
import { fileSandbox, listen } from "@/test/kit";

const MB = 1024 * 1024;
fileSandbox();
let gateway: GatewayHandle;
let upstream: Awaited<ReturnType<typeof listen>>;
beforeAll(async () => {
  upstream = await listen((asked, answer) => {
    asked.resume();
    asked.on("end", () => answer.end("zip"));
  });
  gateway = await startGateway({ ...createMobileHooks(), authorize: () => true, port: 0, host: "127.0.0.1", upstreamPort: upstream.port });
});
afterAll(async () => {
  await gateway.close();
  await upstream.close();
});

/** Sends `size` bytes without saying how many, in pieces, and gives the answer. */
const sendPieces = (path: string, size: number, headers: Record<string, string>) =>
  new Promise<number>((resolve, reject) => {
    const sending = request({ host: "127.0.0.1", port: gateway.port, path, method: "POST", headers }, (answer) => {
      answer.resume();
      resolve(answer.statusCode!);
    });
    sending.on("error", reject);
    for (let left = size; left > 0; left -= 64 * 1024) sending.write(Buffer.alloc(Math.min(left, 64 * 1024)));
    sending.end();
  });

it("a request that is too large hears so, and its connection isn't cut before", async () => {
  for (let time = 0; time < 5; time += 1) expect(await sendPieces("/api/media/zip", 4 * MB, { cookie: "gather_m=x" })).toBe(413);
  expect(await sendPieces("/api/media/zip", 1000, { cookie: "gather_m=x" })).toBe(200);
});

it("a file from a phone that isn't paired is refused, and the connection still serves the next request", async () => {
  for (const path of ["/m/api/own/file", "/m/api/phone/file"]) {
    const answers = await new Promise<string>((resolve, reject) => {
      const socket = connect(gateway.port, "127.0.0.1");
      let got = "";
      socket.on("error", reject);
      socket.on("data", (chunk) => {
        got += chunk.toString();
        if ((got.match(/HTTP\/1\.1/g) ?? []).length === 2) {
          socket.destroy();
          resolve(got);
        }
      });
      socket.write(`POST ${path} HTTP/1.1\r\nhost: x\r\ncookie: gather_m=x\r\ncontent-type: application/octet-stream\r\ncontent-length: ${MB}\r\n\r\n`);
      socket.write(Buffer.alloc(MB, "G"));
      socket.write("GET /m/pair HTTP/1.1\r\nhost: x\r\n\r\n");
    });
    expect(answers.match(/HTTP\/1\.1 \d+/g)).toEqual(["HTTP/1.1 401", "HTTP/1.1 200"]);
  }
});

it("a body is given whole, or nothing when it is too long or its phone goes away halfway", async () => {
  const body = (length?: number) => Object.assign(new PassThrough(), { headers: length === undefined ? {} : { "content-length": String(length) }, complete: false }) as unknown as PassThrough & IncomingMessage;
  const whole = body(3);
  whole.end("abc");
  expect((await readBytes(whole, 10))?.toString()).toBe("abc");
  for (const goes of ["close", "aborted", "error"]) {
    const cut = body(10);
    const reading = readBytes(cut, 10);
    cut.write("abc");
    if (goes === "close") cut.destroy();
    else cut.emit(goes, new Error(goes));
    expect(await reading).toBeNull();
  }
  const gone = body();
  gone.destroy();
  expect(await readBytes(gone, 10)).toBeNull();
  const long = body();
  const reading = readBytes(long, 10);
  long.write(Buffer.alloc(11));
  expect(await reading).toBeNull();
  // What is left goes by unread, so the answer can go out first.
  long.end(Buffer.alloc(100));
  await new Promise((resolve) => long.once("end", resolve));
});
