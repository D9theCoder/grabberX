// The downloads the installer is built from, each pinned by its SHA-256.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

export async function download(url) {
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** `url`, or the file at `seed` on a machine that already has it, refused unless it matches the pin. */
export async function pinned(url, seed, expected, refusal) {
  const bytes = seed ? await readFile(seed) : await download(url);
  if (sha256(bytes) !== expected) throw new Error(`${refusal} Refusing to ship it.`);
  return bytes;
}
