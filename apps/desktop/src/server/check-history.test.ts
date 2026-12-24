import { describe, expect, it } from "vitest";
import type { JobSpec, Run } from "@grabberx/shared/lib/spec";
import { checkedOf, lookedAt } from "@/server/check-history";
import type { AccountCheck } from "@/server/check-history";
import { jobSpec, runOf } from "@/test/kit";

const day = (at: number) => `2026-11-0${at}T09:00:00.000Z`;
const time = (at: number) => Date.parse(day(at));
const run = (at: number, content?: JobSpec["content"], more: Partial<Run> = {}, spec: Partial<JobSpec> = {}) =>
  runOf(`2026-11-0${at}T09-00-00_username`, jobSpec({ site: "instagram", ...(content ? { content } : {}), ...spec }), { startedAt: day(at), ...more });
const known = (runs: Run[], saved: AccountCheck = {}) => checkedOf({ accounts: { username: saved } }, "username", runs);

describe("when an account was last looked at", () => {
  it("tells its posts from its stories, so stories alone never pass for a look at the posts", () => {
    expect(known([run(3, ["stories"]), run(1)])).toEqual({ checkedAt: time(1), directAt: time(1), storiesAt: time(3), storiesTriedAt: time(3) });
    expect(known([run(3, ["stories"])])).toEqual({ storiesAt: time(3), storiesTriedAt: time(3) });
    expect(known([run(2, ["stories", "posts"])])).toEqual({ checkedAt: time(2), directAt: time(2), storiesAt: time(2), storiesTriedAt: time(2) });
    // The posts' last download failed, whatever the stories did since.
    expect(known([run(3, ["stories"]), run(2, undefined, { status: "failed" })]).checkedAt).toBeUndefined();
  });

  it("has a time to go by for every mix, once each kind was read", () => {
    const mixes = [undefined, ["stories"], ["highlights"], ["stories", "highlights"], ["posts", "highlights"], ["stories", "posts", "highlights"]] as const;
    for (const mix of mixes) {
      const content = mix && [...mix];
      expect(lookedAt(known([run(4, content)]), { content }), String(mix)).toBe(time(4));
    }
  });

  it("counts stories as read only where they were, all of them", () => {
    expect(known([run(3, ["stories", "posts"], { storyError: "auth" })], { storiesAt: time(1) })).toEqual({ checkedAt: time(3), directAt: time(3), storiesAt: time(1), storiesTriedAt: time(3) });
    expect(known([run(3, ["stories"], { status: "failed" })])).toEqual({ storiesTriedAt: time(3) });
    expect(known([run(3, ["stories"], {}, { dateFrom: "2026-11-01" }), run(2, ["highlights"])])).toEqual({ highlightsAt: time(2) });
  });
});
