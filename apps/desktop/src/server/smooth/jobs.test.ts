// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keepStream } from "@/server/smooth/jobs";
import type { Work } from "@/server/smooth/jobs";

vi.mock("server-only", () => ({}));

let sandbox = "";

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-smooth-jobs-"));
  // A state folder that is a file, so the copy's folder can't be made.
  process.env.GATHER_HOME = join(sandbox, "home");
  await writeFile(process.env.GATHER_HOME, "");
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  await rm(sandbox, { recursive: true, force: true });
});

describe("keepStream", () => {
  it("still plays the video when the copy can't be written", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const body = new PassThrough();
    const done = new Promise<boolean>((resolve) => body.once("end", () => resolve(true)));
    const kept = keepStream({ body, done, stop: () => {}, errors: () => "" }, { key: "k" } as Work, true);
    body.end("frames");
    const chunks: Buffer[] = [];
    for await (const chunk of kept) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe("frames");
    errors.mockRestore();
  });
});
