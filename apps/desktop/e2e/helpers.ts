import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Locator, Page } from "@playwright/test";
import { expect, test as base } from "@playwright/test";

export { expect };

/** Every test fails on an uncaught error in the browser, not only the ones about rendering. */
export const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

/** A solid-colour PNG built by hand, so the test needs no image library. */
export function solidPng(width = 160, height = 120, [r, g, b]: [number, number, number] = [90, 90, 140]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const mediaPath = (...parts: string[]) => join(process.env.GATHER_MEDIA_ROOT!, ...parts);
export const clip = () => readFile(join(__dirname, "fixtures", "clip.webm"));

/** An account the library lists, with these files (paths inside its folder). */
export async function makeAccount(account: string, files: Record<string, Buffer | string> = {}): Promise<void> {
  for (const [path, data] of Object.entries({ "archive.sqlite3": "", ...files })) {
    const full = mediaPath(account, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, data);
  }
}

export const removeAccount = (account: string) =>
  rm(mediaPath(account), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });

/** An account for every test around this call. */
export function accountFor(account: string, files: () => Promise<Record<string, Buffer | string>>): void {
  test.beforeAll(async () => makeAccount(account, await files()));
  test.afterAll(() => removeAccount(account));
}

/** A JSON file of the server's state folder, or null before it is written. */
export const stored = (name: string) =>
  readFile(join(process.env.GATHER_HOME!, name), "utf8").then(JSON.parse, () => null);

export async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

export const chooseGlass = (page: Page) => page.addInitScript(() => localStorage.setItem("gather-look", "glass"));
export const chooseShadcn = (page: Page) => page.addInitScript(() => localStorage.setItem("gather-look", "shadcn"));

/** Flips a switch and back, checking that each save shows. */
export async function flipTwice(toggle: Locator): Promise<void> {
  const before = await toggle.getAttribute("aria-checked");
  await toggle.click();
  await expect(toggle).not.toHaveAttribute("aria-checked", before!);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", before!);
}
