import type { OwnFileAnswer } from "@grabberx/shared/lib/own-upload";
import { fc, holds } from "@grabberx/shared/testing/property";
import { describe, expect, it } from "vitest";
import { outboxAsPhoneFiles, outboxRenamed, parseOutbox, sendOutboxFile, withJob, withoutUploads } from "./outbox";
import type { Outbox, OutboxJob } from "./outbox";
import { mergePhoneFiles } from "./phone-files";

const hex = (at: number) => at.toString(16).padStart(8, "0") + "0".repeat(24);
const file = (at: number, size = 10) => ({ upload: hex(at), name: "IMG 1.jpg", size, modified: 5 });
const job = (id: string, folder: string, files: OutboxJob["files"], more: Partial<OutboxJob> = {}): OutboxJob => ({ id, at: 1, folder, files, state: "waiting", ...more });

describe("files that wait for the PC", () => {
  holds("a file arrives whole and once, however often the connection goes, the app restarts or an answer is lost", [fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: 9 }), fc.array(fc.constantFrom("fine", "gone", "answer lost", "busy"), { maxLength: 25 })], async (size, partBytes, luck) => {
    let part = 0;
    let arrived = 0;
    const one = file(1, size);
    const send = async (query: string, from: number, to: number): Promise<OwnFileAnswer | null> => {
      const now = luck.shift() ?? "fine";
      if (now === "gone") return null;
      if (now === "busy") return { ok: false, status: 409, error: "busy", busy: true };
      const params = new URLSearchParams(query);
      expect(params.get("upload")).toBe(one.upload);
      expect(Number(params.get("offset"))).toBe(from);
      let answer: OwnFileAnswer;
      if (arrived > 0) answer = { ok: true, done: true, added: true };
      else if (from !== part) answer = { ok: true, done: false, have: part };
      else if ((part += to - from) < size) answer = { ok: true, done: false, have: part };
      else {
        expect(part).toBe(size);
        arrived += 1;
        answer = { ok: true, done: true, added: true };
      }
      return now === "answer lost" ? null : answer;
    };
    // Each try is as after a restart: it knows nothing but the file.
    let sent = await sendOutboxFile("trip", one, partBytes, send);
    for (let tries = 0; sent.state !== "done" && tries < 40; tries += 1) {
      expect(["away", "later"]).toContain(sent.state);
      sent = await sendOutboxFile("trip", one, partBytes, send);
    }
    expect(sent).toEqual({ state: "done", added: true });
    expect(arrived).toBe(1);
  });

  it("shows them in the library at once, two of one name as two, and leaves out exactly what arrived", () => {
    const outbox: Outbox = withJob(withJob([], job("1", "trip", [file(1), file(2)], { make: { linked: { site: "x", account: "me" } } })), job("2", "Trip", [file(3)]));
    expect(outbox).toHaveLength(1);
    const kept = parseOutbox(JSON.stringify(outbox));
    expect(kept).toEqual(outbox);
    const listing = mergePhoneFiles(null, outboxAsPhoneFiles(kept, (one) => `file:///${one.upload}`))!;
    expect(listing.accounts.map(({ folder, imageCount, site }) => [folder, imageCount, site])).toEqual([["trip", 3, "x"]]);
    expect(new Set(listing.files.map(({ id }) => id)).size).toBe(3);
    mergePhoneFiles(null, []);
    expect(withoutUploads(kept, new Set([hex(1), hex(3)]))[0]!.files).toEqual([file(2)]);
    expect(withoutUploads(kept, new Set([hex(1), hex(2), hex(3)]))).toEqual([]);
    // A folder still to be made has no name on the PC that could have changed.
    expect(outboxRenamed(kept, "trip", "tour")[0]!.folder).toBe("trip");
    expect(outboxRenamed([job("3", "trip", [file(4)])], "Trip", "tour")[0]!.folder).toBe("tour");
  });
});
