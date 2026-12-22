import { KEPT_COPY_HEADER } from "@grabberx/shared/lib/offline";
import { describe, expect, it } from "vitest";
import { PC_LIMITS_BEFORE } from "@grabberx/shared/lib/at-once";
import { fetchAccess, probeKeptCopy } from "./api";

const session = { baseUrl: "http://pc.test", token: "t" };
const answer = (status: number, headers: Record<string, string> = {}, body: string | null = null) =>
  (async () => new Response(body, { status, headers })) as unknown as typeof fetch;
const probe = (status: number, headers?: Record<string, string>) => probeKeptCopy(session, "http://pc.test/m/api/media/copy", answer(status, headers));

describe("probeKeptCopy", () => {
  it("reads the state, the size and how long to wait", async () => {
    expect(await probe(200, { [KEPT_COPY_HEADER]: "ready", "content-length": "1000" })).toMatchObject({ state: "ready", bytes: 1000 });
    expect(await probe(202, { [KEPT_COPY_HEADER]: "preparing", "retry-after": "90" })).toMatchObject({ state: "preparing", retryAfterMs: 90_000 });
    expect(await probe(202, { [KEPT_COPY_HEADER]: "preparing", "retry-after": "soon" })).toMatchObject({ retryAfterMs: 0 });
  });

  it("tells a PC without the route from one that refuses a file in words this app doesn't know", async () => {
    expect(await probe(404)).toMatchObject({ state: null, status: 404 });
    expect(await probe(404, { [KEPT_COPY_HEADER]: "missing" })).toMatchObject({ state: "missing" });
    expect(await probe(410, { [KEPT_COPY_HEADER]: "someday" })).toMatchObject({ state: "missing" });
  });
});

describe("fetchAccess", () => {
  it("counts every switch a PC doesn't mention as off", async () => {
    const access = await fetchAccess(session, answer(200, {}, JSON.stringify({ access: { canFavorite: true } })));
    expect(access.canManageFiles).toBe(false);
    expect(access.canUseDrive).toBe(false);
  });

  it("reads how much the PC takes at once, and goes by what older ones took when it doesn't say", async () => {
    const said = (limits?: unknown) => fetchAccess(session, answer(200, {}, JSON.stringify({ access: {}, limits })));
    expect((await said({ transfers: 128, parallel: 128 })).limits).toEqual({ transfers: 128, parallel: 128 });
    expect((await said()).limits).toEqual(PC_LIMITS_BEFORE);
  });

  it("says the phone is no longer known only for a 401", async () => {
    await expect(fetchAccess(session, answer(401, {}, "{}"))).rejects.toMatchObject({ kind: "unauthorized" });
    await expect(fetchAccess(session, answer(500, {}, "{}"))).rejects.not.toMatchObject({ kind: "unauthorized" });
  });
});
