import { describe, expect, it } from "vitest";
import { remoteDownloadRequestSchema } from "@/lib/mobile-downloads";
import { parseJobSpec } from "@/lib/spec-schema";
import type { AccountHint } from "@/lib/spec";
import {
  adoptDefaults,
  blockedReason,
  changeAdvanced,
  chooseDates,
  chooseSite,
  deriveForm,
  hintLine,
  newForm,
  queuedMessage,
  typeAccount,
} from "./download-form";
import type { DownloadForm, RunDefaults } from "./download-form";

const defaults: RunDefaults = { defaultMedia: "all", cookies: { browser: "firefox" } };
const onDisk: AccountHint = { kind: "exists", folder: "alpha", files: 12, bytes: 2048, layout: "byTypeYear", resolvedLayout: { kind: "byTypeYear" } };
const derive = (form: DownloadForm, hint: AccountHint | null = null) => deriveForm(form, hint, defaults);

describe("the Download form", () => {
  it("builds a run the PC accepts", () => {
    const form = typeAccount(newForm(defaults), "alpha");
    const { spec } = derive(form);
    expect(parseJobSpec(spec)).toMatchObject({ ok: true });
    expect(remoteDownloadRequestSchema.safeParse({ mode: "run", spec }).success).toBe(true);
  });

  it("stops when caught up for an account on disk, and uses its folder layout", () => {
    const { spec, caughtUp, changed } = derive(typeAccount(newForm(defaults), "alpha"), onDisk);
    expect(caughtUp).toBe(true);
    expect(changed).toBe(0);
    expect(spec).toMatchObject({ layout: { kind: "byTypeYear" }, advanced: { abortAfterSkipped: 20 } });
  });

  it("counts what differs from the defaults", () => {
    const form = { ...changeAdvanced(typeAccount(newForm(defaults), "alpha"), { retries: 2, writeMetadata: true }), folder: "mine" };
    expect(derive(form).changed).toBe(3);
    expect(derive({ ...form, caughtUpChoice: true }).changed).toBe(4);
  });

  it("takes new defaults from the PC without undoing a choice made by hand", () => {
    const next: RunDefaults = { defaultMedia: "images", cookies: { browser: "chrome", profile: "work" } };
    expect(adoptDefaults(newForm(defaults), defaults, next).spec).toMatchObject({ media: "images", advanced: { cookies: next.cookies } });
    const chosen = changeAdvanced(newForm(defaults), { cookies: { browser: "none" } });
    const videos = { ...chosen, spec: { ...chosen.spec, media: "videos" as const } };
    expect(adoptDefaults(videos, defaults, next).spec).toMatchObject({ media: "videos", advanced: { cookies: { browser: "none" } } });
  });

  it("follows a pasted link to its site", () => {
    const form = typeAccount(chooseSite(newForm(defaults), "x"), "https://www.instagram.com/alpha/");
    expect(form.spec.site).toBe("instagram");
    expect(form.accountInput).toBe("alpha");
  });

  it("offers a single post for a post link, and can take the whole account instead", () => {
    const form = typeAccount(newForm(defaults), "https://x.com/alpha/status/123456");
    const one = derive(form);
    expect(one.spec).toMatchObject({ account: "alpha", postId: "123456" });
    expect(one.spec.advanced.abortAfterSkipped).toBeUndefined();
    expect(queuedMessage(one, false)).toBe("Queued post 123456 from alpha.");
    const all = derive({ ...form, onlyPost: false });
    expect(all.spec.postId).toBeUndefined();
    expect(queuedMessage(all, true)).toBe("Queued a preview of alpha.");
  });

  it("drops the post when the site changes", () => {
    const form = typeAccount(newForm(defaults), "https://x.com/alpha/status/123456");
    expect(chooseSite(form, "bluesky").postId).toBeNull();
  });

  it("sets the dates a preset means", () => {
    const today = new Date(2026, 11, 11);
    expect(chooseDates(newForm(defaults), "30d", today).spec.dateFrom).toBe("2026-11-11");
    expect(chooseDates(chooseDates(newForm(defaults), "year", today), "all", today).spec.dateFrom).toBeUndefined();
  });

  it("says why Download is off, one reason at a time", () => {
    const reason = (form: DownloadForm, hint: AccountHint | null = null, allowed = true) =>
      blockedReason(form, derive(form, hint), hint, allowed);
    const typed = typeAccount(newForm(defaults), "alpha");
    expect(reason(typed, null, false)).toContain("Can start downloads");
    expect(reason(newForm(defaults))).toBe("Enter an account first");
    expect(reason(typeAccount(newForm(defaults), "not a name!"))).toBe("Fix the account first");
    expect(reason(typed, { kind: "reserved", folder: "docs" })).toContain("different folder name");
    expect(reason({ ...typed, folder: "a/b" })).toBe("Fix the folder name first");
    const custom = chooseDates(typed, "custom", new Date());
    expect(reason({ ...custom, spec: { ...custom.spec, dateFrom: "2026-05-02", dateTo: "2026-05-01" } })).toBe("Start date is after end date.");
    expect(reason({ ...custom, spec: { ...custom.spec, dateFrom: "May 2" } })).toBe("Use dates like 2025-10-31.");
    expect(reason(typed)).toBeNull();
  });

  it("turns the PC's answer into one line", () => {
    expect(hintLine(onDisk, undefined, new Date())).toEqual({ text: "✓ On disk · 12 files · 2 KB", tone: "quiet" });
    expect(hintLine({ kind: "active", runId: "r", resolvedLayout: { kind: "byType" } }, undefined, new Date())?.tone).toBe("warn");
    expect(hintLine(null, "Bad name.", new Date())).toEqual({ text: "Bad name.", tone: "danger" });
    expect(hintLine(null, undefined, new Date())).toBeNull();
  });
});
