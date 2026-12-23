import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import { BLOCK_BYTES, decryptStream, DriveIntegrityError, fileCipher, HEADER_BYTES, newDriveKey, openRecord, SALT_BYTES, sealRecord } from "@/server/drive/crypto";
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
  it("uses 64 KiB blocks behind a 64-byte header", () => {
    const layout = { size: 10 * BLOCK_BYTES, thumbBytes: 0, blockBytes: BLOCK_BYTES };
    const cipher = fileCipher(key, randomBytes(SALT_BYTES), layout);
    expect(cipher.header.length).toBe(HEADER_BYTES);
    expect(cipher.header.subarray(0, 4).toString("latin1")).toBe("GBXE");
    expect(cipher.span(3 * BLOCK_BYTES, 3 * BLOCK_BYTES)).toMatchObject({ from: HEADER_BYTES + 3 * (BLOCK_BYTES + 16) });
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
