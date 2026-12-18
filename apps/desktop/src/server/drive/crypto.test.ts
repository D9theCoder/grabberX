import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import { sealedSize } from "@grabberx/shared/lib/drive-remote";
import {
  BLOCK_BYTES,
  decryptStream,
  DriveIntegrityError,
  fileCipher,
  HEADER_BYTES,
  newDriveKey,
  openRecord,
  parseRecoveryCode,
  recoveryCodeOf,
  SALT_BYTES,
  sealRecord,
} from "@/server/drive/crypto";
import type { FileCipher } from "@/server/drive/crypto";

/** Small blocks keep the cases quick; the block size is part of every file's layout. */
const BLOCK = 1024;
const STRIDE = BLOCK + 16;
const key = newDriveKey();

function cipherFor(size: number, options: { thumbBytes?: number; salt?: Buffer; by?: typeof key } = {}) {
  const { thumbBytes = 0, salt = randomBytes(SALT_BYTES), by = key } = options;
  return fileCipher(by, salt, { size, thumbBytes, blockBytes: BLOCK });
}

function encrypt(cipher: FileCipher, plain: Buffer, thumbnail: Buffer = Buffer.alloc(0)): Buffer {
  const { blockBytes } = cipher.layout;
  const blocks = Array.from({ length: cipher.blocks }, (_, index) =>
    cipher.sealBlock(index, plain.subarray(index * blockBytes, (index + 1) * blockBytes)),
  );
  return Buffer.concat([cipher.header, thumbnail, ...blocks]);
}

/** Decrypts a whole encrypted file that arrives in pieces of `piece` bytes. */
async function decrypt(cipher: FileCipher, sealed: Buffer, piece = 4096): Promise<Buffer> {
  const pieces = Array.from({ length: Math.ceil(sealed.length / piece) }, (_, i) => sealed.subarray(i * piece, (i + 1) * piece));
  const out: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      out.push(chunk);
      callback();
    },
  });
  await pipeline(Readable.from(pieces), decryptStream(cipher), sink);
  return Buffer.concat(out);
}

const refused = (promise: Promise<unknown>) => expect(promise).rejects.toThrow(DriveIntegrityError);
const throwsIntegrity = (run: () => unknown) => expect(run).toThrow(DriveIntegrityError);
/** The nth sealed block of an encrypted file without a thumbnail. */
const blockOf = (sealed: Buffer, index: number) => sealed.subarray(HEADER_BYTES + index * STRIDE, HEADER_BYTES + (index + 1) * STRIDE);

function flipped(data: Buffer, at: number): Buffer {
  const copy = Buffer.from(data);
  copy[at] = copy[at]! ^ 1;
  return copy;
}

