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

  it("asks for the original size", () => {
    expect(phoneSteps(spec(), dirs).flat().join(" ")).not.toContain("twitter.size");
  });
});

describe("phoneUpdateSpec", () => {
  const plan = spec({}, { abortAfterSkipped: 20, sincePostId: "100", proxy: "http://127.0.0.1:8080" });
  const run = (over: Partial<PhoneRunBefore> = {}): PhoneRunBefore => ({ spec: plan, status: "done", saved: 3, synced: false, ...over });
  const stops = (runs: PhoneRunBefore[], from: JobSpec | null = plan) => phoneUpdateSpec(from, runs)?.advanced.abortAfterSkipped;

  it("follows the PC's plan, without the PC's proxy", () => {
    const update = phoneUpdateSpec(plan, [])!;
    expect(update.advanced).toMatchObject({ sincePostId: "100", abortAfterSkipped: 20 });
    expect(update.advanced.proxy).toBeUndefined();
  });

  it("reads past the files a cut-off download saved, until one gets to the end", () => {
    const cut = run({ status: "stopped" });
    expect(stops([cut])).toBeUndefined();
    expect(phoneUpdateSpec(plan, [cut])!.advanced.sincePostId).toBe("100");
    expect(stops([run(), cut])).toBe(20);
    expect(stops([run({ status: "failed", saved: 0 }), cut])).toBeUndefined();
    expect(stops([run({ status: "failed", saved: 0 })])).toBe(20);
  });

  it("doesn't take the newest ten files, one post or a few days for the whole account", () => {
    expect(stops([run({ spec: spec({}, { range: 10 }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ postId: "5" }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ dateFrom: "2026-01-01" }) })])).toBeUndefined();
    expect(stops([run({ spec: spec({ simulate: true }) })])).toBe(20);
  });

  it("leaves what the PC has already to the PC's plan", () => {
    expect(stops([run({ status: "stopped", synced: true })])).toBe(20);
  });

  it("updates an account only the phone has from its own downloads", () => {
    expect(phoneUpdateSpec(null, [])).toBeNull();
    const first = spec({ dateFrom: "2026-01-01" }, { range: 10 });
    expect(phoneUpdateSpec(null, [run({ spec: first })])).toMatchObject({ account: "alice", simulate: false });
    expect(phoneUpdateSpec(null, [run({ spec: first })])!.advanced.range).toBeUndefined();
    expect(stops([run({ spec: first })], null)).toBeUndefined();
    expect(stops([run({ spec: spec() })], null)).toBe(20);
    const link = spec({ site: "url", account: "https://x.com/alice/status/5" });
    expect(phoneUpdateSpec(null, [run({ spec: link })])).toBeNull();
  });
});
