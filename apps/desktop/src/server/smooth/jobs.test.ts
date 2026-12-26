// @vitest-environment node
import { rm, writeFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { smoothCacheSchema } from "@grabberx/shared/lib/smooth-cache";
import { jobItems, keepStream } from "@/server/smooth/jobs";
import type { Work } from "@/server/smooth/jobs";
import { fileSandbox } from "@/test/kit";

vi.mock("server-only", () => ({}));

const box = fileSandbox();

describe("keepStream", () => {
  it("still plays the video when the copy can't be written", async () => {
    // A state folder that is a file, so the copy's folder can't be made.
    await rm(box.home, { recursive: true });
    await writeFile(box.home, "");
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

  it("does not enqueue background processing when finishInBackground is off", async () => {
    const body = new PassThrough();
    const done = new Promise<boolean>((resolve) => body.once("end", () => resolve(true)));
    const kept = keepStream({ body, done, stop: () => {}, errors: () => "" }, { key: "mid-seek" } as Work, false, false);
    expect(kept).toBe(body);
    body.end("frames");
    body.resume();
    await done;
    expect(jobItems().some((item) => item.id === "mid-seek")).toBe(false);
  });

  it("defaults finishInBackground to true in smoothCacheSchema", () => {
    const parsed = smoothCacheSchema.parse({});
    expect(parsed.keep).toBe(true);
    expect(parsed.finishInBackground).toBe(true);
    expect(smoothCacheSchema.parse({ finishInBackground: false }).finishInBackground).toBe(false);
  });
});
