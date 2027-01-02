import { expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { put, fileSandbox } from "@/test/kit";

const GB = 1024 ** 3;
const drive = vi.hoisted(() => ({ sizes: [] as number[], fetched: [] as string[], file: "" }));
vi.mock("@/server/media", async (original) => {
  const actual = await original<typeof import("@/server/media")>();
  return { ...actual, statMediaFile: async () => { throw new actual.MediaPathError("That file doesn't exist.", 404); } };
});
vi.mock("@/server/drive/settings", async (original) => ({ ...(await original<object>()), isDriveEnabled: async () => true }));
vi.mock("@/server/drive/catalog", async (original) => ({ ...(await original<object>()), findDriveFile: async (_account: string, path: string) => ({ name: path, fileId: path, size: drive.sizes[Number.parseInt(path)], mtimeMs: 0 }) }));
vi.mock("@/server/drive/cache", async (original) => ({ ...(await original<object>()), getCachedOrFetchDriveFile: async ({ fileId }: { fileId: string }) => (drive.fetched.push(fileId), drive.file) }));

const box = fileSandbox();
const { POST } = await import("@/app/api/media/zip/route");

holds("files that are only on Google Drive are fetched for a zip that can be made, and not one of them for a zip that can't", [fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 5 })], async (tenths) => {
  drive.file = await put(box.media, "fetched.jpg", "x");
  drive.fetched = [];
  drive.sizes = tenths.map((size) => Math.round((size / 10) * GB));
  const form = new FormData();
  form.set("account", "alice");
  for (const index of tenths.keys()) form.append("name", `${index}.jpg`);
  const response = await POST(new Request("http://127.0.0.1/api/media/zip", { method: "POST", body: form }));
  await response.body?.cancel();
  const fits = drive.sizes.reduce((sum, size) => sum + size, 0) <= 0xffffffff - 64 * 1024 * 1024;
  expect([response.status, drive.fetched.length]).toEqual(fits ? [200, tenths.length] : [413, 0]);
}, { runs: 40 });
