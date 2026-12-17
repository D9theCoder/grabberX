import { describe, expect, it } from "vitest";
import { fetchUpdates } from "./api";

const session = { baseUrl: "http://pc.test", token: "t" };
const answer = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
const account = { folder: "alice", upToDate: false, lastRunFailed: false, paused: true };

describe("fetchUpdates", () => {
  it("reads the accounts and the PC's check in one go", async () => {
    const check = { status: "done", total: 1, checked: 1, cancelled: false, results: [{ folder: "alice", state: "stale", newFiles: 3, more: false }] };
    const read = await fetchUpdates(session, answer({ accounts: [account], check }));
    expect(read.accounts?.[0]?.paused).toBe(true);
    expect(read.check).toEqual(check);
  });

  it("says a PC too old to share its check has none, and keeps the accounts", async () => {
    const read = await fetchUpdates(session, answer({ accounts: [account] }));
    expect(read.check).toBeNull();
    expect(read.accounts).toHaveLength(1);
  });

  it("drops a result of a kind it doesn't know, not the whole check", async () => {
    const check = { status: "checking", total: 2, checked: 1, results: [{ folder: "bob", state: "someday" }, { folder: "alice", state: "current" }] };
    const read = await fetchUpdates(session, answer({ accounts: [], check }));
    expect(read.check).toEqual({ ...check, results: [{ folder: "alice", state: "current" }] });
  });
});