describe("encrypted Drive file format", () => {
  it("round-trips files around every block boundary, however the bytes arrive", async () => {
    for (const size of [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK + 5]) {
      const plain = randomBytes(size);
      const cipher = cipherFor(size);
      const sealed = encrypt(cipher, plain);
      expect(sealed.length).toBe(sealedSize(cipher.layout));
      for (const piece of [1, 7, STRIDE, 100_000]) expect((await decrypt(cipher, sealed, piece)).equals(plain)).toBe(true);
    }
  });

  it("maps any byte range of the file to one byte range of the encrypted file", () => {
    const plain = randomBytes(5 * BLOCK + 300);
    const cipher = cipherFor(plain.length, { thumbBytes: 77 });
    const sealed = encrypt(cipher, plain, randomBytes(77));
    const end = plain.length - 1;
    for (const [from_, to_] of [[0, 0], [0, BLOCK - 1], [BLOCK - 1, BLOCK], [BLOCK, 3 * BLOCK - 1],
      [2 * BLOCK + 10, 4 * BLOCK + 10], [end, end], [5 * BLOCK - 1, end]] as const) {
      const { first, last, from, to } = cipher.span(from_, to_);
      const opened = cipher.openBlocks(first, last, sealed.subarray(from, to + 1));
      const skip = from_ - first * BLOCK;
      expect(opened.subarray(skip, skip + to_ - from_ + 1).equals(plain.subarray(from_, to_ + 1))).toBe(true);
      // No more than the blocks the range touches.
      expect(to - from + 1).toBeLessThanOrEqual((last - first + 1) * STRIDE);
    }
  });

  it("uses 64 KiB blocks behind a 64-byte header", () => {
    const layout = { size: 10 * BLOCK_BYTES, thumbBytes: 0, blockBytes: BLOCK_BYTES };
    const cipher = fileCipher(key, randomBytes(SALT_BYTES), layout);
    expect(cipher.header.length).toBe(HEADER_BYTES);
    expect(cipher.header.subarray(0, 4).toString("latin1")).toBe("GBXE");
    expect(cipher.span(3 * BLOCK_BYTES, 3 * BLOCK_BYTES)).toMatchObject({ from: HEADER_BYTES + 3 * (BLOCK_BYTES + 16) });
  });

  it("refuses a changed, missing, moved or borrowed block", async () => {
    const plain = randomBytes(3 * BLOCK);
    const cipher = cipherFor(plain.length);
    const sealed = encrypt(cipher, plain);
    const changed = flipped(sealed, HEADER_BYTES + STRIDE + 5);
    expect(cipher.openBlocks(0, 0, blockOf(changed, 0))).toEqual(plain.subarray(0, BLOCK));
    throwsIntegrity(() => cipher.openBlock(1, blockOf(changed, 1)));
    for (const damaged of [
      changed,
      sealed.subarray(0, sealed.length - STRIDE),
      sealed.subarray(0, sealed.length - 1),
      Buffer.concat([sealed, blockOf(sealed, 0)]),
    ]) {
      await refused(decrypt(cipher, damaged));
    }
    throwsIntegrity(() => cipher.openBlock(0, blockOf(sealed, 1)));
    throwsIntegrity(() => cipher.openBlock(0, blockOf(encrypt(cipherFor(plain.length), plain), 0)));
  });

  it("authenticates the header, so the stated size can't be changed, and opens only with the right key", async () => {
    const plain = randomBytes(2 * BLOCK);
    const salt = randomBytes(SALT_BYTES);
    const cipher = cipherFor(plain.length, { salt });
    const sealed = encrypt(cipher, plain);
    await refused(decrypt(cipher, flipped(sealed, 16)));
    // Even a reader told the file is shorter can't open the first block.
    throwsIntegrity(() => cipherFor(BLOCK, { salt }).openBlock(0, blockOf(sealed, 0)));
    await refused(decrypt(cipherFor(plain.length, { salt, by: newDriveKey() }), sealed));
  });

  it("seals the thumbnail and records with fresh nonces", () => {
    const thumbnail = randomBytes(500);
    const cipher = cipherFor(10, { thumbBytes: 528 });
    const first = cipher.sealThumbnail(thumbnail);
    expect(first.length).toBe(528);
    expect(cipher.sealThumbnail(thumbnail).equals(first)).toBe(false);
    expect(cipher.openThumbnail(first).equals(thumbnail)).toBe(true);
    throwsIntegrity(() => cipher.openThumbnail(flipped(first, 40)));

    const salt = randomBytes(SALT_BYTES);
    const record = sealRecord(key, salt, "file", { p: "Image/1.png" });
    expect(record.includes("Image")).toBe(false);
    expect(openRecord(key, salt, "file", record)).toEqual({ p: "Image/1.png" });
    throwsIntegrity(() => openRecord(key, salt, "folder", record));
    throwsIntegrity(() => openRecord(newDriveKey(), salt, "file", record));
  });
});

describe("recovery key", () => {
  it("is 14 groups of 4 and stands for exactly its key, however it is typed back", () => {
    const code = recoveryCodeOf(key.secret);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}$/);
    const sloppy = ` ${code.toLowerCase().replaceAll("-", " ").replaceAll("1", "l").replaceAll("0", "o")} `;
    for (const typed of [code, sloppy]) expect(parseRecoveryCode(typed)?.equals(key.secret)).toBe(true);
  });

  it("is refused when mistyped", () => {
    const code = recoveryCodeOf(key.secret);
    const other = (char: string) => (char === "2" ? "3" : "2");
    for (const typed of [`${code.slice(0, -1)}${other(code.at(-1)!)}`, `${other(code[0]!)}${code.slice(1)}`, code.slice(0, -1), ""]) {
      expect(parseRecoveryCode(typed), typed).toBeNull();
    }
  });
});
