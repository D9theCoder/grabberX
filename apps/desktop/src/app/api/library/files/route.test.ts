import { expect, it, vi } from "vitest";
import { OWN_PART_BYTES } from "@grabberx/shared/lib/own-files";

const received = vi.hoisted(() => [] as number[]);
vi.mock("@/server/own-files", () => ({
  dropOwnFile: async () => {},
  receiveOwnFile: async (_query: URLSearchParams, body: Uint8Array) => (received.push(body.length), { ok: true, done: true, added: true }),
}));
const { POST } = await import("@/app/api/library/files/route");

const KB64 = 64 * 1024;
/** A body of `size` bytes that counts how much of it was asked for. */
function bodyOf(size: number) {
  const read = { bytes: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = Math.min(KB64, size - read.bytes);
      if (next === 0) return controller.close();
      read.bytes += next;
      controller.enqueue(new Uint8Array(next));
    },
  });
  return { body, read };
}
const post = (body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}) => POST(new Request("http://127.0.0.1/api/library/files", { method: "POST", body, headers, duplex: "half" } as RequestInit));

it("takes a part up to the limit whole, and stops reading one that is over it, whether it says so or not", async () => {
  const whole = bodyOf(OWN_PART_BYTES);
  expect((await post(whole.body)).status).toBe(200);
  expect(received).toEqual([OWN_PART_BYTES]);

  const long = bodyOf(OWN_PART_BYTES * 4);
  const answer = await post(long.body);
  expect([answer.status, await answer.json()]).toEqual([413, { ok: false, status: 413, error: "That part was too large." }]);
  expect(long.read.bytes).toBeLessThanOrEqual(OWN_PART_BYTES + 3 * KB64);

  const honest = bodyOf(OWN_PART_BYTES * 4);
  expect((await post(honest.body, { "content-length": String(OWN_PART_BYTES * 4) })).status).toBe(413);
  expect(honest.read.bytes).toBeLessThanOrEqual(2 * KB64);
  expect(received).toHaveLength(1);
});
