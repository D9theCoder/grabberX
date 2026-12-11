import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfflineIndexResponse } from "@/lib/offline";
import {
  copySource,
  deleteBatches,
  deleteFiles,
  fetchAccess,
  fetchListing,
  fetchPlan,
  offlineThumbSource,
  onlineThumbSource,
  originalSource,
  pair,
  REACH_TIMEOUT_MS,
  saveFavorites,
  thumbSources,
} from "./api";
import type { Fetch } from "./api";

const session = { baseUrl: "http://192.168.1.10:3211", token: "secret" };
const LINK = "https://192.168.1.10:3211/m/pair#abcdefghijklmnopqrstuvwxy2";

function answering(...responses: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl: Fetch = async (url, init = {}) => {
    calls.push({ url, init });
    return responses.shift()!;
  };
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const index = (over: Partial<OfflineIndexResponse> = {}): OfflineIndexResponse => ({
  ok: true,
  enabled: true,
  version: "v1",
  generatedAt: "2026-01-01T00:00:00Z",
  incremental: false,
  accounts: [],
  files: [],
  totalFiles: 0,
  ...over,
});

afterEach(() => vi.useRealTimers());

describe("pair", () => {
  it("posts the code as JSON over HTTP and keeps the session from the cookie", async () => {
    const { fetchImpl, calls } = answering(
      json({ ok: true }, 200, { "set-cookie": "gather_m=abc_DEF-123; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000" }),
    );
    await expect(pair(LINK, fetchImpl)).resolves.toEqual({ baseUrl: "http://192.168.1.10:3211", token: "abc_DEF-123" });
    expect(calls[0]!.url).toBe("http://192.168.1.10:3211/m/api/pair");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ token: "abcdefghijklmnopqrstuvwxy2" });
  });

  it("shows the PC's reason when a code is refused, as a refusal and not an ended session", async () => {
    const { fetchImpl } = answering(json({ ok: false, error: "That code didn't work. Make a new one on the PC." }, 401));
    await expect(pair(LINK, fetchImpl)).rejects.toMatchObject({ kind: "refused", message: "That code didn't work. Make a new one on the PC." });
  });
});

describe("fetchAccess", () => {
  it("gives up after a few seconds on a PC that never answers", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    const silent: Fetch = (_url, init) => {
      signal = init?.signal;
      return new Promise(() => {});
    };
    const result = expect(fetchAccess(session, silent)).rejects.toMatchObject({ kind: "unreachable" });
    await vi.advanceTimersByTimeAsync(REACH_TIMEOUT_MS);
    await result;
    expect(signal?.aborted).toBe(true);
  });

  it("sends the session cookie itself and says when the phone was unpaired", async () => {
    const { fetchImpl, calls } = answering(json({ ok: false, error: "Pair this phone from grabberX on the PC first." }, 401));
    await expect(fetchAccess(session, fetchImpl)).rejects.toMatchObject({ kind: "unauthorized" });
    expect(calls[0]!.init.headers).toEqual({ cookie: "gather_m=secret" });
    expect(calls[0]!.init.credentials).toBe("omit");
  });
});

describe("phone permissions", () => {
  it("treats a switch the PC doesn't mention as off", async () => {
    const { fetchImpl } = answering(json({ ok: true, access: { canFavorite: true } }));
    await expect(fetchAccess(session, fetchImpl)).resolves.toEqual({
      canDownload: false,
      canFavorite: true,
      canManageRuns: false,
      canManageFiles: false,
      canChangeSettings: false,
    });
  });
});

describe("fetchPlan", () => {
  it("asks for the whole plan first and for changes after that", async () => {
    const { fetchImpl, calls } = answering(json({}), json({}));
    await fetchPlan(session, null, fetchImpl);
    await fetchPlan(session, { epoch: "e 1", seq: 7 }, fetchImpl);
    expect(calls.map((call) => call.url)).toEqual([
      `${session.baseUrl}/m/api/offline/plan`,
      `${session.baseUrl}/m/api/offline/plan?since=7&epoch=e%201`,
    ]);
  });
});

describe("saveFavorites", () => {
  it("posts JSON the PC accepts and passes its refusal on", async () => {
    const { fetchImpl, calls } = answering(json({ ok: false, error: "Favorites are read-only on this phone." }, 403));
    await expect(saveFavorites(session, "alpha", ["123"], true, fetchImpl)).rejects.toMatchObject({
      kind: "refused",
      message: "Favorites are read-only on this phone.",
    });
    expect(calls[0]!.url).toBe(`${session.baseUrl}/m/api/favorites`);
    expect(calls[0]!.init.headers).toEqual({ cookie: "gather_m=secret", "content-type": "application/json" });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ account: "alpha", keys: ["123"], on: true });
  });
});

