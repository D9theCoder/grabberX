import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { removeRetiredEngine } from "@/server/smooth/retired-engine";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "gx-engine-"));
  process.env.GATHER_HOME = home;
});
afterEach(async () => {
  delete process.env.GATHER_HOME;
  await rm(home, { recursive: true, force: true });
});

const put = async (...path: string[]) => {
  await mkdir(join(home, ...path.slice(0, -1)), { recursive: true });
  await writeFile(join(home, ...path), "x");
};

it("frees the engine's folder, and leaves what isn't the engine's", async () => {
  await put("ai", "python", "cpython", "python.exe");
  await put("ai", "models", "rife.pkl");
  await put("ai", "ready.json");
  await removeRetiredEngine();
  expect(await readdir(home)).toEqual([]);

  await put("ai", "models", "mine.bin");
  await removeRetiredEngine();
  expect(await readdir(join(home, "ai"))).toEqual(["models"]);
  await put("ai", "uv", "uv.exe");
  await put("ai", "notes.txt");
  await removeRetiredEngine();
  expect(await readdir(join(home, "ai"))).toEqual(["notes.txt"]);
});
