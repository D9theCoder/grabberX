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
});
