import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { phoneUpdateSpec } from "./phone-downloads";
import { CONTENT, createDefaultSpec, SITE_IDS } from "./spec";
import type { Content, JobSpec } from "./spec";
import { parseJobSpec } from "./spec-schema";
import { choiceOf, contentChoices, contentOf } from "./stories";
import { describeTake, isSameLimit, isSameTake, limitOf, MEDIA, mediaChoiceOf, patchedTake, sharedTake, takeAfter, withLimitOf, withoutLimit, withTake } from "./update-take";
import type { TakePatch, UpdateTake } from "./update-take";
import type { UpdateLimit } from "./update-limits";

const site = fc.constantFrom(...SITE_IDS);
const media = fc.constantFrom(...MEDIA);
const patches: fc.Arbitrary<TakePatch> = fc.record({ content: fc.dictionary(fc.constantFrom(...CONTENT), fc.boolean()), media }, { requiredKeys: [] });
const kinds = (from: readonly Content[]) => fc.subarray(CONTENT.filter((kind) => from.includes(kind)), { minLength: 1 });
/** A site, and what an account of it takes. */
const account = site.chain((id) => fc.record({ site: fc.constant(id), take: fc.record({ content: kinds(contentChoices(id)), media }) }));
const base = createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } });
const ACCOUNT: Partial<Record<JobSpec["site"], string>> = { url: "https://example.com/alice", pixiv: "12345", bluesky: "alice.bsky.social" };
const specOf = (id: JobSpec["site"], take: UpdateTake): JobSpec => withTake({ ...base, site: id, account: ACCOUNT[id] ?? "alice" }, take);

holds("a change to what updates get changes that and nothing else, never asks a site for what it has not, and never leaves nothing", [account, patches], ({ site: id, take }, patch) => {
  const next = patchedTake(id, take, patch);
  const wanted = contentChoices(id).filter((kind) => patch.content?.[kind] ?? take.content.includes(kind));
  expect(next === null).toBe(wanted.length === 0);
  if (!next) return;
  expect([...next.content].sort()).toEqual([...wanted].sort());
  expect(next.media).toBe(patch.media ?? take.media);
  expect(patchedTake(id, next, patch)).toEqual(next);
});

holds("an update with a choice for this once gets that, passes every check, and leaves the ones after it as they were", [account, patches], ({ site: id, take }, patch) => {
  const now = patchedTake(id, take, patch);
  if (!now) return;
  const spec = withTake(specOf(id, take), now, take);
  expect(isSameTake({ content: contentOf(spec), media: spec.media }, now)).toBe(true);
  expect(isSameTake({ content: choiceOf(spec), media: mediaChoiceOf(spec) }, take)).toBe(true);
  expect(parseJobSpec(spec)).toMatchObject({ ok: true });
  // What was set stands, whatever ran for once since.
  expect(isSameTake(takeAfter(take, [spec]), take)).toBe(true);
  // On the phone too, before the PC has heard of that run.
  const run = { spec, status: "done" as const, saved: 1, synced: false };
  const later = phoneUpdateSpec(specOf(id, take), [run])!;
  expect(isSameTake({ content: contentOf(later), media: later.media }, take)).toBe(true);
});

holds("a download started later with other posts, photos or videos is the newer word, on the PC and the phone alike", [account, patches], ({ site: id, take }, patch) => {
  const chosen = patchedTake(id, take, patch);
  if (!chosen?.content.includes("posts")) return;
  const spec = specOf(id, chosen);
  expect(isSameTake(takeAfter(take, [spec]), chosen)).toBe(true);
  const later = phoneUpdateSpec(specOf(id, take), [{ spec, status: "done", saved: 1, synced: false }])!;
  expect(isSameTake({ content: contentOf(later), media: later.media }, chosen)).toBe(true);
});

holds("for several accounts only what they all share is said, and each choice has its own words", [fc.array(account, { minLength: 1, maxLength: 4 })], (accounts) => {
  const takes = accounts.map(({ take }) => take);
  const shared = sharedTake(takes);
  for (const kind of CONTENT) {
    const on = takes.map((take) => take.content.includes(kind));
    expect(shared.content[kind]).toBe(on.every((value) => value === on[0]) ? on[0] : undefined);
  }
  expect(shared.media).toBe(takes.every((take) => take.media === takes[0]!.media) ? takes[0]!.media : undefined);
  for (const a of takes) for (const b of takes) expect(describeTake(a) === describeTake(b)).toBe(isSameTake(a, b));
});

const limits: fc.Arbitrary<UpdateLimit> = fc.oneof(
  fc.integer({ min: 1, max: 500 }).map((files) => ({ kind: "newest" as const, files })),
  fc.constantFrom("2024-01-01", "2025-06-30").map((from) => ({ kind: "since" as const, from })),
  fc.constant({ kind: "between" as const, from: "2024-01-01", to: "2024-12-31" }),
);

holds("a limit that is kept shapes every later update until it is taken away, and nothing else changes it", [account, limits, patches], ({ site: id, take }, limit, patch) => {
  const kept = patchedTake(id, take, { limit })!;
  expect(isSameLimit(kept.limit, limit)).toBe(true);
  const other = patchedTake(id, kept, patch);
  if (other) expect(isSameLimit(other.limit, limit)).toBe(true);
  const spec = withLimitOf(specOf(id, take), kept);
  expect(isSameLimit(limitOf(spec), limit)).toBe(true);
  expect(isSameLimit(takeAfter(kept, [spec]).limit, limit)).toBe(true);
  expect(limitOf(withoutLimit(spec))).toBeUndefined();
  expect(patchedTake(id, kept, { limit: null })!.limit).toBeUndefined();
});
