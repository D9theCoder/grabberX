import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import type { PhoneAccount } from "@grabberx/shared/lib/phone-downloads";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import { NEW_FILES_CAP, updateCheckStateSchema, updatesOverview } from "@grabberx/shared/lib/update-check";
import type { CheckOutcome, UpdateCheckState } from "@grabberx/shared/lib/update-check";
import type { PhoneCheck } from "../../modules/phone-downloads";
import { accountsHere, checkToShow, outcomeOf, phoneCheckState, whyNotChecked, withoutUpdated } from "./phone-check";

const folder = fc.constantFrom("alice", "Alice", "bob", "carol", "Singles");
const spec = createDefaultSpec({ defaultMedia: "all", cookies: { browser: "none" } });
const outcome = fc.constantFrom<CheckOutcome>({ state: "current" }, { state: "stale", newFiles: 2, more: false }, { state: "unknown", reason: "?", kind: "auth" });
const at = fc.nat(20);
const done = fc.record({ status: fc.constant("done" as const), total: fc.nat(5), checked: fc.nat(5), cancelled: fc.boolean(), at, results: fc.array(fc.tuple(folder, outcome).map(([name, own]) => ({ folder: name, ...own })), { maxLength: 4 }) });
const checking = done.map(({ total, checked, results }) => ({ status: "checking" as const, total, checked, results }));
const state = fc.option(fc.oneof(done, checking, fc.constant({ status: "idle" as const })), { nil: null }) as fc.Arbitrary<UpdateCheckState | null>;
const ERRORS: [string, string][] = [
  ["[twitter][error] NotFoundError: Requested user could not be found", "notFound"],
  ["[instagram][error] HttpError: '429 Too Many Requests' for 'https://x'", "rateLimit"],
  ["[grabberX][error] something nobody knows", "other"],
];

describe("Check for updates on the phone", () => {
  holds("asks every account the phone knows once, and never a paused one or Singles", [fc.array(fc.record({ folder, paused: fc.boolean() }), { maxLength: 6 }), fc.array(fc.record({ folder }), { maxLength: 6 })], (accounts, files) => {
    const asked = accountsHere(accounts, files).map((name) => name.toLowerCase());
    const paused = accounts.filter((account) => account.paused).map((account) => account.folder.toLowerCase());
    const known = [...accounts, ...files].map((each) => each.folder.toLowerCase());
    expect(new Set(asked).size).toBe(asked.length);
    expect(new Set(asked)).toEqual(new Set(known.filter((name) => name !== "singles" && !paused.includes(name))));
  });

  holds("says there is news for any file it saw, and that all is well only when nothing went wrong", [fc.record({ found: fc.nat(150), full: fc.boolean(), limited: fc.boolean(), timedOut: fc.boolean(), failed: fc.boolean(), errors: fc.array(fc.constantFrom(...ERRORS.map(([line]) => line)), { maxLength: 2 }) })], (facts) => {
    const said = outcomeOf(facts);
    const isWhole = !facts.full && !facts.limited && !facts.timedOut && !facts.failed;
    if (facts.found > 0) expect(said).toEqual({ state: "stale", newFiles: Math.min(facts.found, NEW_FILES_CAP), more: !isWhole });
    else expect(said.state === "current").toBe(!facts.limited && !facts.timedOut && !facts.failed);
  });

  holds("gives a failure the reason the PC gives it", [fc.constantFrom(...ERRORS)], ([line, kind]) => {
    expect(outcomeOf({ failed: true, errors: [line] })).toMatchObject({ state: "unknown", kind });
  });

  holds("says beforehand whom it can't ask", [fc.constantFrom("x", "pixiv", "url", null), fc.boolean()], (site, isSignedOut) => {
    const why = whyNotChecked(site && { site: site as "x" }, isSignedOut ? { label: "X" } : null);
    expect(why && why.state === "unknown" && why.kind).toBe(site === null ? "noSite" : site === "pixiv" ? "other" : isSignedOut ? "auth" : null);
  });

  const row = fc.record({ folder, stamp: fc.constantFrom("", "1", "2"), outcome });
  holds("has no result for an account that changed or left the PC since, and what it says reads as the PC's own does", [fc.array(row, { maxLength: 5 }), fc.array(fc.record({ folder, stamp: fc.constantFrom("1", "2") }), { minLength: 1, maxLength: 4 }), fc.boolean()], (rows, stamps, isDone) => {
    const accounts: PhoneAccount[] = stamps.map((account) => ({ ...account, paused: false, spec: null }));
    const check: PhoneCheck = { status: isDone ? "done" : "checking", startedAt: 1, ...(isDone ? { at: 2 } : { current: "bob", waiting: { site: "x", until: 60_000 } }), total: 5, checked: 1, rows };
    const shown = phoneCheckState(check, accounts)!;
    expect(updateCheckStateSchema.parse(JSON.parse(JSON.stringify(shown)))).toEqual(shown);
    if (shown.status === "idle") throw new Error("A check that was made is not idle.");
    const stampOf = (name: string) => accounts.find((account) => account.folder.toLowerCase() === name.toLowerCase())?.stamp;
    expect(shown.results.map((result) => result.folder)).toEqual(rows.filter(({ folder: name, stamp }) => stamp === "" || stamp === stampOf(name)).map((each) => each.folder));
  });

  holds("shows the check that goes on, else the later one, and never one mixed from both", [state, state, fc.boolean()], (pc, own, here) => {
    const phone = own?.status === "idle" ? null : own;
    const { by, state: shown } = checkToShow({ pc, phone, here });
    expect(shown === null || shown === (by === "pc" ? pc : phone)).toBe(true);
    if (phone?.status === "checking") expect(shown).toBe(phone);
    else if (pc?.status === "checking" && !here) expect(shown).toBe(pc);
    else {
      if (phone?.status === "done" && pc?.status === "done") expect(shown).toBe(phone.at! >= pc.at! ? phone : pc);
      if (here) expect(shown?.status).not.toBe("checking");
    }
  });

  holds("an update that began on this phone after the PC's check takes its account off the list, and nothing else does", [done, fc.array(fc.record({ folder, createdAt: at, simulate: fc.boolean() }), { maxLength: 4 })], (check, jobs) => {
    const left = withoutUpdated(check, jobs.map(({ simulate, ...job }) => ({ ...job, spec: { ...spec, simulate } })));
    const updated = new Set(jobs.filter((job) => !job.simulate && job.createdAt > check.at).map((job) => job.folder.toLowerCase()));
    expect(left).toEqual({ ...check, results: check.results.filter((result) => !updated.has(result.folder.toLowerCase())) });
    if (left) expect(updatesOverview(left, [], []).waiting.some((result) => updated.has(result.folder.toLowerCase()))).toBe(false);
  });
});
