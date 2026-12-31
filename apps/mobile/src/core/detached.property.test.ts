/** What the phone says of the PC, and does in its place, while the PC can't be reached. */
import { describe, expect } from "vitest";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { isActiveStatus } from "@grabberx/shared/lib/run-copy";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { fc, holds } from "@grabberx/shared/testing/property";
import { parseAnswer } from "./kept-answers";
import { runsAsLastSeen, runsGoingOn, STATUS_WORD } from "./runs";

const run = fc.record({
  id: fc.string({ minLength: 1, maxLength: 5 }),
  account: fc.constantFrom("alice", "bob"),
  site: fc.constant("x" as const),
  media: fc.constant("all" as const),
  status: fc.constantFrom(...(Object.keys(STATUS_WORD) as RunStatus[])),
  stepIndex: fc.constant(0),
  steps: fc.constant(1),
  counts: fc.record({ saved: fc.nat(9), skipped: fc.nat(9), failed: fc.nat(9) }),
  position: fc.nat(3),
  remote: fc.boolean(),
});
const runs = fc.array(run, { maxLength: 6 });

describe("the PC's runs while it is away", () => {
  holds("nothing of the PC counts as going on, and no run is lost or ends by itself", [runs, fc.boolean()], (list, away) => {
    const all = list as MobileRunSummary[];
    expect(runsGoingOn(all, away)).toEqual(away ? [] : all.filter(({ status }) => isActiveStatus(status)));
    expect(runsAsLastSeen(all, away).map(({ id, status }) => [id, status])).toEqual(all.map(({ id, status }) => [id, status]));
    if (away) for (const each of runsAsLastSeen(all, away)) expect(each.progress).toBeUndefined();
  });
});

describe("what the PC answered last", () => {
  const states = fc.array(fc.record({ folder: fc.string(), upToDate: fc.boolean(), lastRunFailed: fc.boolean(), paused: fc.boolean() }), { maxLength: 5 });
  holds("reads the same after a restart, and a file that can't be read counts as no answer", [runs, states, fc.string()], (list, accounts, noise) => {
    const history = { runs: list as MobileRunSummary[], total: list.length };
    expect(parseAnswer("history", JSON.stringify(history))).toEqual(history);
    expect(parseAnswer("account-states", JSON.stringify(accounts))).toEqual(accounts);
    expect(parseAnswer("updates", JSON.stringify({ accounts, check: { status: "idle" } }))).toEqual({ accounts, check: { status: "idle" } });
    for (const name of ["history", "account-states", "updates"] as const) {
      const text = JSON.stringify({ accounts, history });
      expect(parseAnswer(name, text.slice(0, -1 - (noise.length % 20)))).toBeUndefined();
      expect(parseAnswer(name, null)).toBeUndefined();
    }
  });
});
