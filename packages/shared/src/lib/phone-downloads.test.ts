import { describe, expect, it } from "vitest";
import { phoneSteps, phoneUpdateSpec } from "./phone-downloads";
import type { PhoneRunBefore } from "./phone-downloads";
import { createDefaultSpec } from "./spec";
import type { JobSpec } from "./spec";

const base: JobSpec = { ...createDefaultSpec({ defaultMedia: "all", cookies: { browser: "firefox" } }), account: "alice" };
const spec = (over: Partial<JobSpec> = {}, advanced: Partial<JobSpec["advanced"]> = {}): JobSpec => ({
  ...base,
  ...over,
  advanced: { ...base.advanced, ...advanced },
});
const dirs = { root: "/data/library", archives: "/data/archives", parts: "/data/parts" };

describe("phoneSteps", () => {
  it("writes to the phone, with its own archive and parts folder and no browser's cookies", () => {
    const [argv] = phoneSteps(spec({}, { writeMetadata: true, parallel: 3 }), dirs);
    const after = (flag: string) => argv![argv!.indexOf(flag) + 1];
    expect(after("-d")).toBe("/data/library");
    expect(after("--download-archive")).toBe("/data/archives/alice.sqlite3");
    expect(argv).toContain('downloader.part-directory="/data/parts"');
    expect(argv).toContain("path-restrict=windows");
    expect(argv).not.toContain("--cookies-from-browser");
    expect(argv).not.toContain("--write-metadata");
    expect(argv!.at(-1)).toMatch(/^https:\/\/x\.com\/alice/);
  });
});

describe("phoneUpdateSpec", () => {
  const plan = spec({}, { abortAfterSkipped: 20, sincePostId: "100", proxy: "http://127.0.0.1:8080" });
  const run = (over: Partial<PhoneRunBefore> = {}): PhoneRunBefore => ({ spec: plan, status: "done", saved: 3, synced: false, ...over });
  const stops = (runs: PhoneRunBefore[], from: JobSpec | null = plan) => phoneUpdateSpec(from, runs)?.advanced.abortAfterSkipped;

  it("updates a whole account from its own downloads, not from the newest ten, one post or a few days", () => {
    expect(stops([run({ spec: spec({}, { range: 10 }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ postId: "5" }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ dateFrom: "2026-01-01" }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ simulate: true }) })])).toBe(20);

    expect(phoneUpdateSpec(null, [])).toBeNull();
    const first = spec({ dateFrom: "2026-01-01" }, { range: 10 });
    expect(phoneUpdateSpec(null, [run({ spec: first })])).toMatchObject({ account: "alice", simulate: false });
    expect(phoneUpdateSpec(null, [run({ spec: first })])!.advanced.range).toBeUndefined();
    expect(stops([run({ spec: first })], null)).toBeUndefined();
    expect(stops([run({ spec: spec() })], null)).toBe(20);
    const link = spec({ site: "url", account: "https://x.com/alice/status/5" });
    expect(phoneUpdateSpec(null, [run({ spec: link })])).toBeNull();
  });

  it("goes on with the stories an account's downloads took, which say nothing about its posts", () => {
    const own = (content?: JobSpec["content"]) => run({ spec: spec({ site: "instagram", ...(content ? { content } : {}) }) });
    const update = (runs: PhoneRunBefore[]) => phoneUpdateSpec(null, runs)!;
    expect(update([own()]).content).toBeUndefined();
    expect(update([own(["stories"]), own()])).toMatchObject({ content: ["stories", "posts"], advanced: { abortAfterSkipped: 20 } });
    // Turned off in a later download of the posts, as on the PC.
    expect(update([own(), own(["stories"]), own(["stories", "posts"])]).content).toBeUndefined();
    expect(update([own(["stories"])])).toMatchObject({ content: ["stories"] });
    expect(update([own(["highlights"])])).toMatchObject({ content: ["highlights"] });
    expect(update([own(["stories"]), own(["highlights"])])).toMatchObject({ content: ["stories", "highlights"] });
    expect(update([own(["stories"])]).advanced.abortAfterSkipped).toBeUndefined();
  });
});
