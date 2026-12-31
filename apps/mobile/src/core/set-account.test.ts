import { describe, expect, it } from "vitest";
import { NO_PHONE_ACCESS } from "@grabberx/shared/lib/mobile-actions";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fetchAccountFacts, fetchKnownAccount } from "./api";
import { matchingCards } from "./look";
import type { AlbumCard } from "./library";
import { setAccount, whyNotSet } from "./set-account";

const session = { baseUrl: "http://pc.test", token: "t" };
const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("Set account on the phone", () => {
  it("starts from what the PC knows, and tells a PC that can't set one apart", async () => {
    expect(await fetchKnownAccount(session, "a", answer({ paused: false, source: { site: "x", account: "alice", reused: true } }))).toEqual({ site: "x", account: "alice", reused: true });
    // Nothing known, which is why it is asked.
    expect(await fetchKnownAccount(session, "a", answer({ paused: false, source: {} }))).toEqual({});
    // A site a newer PC adds.
    expect(await fetchKnownAccount(session, "a", answer({ source: { site: "myspace", account: "alice" } }))).toEqual({ account: "alice" });
    expect(await fetchKnownAccount(session, "a", answer({ paused: false }))).toBeNull();
    expect((await fetchAccountFacts(session, "a", answer({ paused: false }))).needsAccount).toBeUndefined();
    expect((await fetchAccountFacts(session, "a", answer({ paused: false, needsAccount: true }))).needsAccount).toBe(true);
  });

  it("says what was set and what the next update does, or the PC's own reason", async () => {
    const linked = { site: "instagram" as const, account: "alice" };
    const said = await setAccount(session, "album", linked, answer({ ok: true, folder: "album", linked, reads: "all" }));
    expect(said).toContain("reads the whole account once");
    expect(await setAccount(session, "album", linked, answer({ ok: true, folder: "album", linked }))).not.toContain("whole account");
    await expect(setAccount(session, "album", linked, answer({ ok: false, error: "album is downloading." }, 409))).rejects.toThrow("album is downloading.");
  });

  it("is offered only where the PC can be told and has the folder", () => {
    const may = { ...NO_PHONE_ACCESS, canManageFiles: true };
    expect(whyNotSet(false, may, null)).toBeNull();
    // Away it waits for the PC, by what the PC allowed last.
    expect(whyNotSet(true, NO_PHONE_ACCESS, ["canManageFiles"])).toBeNull();
    for (const [away, access, onlyHere] of [[true, may, false], [false, NO_PHONE_ACCESS, false], [false, may, true]] as const) expect(whyNotSet(away, access, [], onlyHere)).toBeTruthy();
  });
});

const name = fc.stringMatching(/^[a-z]{1,8}$/);
holds("a search finds an album by its folder and by its account's name", [fc.uniqueArray(name, { minLength: 1, maxLength: 8 }), name], (names, typed) => {
  const cards = names.map((account) => ({ folder: `${account}_instagram`, site: "instagram", account, files: 1, bytes: 1 }) as AlbumCard);
  const found = matchingCards(cards, typed).map((card) => card.account);
  expect([...found].sort()).toEqual(names.filter((account) => `${account}_instagram`.includes(typed)).sort());
  for (const card of cards) expect(matchingCards(cards, card.folder)).toContain(card);
});
