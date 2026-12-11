import { describe, expect, it } from "vitest";
import { PHONE_ACT_BODY_BYTES, PHONE_DELETE_BATCH, phoneActionSchema, phoneDeleteBatches } from "@/lib/mobile-actions";

const account = "someaccount";
const request = (paths: string[]) => ({ action: "files.delete" as const, account, paths });
const bytesOf = (paths: string[]) => new TextEncoder().encode(JSON.stringify(request(paths))).length;

describe("phoneDeleteBatches", () => {
  it("keeps every request within what the PC accepts, with ordinary X file names", () => {
    const paths = Array.from({ length: 1200 }, (_, i) => `Image/19000000000000${String(i).padStart(5, "0")}_1.jpg`);
    expect(bytesOf(paths.slice(0, PHONE_DELETE_BATCH))).toBeGreaterThan(PHONE_ACT_BODY_BYTES);

    const batches = phoneDeleteBatches(account, paths);
    expect(batches.flat()).toEqual(paths);
    for (const batch of batches) {
      expect(bytesOf(batch)).toBeLessThanOrEqual(PHONE_ACT_BODY_BYTES);
      expect(phoneActionSchema.safeParse(request(batch)).success).toBe(true);
    }
  });

  it("counts bytes, not characters", () => {
    const paths = Array.from({ length: 600 }, (_, i) => `Image/写真のとても長いファイル名_${i}.jpg`);
    for (const batch of phoneDeleteBatches(account, paths)) expect(bytesOf(batch)).toBeLessThanOrEqual(PHONE_ACT_BODY_BYTES);
  });

  it("caps the number of files when the names are short", () => {
    const paths = Array.from({ length: 1001 }, (_, i) => String(i));
    expect(phoneDeleteBatches(account, paths).map((batch) => batch.length)).toEqual([500, 500, 1]);
  });

  it("makes no request for nothing", () => {
    expect(phoneDeleteBatches(account, [])).toEqual([]);
  });
});