describe("deleting", () => {
  const paths = (count: number, length = 0) => Array.from({ length: count }, (_, i) => `Image/${"x".repeat(length)}${i}.jpg`);

  it("keeps each request under the PC's file and body limits, losing nothing", () => {
    for (const list of [paths(1200), paths(600, 200)]) {
      const batches = deleteBatches("alpha", list);
      expect(batches.flat()).toEqual(list);
      for (const batch of batches) {
        expect(batch.length).toBeLessThanOrEqual(500);
        expect(JSON.stringify({ action: "files.delete", account: "alpha", paths: batch }).length).toBeLessThan(16 * 1024);
      }
    }
  });

  it("sends files.delete and reports what went and what stayed", async () => {
    const { fetchImpl, calls } = answering(json({ ok: true, deleted: ["Image/1.jpg"], failed: ["Image/2.jpg"] }));
    await expect(deleteFiles(session, "alpha", ["Image/1.jpg", "Image/2.jpg"], fetchImpl)).resolves.toEqual({
      deleted: ["Image/1.jpg"],
      failed: 1,
      error: null,
    });
    expect(calls[0]!.url).toBe(`${session.baseUrl}/m/api/act`);
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ action: "files.delete", account: "alpha" });
  });

  it("keeps what was deleted when a later request fails", async () => {
    const list = paths(600);
    const first = deleteBatches("alpha", list)[0]!;
    const { fetchImpl } = answering(json({ ok: true, deleted: first }), json({ ok: false, error: "Not allowed." }, 403));
    const result = await deleteFiles(session, "alpha", list, fetchImpl);
    expect(result.deleted).toEqual(first);
    expect(result.failed).toBe(600 - first.length);
    expect(result.error).toBe("Not allowed.");
  });
});

describe("fetchListing", () => {
  const previous = { version: "v1", fetchedAt: 0, accounts: [], files: [] };

  it("asks only for changes and accepts that there are none", async () => {
    const { fetchImpl, calls } = answering(new Response(null, { status: 304 }));
    await expect(fetchListing(session, previous, fetchImpl)).resolves.toEqual({ kind: "unchanged" });
    expect(calls[0]!.url).toBe(`${session.baseUrl}/m/api/offline/index?since=v1`);
    expect(calls[0]!.init.headers).toMatchObject({ "if-none-match": '"v1"' });
  });

  it("reports that phone access is off on the PC", async () => {
    const { fetchImpl } = answering(json(index({ enabled: false, version: "disabled" })));
    await expect(fetchListing(session, previous, fetchImpl)).resolves.toEqual({ kind: "disabled" });
  });

  it("asks for everything again when the changes don't add up", async () => {
    const { fetchImpl, calls } = answering(
      json(index({ version: "v2", incremental: true, totalFiles: 5 })),
      json(index({ version: "v2" })),
    );
    await expect(fetchListing(session, previous, fetchImpl)).resolves.toMatchObject({ kind: "listing", listing: { version: "v2" } });
    expect(calls[1]!.url).toBe(`${session.baseUrl}/m/api/offline/index`);
  });
});

describe("media sources", () => {
  const file = { account: "an account", folder: "Image/2025", filename: "1_1.jpg", v: "ab-cd" };

  it("builds the thumbnail and original URLs the gateway serves, with the cookie", () => {
    const query = "account=an+account&path=Image%2F2025%2F1_1.jpg&v=ab-cd";
    expect(offlineThumbSource(session, file)).toEqual({
      uri: `${session.baseUrl}/m/api/offline/thumb?${query}`,
      headers: { cookie: "gather_m=secret" },
      cacheKey: `thumb:/m/api/offline/thumb?${query}`,
    });
    expect(originalSource(session, file).uri).toBe(`${session.baseUrl}/api/media?${query}`);
  });

  it("asks for the PC grid's 480 px thumbnail while online", () => {
    const path = "/api/media?account=an+account&path=Image%2F2025%2F1_1.jpg&thumb=480&v=ab-cd";
    expect(onlineThumbSource(session, file)).toEqual({
      uri: `${session.baseUrl}${path}`,
      headers: { cookie: "gather_m=secret" },
      cacheKey: `thumb480:${path}`,
    });
  });

  it("tries the sharp thumbnail first while online, and the saved one first while away", () => {
    const image = { ...file, kind: "image" as const };
    const video = { ...file, kind: "video" as const };
    const sharp = onlineThumbSource(session, file);
    const small = offlineThumbSource(session, file);
    const saved = { uri: "file:///thumbs/1" };

    expect(thumbSources(session, image, saved.uri, false)).toEqual([sharp, saved, originalSource(session, file)]);
    expect(thumbSources(session, image, null, false)).toEqual([sharp, originalSource(session, file)]);
    expect(thumbSources(session, video, saved.uri, false)).toEqual([sharp, saved, small]);
    expect(thumbSources(session, video, null, false)).toEqual([sharp, small]);
    expect(thumbSources(session, image, saved.uri, true)).toEqual([saved, sharp, small]);
    expect(thumbSources(session, video, null, true)).toEqual([sharp, small]);
  });

  it("asks for a copy by the path inside the account", () => {
    expect(copySource(session, { account: "an account", path: "Image/2025/1_1.jpg", v: "ab-cd" }).uri).toBe(
      `${session.baseUrl}/m/api/offline/file?account=an+account&path=Image%2F2025%2F1_1.jpg&v=ab-cd`,
    );
  });

  it("keeps the cache key when the PC's address changes", () => {
    const moved = { ...session, baseUrl: "http://10.0.0.2:3211" };
    expect(offlineThumbSource(moved, file).cacheKey).toBe(offlineThumbSource(session, file).cacheKey);
    expect(onlineThumbSource(moved, file).cacheKey).toBe(onlineThumbSource(session, file).cacheKey);
  });
});
