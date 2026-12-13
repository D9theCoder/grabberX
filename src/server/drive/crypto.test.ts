import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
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
  sealedSize,
  sealRecord,
} from "@/server/drive/crypto";
import type { FileCipher } from "@/server/drive/crypto";

/** Small blocks keep the cases quick; the block size is part of every file's layout. */
const BLOCK = 1024;
const SIZES = [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK + 5];

const key = newDriveKey();

function cipherFor(size: number, options: { thumbBytes?: number; blockBytes?: number; salt?: Buffer; by?: typeof key } = {}) {
  const { thumbBytes = 0, blockBytes = BLOCK, salt = randomBytes(SALT_BYTES), by = key } = options;
  return fileCipher(by, salt, { size, thumbBytes, blockBytes });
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
  await pipeline(
    Readable.from(pieces),
    decryptStream(cipher),
    new Writable({
      write(chunk: Buffer, _encoding, callback) {
        out.push(chunk);
        callback();
      },
    }),
  );
  return Buffer.concat(out);
}

function flipped(data: Buffer, at: number): Buffer {
  const copy = Buffer.from(data);
  copy[at] = copy[at]! ^ 1;
  return copy;
}

describe("encrypted Drive file format", () => {
  it("round-trips files around every block boundary, however the bytes arrive", async () => {
    for (const size of SIZES) {
      const plain = randomBytes(size);
      const cipher = cipherFor(size);
      const sealed = encrypt(cipher, plain);
      expect(sealed.length).toBe(sealedSize(cipher.layout));
      for (const piece of [1, 7, BLOCK + 16, 100_000]) {
        expect((await decrypt(cipher, sealed, piece)).equals(plain)).toBe(true);
      }
    }
  });

  it("maps any byte range of the file to one byte range of the encrypted file", () => {
    const plain = randomBytes(5 * BLOCK + 300);
    const cipher = cipherFor(plain.length, { thumbBytes: 77 });
    const sealed = encrypt(cipher, plain, randomBytes(77));
    const ranges = [
      [0, 0],
      [0, BLOCK - 1],
      [BLOCK - 1, BLOCK],
      [BLOCK, 3 * BLOCK - 1],
      [2 * BLOCK + 10, 4 * BLOCK + 10],
      [plain.length - 1, plain.length - 1],
      [5 * BLOCK - 1, plain.length - 1],
    ] as const;
    for (const [start, end] of ranges) {
      const { first, last, from, to } = cipher.span(start, end);
      const opened = cipher.openBlocks(first, last, sealed.subarray(from, to + 1));
      const skip = start - first * BLOCK;
      expect(opened.subarray(skip, skip + end - start + 1).equals(plain.subarray(start, end + 1))).toBe(true);
      // No more than the blocks the range touches.
      expect(to - from + 1).toBeLessThanOrEqual((last - first + 1) * (BLOCK + 16));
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
    const stride = BLOCK + 16;
    const block = (index: number) => sealed.subarray(HEADER_BYTES + index * stride, HEADER_BYTES + (index + 1) * stride);

    const changed = flipped(sealed, HEADER_BYTES + stride + 5);
    expect(cipher.openBlocks(0, 0, changed.subarray(HEADER_BYTES, HEADER_BYTES + stride))).toEqual(plain.subarray(0, BLOCK));
    expect(() => cipher.openBlock(1, changed.subarray(HEADER_BYTES + stride, HEADER_BYTES + 2 * stride))).toThrow(
      DriveIntegrityError,
    );
    await expect(decrypt(cipher, changed)).rejects.toThrow(DriveIntegrityError);

    await expect(decrypt(cipher, sealed.subarray(0, sealed.length - stride))).rejects.toThrow(DriveIntegrityError);
    await expect(decrypt(cipher, sealed.subarray(0, sealed.length - 1))).rejects.toThrow(DriveIntegrityError);
    await expect(decrypt(cipher, Buffer.concat([sealed, block(0)]))).rejects.toThrow(DriveIntegrityError);
    expect(() => cipher.openBlock(0, block(1))).toThrow(DriveIntegrityError);

    const other = encrypt(cipherFor(plain.length), plain);
    expect(() => cipher.openBlock(0, other.subarray(HEADER_BYTES, HEADER_BYTES + stride))).toThrow(DriveIntegrityError);
  });

  it("authenticates the header, so the stated size can't be changed", async () => {
    const plain = randomBytes(2 * BLOCK);
    const salt = randomBytes(SALT_BYTES);
    const cipher = cipherFor(plain.length, { salt });
    const sealed = encrypt(cipher, plain);
    await expect(decrypt(cipher, flipped(sealed, 16))).rejects.toThrow(DriveIntegrityError);
    // Even a reader told the file is shorter can't open the first block.
    const shorter = cipherFor(BLOCK, { salt });
    expect(() => shorter.openBlock(0, sealed.subarray(HEADER_BYTES, HEADER_BYTES + BLOCK + 16))).toThrow(DriveIntegrityError);
  });

  it("opens only with the right key", async () => {
    const plain = randomBytes(BLOCK + 1);
    const salt = randomBytes(SALT_BYTES);
    const sealed = encrypt(cipherFor(plain.length, { salt }), plain);
    await expect(decrypt(cipherFor(plain.length, { salt, by: newDriveKey() }), sealed)).rejects.toThrow(DriveIntegrityError);
  });

  it("seals the thumbnail and records with fresh nonces", () => {
    const thumbnail = randomBytes(500);
    const cipher = cipherFor(10, { thumbBytes: 528 });
    const first = cipher.sealThumbnail(thumbnail);
    expect(first.length).toBe(528);
    expect(cipher.sealThumbnail(thumbnail).equals(first)).toBe(false);
    expect(cipher.openThumbnail(first).equals(thumbnail)).toBe(true);
    expect(() => cipher.openThumbnail(flipped(first, 40))).toThrow(DriveIntegrityError);

    const salt = randomBytes(SALT_BYTES);
    const record = sealRecord(key, salt, "file", { p: "Image/1.png" });
    expect(record.includes("Image")).toBe(false);
    expect(openRecord(key, salt, "file", record)).toEqual({ p: "Image/1.png" });
    expect(() => openRecord(key, salt, "folder", record)).toThrow(DriveIntegrityError);
    expect(() => openRecord(newDriveKey(), salt, "file", record)).toThrow(DriveIntegrityError);
  });
});

describe("recovery key", () => {
  it("is 14 groups of 4 and stands for exactly its key, however it is typed back", () => {
    const code = recoveryCodeOf(key.secret);
    expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){13}[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(parseRecoveryCode(code)?.equals(key.secret)).toBe(true);
    const sloppy = ` ${code.toLowerCase().replaceAll("-", " ").replaceAll("1", "l").replaceAll("0", "o")} `;
    expect(parseRecoveryCode(sloppy)?.equals(key.secret)).toBe(true);
  });

  it("is refused when mistyped", () => {
    const code = recoveryCodeOf(key.secret);
    const last = code.at(-1) === "2" ? "3" : "2";
    expect(parseRecoveryCode(`${code.slice(0, -1)}${last}`)).toBeNull();
    expect(parseRecoveryCode(`${code[0] === "2" ? "3" : "2"}${code.slice(1)}`)).toBeNull();
    expect(parseRecoveryCode(code.slice(0, -1))).toBeNull();
    expect(parseRecoveryCode("")).toBeNull();
  });
});
