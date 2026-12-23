import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect } from "vitest";
import { sealedSize } from "@grabberx/shared/lib/drive-remote";
import { fc, holds } from "@grabberx/shared/testing/property";
import { decryptStream, driveKeyOf, fileCipher, newDriveKey, openRecord, parseRecoveryCode, recoveryCodeOf, SALT_BYTES, sealRecord } from "@/server/drive/crypto";
import type { FileCipher } from "@/server/drive/crypto";

const BLOCK = 256;
const key = newDriveKey();
/** Around every edge of a block, where a wrong step would show. */
const size = fc.oneof(fc.nat(5 * BLOCK), fc.constantFrom(0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 4 * BLOCK));

function sealed(plainBytes: number, thumbBytes = 0) {
  const plain = randomBytes(plainBytes);
  const cipher = fileCipher(key, randomBytes(SALT_BYTES), { size: plainBytes, thumbBytes, blockBytes: BLOCK });
  const blocks = Array.from({ length: cipher.blocks }, (_, index) => cipher.sealBlock(index, plain.subarray(index * BLOCK, (index + 1) * BLOCK)));
  return { plain, cipher, bytes: Buffer.concat([cipher.header, randomBytes(thumbBytes), ...blocks]) };
}

/** What comes out of the stream, and whether it said the file was whole. */
async function opened(cipher: FileCipher, bytes: Buffer, pieces: readonly number[]): Promise<{ out: Buffer; whole: boolean }> {
  const parts: Buffer[] = [];
  for (let at = 0, turn = 0; at < bytes.length; turn += 1) {
    const length = pieces[turn % pieces.length]!;
    parts.push(bytes.subarray(at, at + length));
    at += length;
  }
  const out: Buffer[] = [];
  const sink = new Writable({ write: (chunk: Buffer, _encoding, done) => (out.push(chunk), done()) });
  const whole = await pipeline(Readable.from(parts), decryptStream(cipher), sink).then(() => true, () => false);
  return { out: Buffer.concat(out), whole };
}

const pieces = fc.array(fc.integer({ min: 1, max: 700 }), { minLength: 1, maxLength: 4 });

describe("an encrypted file", () => {
  holds("comes back whole, in whatever pieces it arrives", [size, fc.nat(90), pieces], async (length, thumb, cut) => {
    const { plain, cipher, bytes } = sealed(length, thumb);
    expect(bytes.length).toBe(sealedSize(cipher.layout));
    const { out, whole } = await opened(cipher, bytes, cut);
    return whole && out.equals(plain);
  });

  const damage = fc.oneof(
    fc.record({ flip: fc.nat(), bit: fc.nat(7) }),
    fc.record({ cut: fc.integer({ min: 1, max: 2000 }) }),
    fc.record({ more: fc.integer({ min: 1, max: 300 }) }),
    fc.record({ swap: fc.tuple(fc.nat(4), fc.nat(4)) }),
  );
  holds("changed in any way it is never called whole, and nothing false comes out", [size, damage, pieces], async (length, how, cut) => {
    const { plain, cipher, bytes } = sealed(length);
    let bad = Buffer.from(bytes);
    if ("flip" in how) bad[how.flip % bad.length]! ^= 1 << how.bit;
    else if ("cut" in how) bad = bad.subarray(0, Math.max(0, bad.length - how.cut));
    else if ("more" in how) bad = Buffer.concat([bad, randomBytes(how.more)]);
    else {
      const [a, b] = how.swap.map((index) => cipher.blockStart(index)) as [number, number];
      const stride = BLOCK + 16;
      if (a === b || Math.max(a, b) + stride > bad.length) return true;
      bytes.copy(bad, a, b, b + stride);
      bytes.copy(bad, b, a, a + stride);
    }
    const { out, whole } = await opened(cipher, bad, cut);
    return !whole && plain.subarray(0, out.length).equals(out);
  }, { runs: 300 });

  holds("any bytes of the file are found in the bytes asked of Drive, and no block more than needed", [size.filter((length) => length > 0), fc.nat(90), fc.nat(), fc.nat()], (length, thumb, a, b) => {
    const { plain, cipher, bytes } = sealed(length, thumb);
    const [start, end] = [a % length, b % length].sort((x, y) => x - y) as [number, number];
    const { first, last, from, to } = cipher.span(start, end);
    const skip = start - first * BLOCK;
    const got = cipher.openBlocks(first, last, bytes.subarray(from, to + 1)).subarray(skip, skip + end - start + 1);
    expect([cipher.blockAt(from), cipher.blockAt(to)]).toEqual([first, last]);
    return got.equals(plain.subarray(start, end + 1)) && to - from + 1 <= (Math.floor((end - start) / BLOCK) + 2) * (BLOCK + 16);
  }, { runs: 300 });
});

describe("the recovery key", () => {
  const secret = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((bytes) => Buffer.from(bytes));
  holds("written down in any case and spacing it is the same key", [secret, fc.func(fc.constantFrom("", " ", "-")), fc.boolean(), fc.boolean()], (bytes, gap, lower, letters) => {
    let code = [...recoveryCodeOf(bytes).replaceAll("-", "")].map((symbol, at) => symbol + gap(at)).join("");
    if (letters) code = code.replaceAll("0", "O").replaceAll("1", "L");
    const read = parseRecoveryCode(lower ? code.toLowerCase() : code)!;
    return read.equals(bytes) && driveKeyOf(read).id === driveKeyOf(bytes).id;
  });
  holds("one wrong symbol, or two in each other's place, is noticed", [secret, fc.nat(55), fc.constantFrom(..."0123456789ABCDEFGHJKMNPQRSTVWXYZ"), fc.nat(54)], (bytes, at, symbol, turn) => {
    const code = recoveryCodeOf(bytes).replaceAll("-", "");
    const typed = code.slice(0, at) + symbol + code.slice(at + 1);
    const turned = code.slice(0, turn) + code[turn + 1] + code[turn] + code.slice(turn + 2);
    return (typed === code || parseRecoveryCode(typed) === null) && (turned === code || parseRecoveryCode(turned) === null);
  }, { runs: 300 });
});

holds("a sealed record opens only as what it was, with its own key and salt", [fc.jsonValue(), fc.constantFrom("file" as const, "folder" as const)], (value, kind) => {
  const salt = randomBytes(SALT_BYTES);
  const record = { value };
  const blob = sealRecord(key, salt, kind, record);
  expect(openRecord(key, salt, kind, blob)).toEqual(JSON.parse(JSON.stringify(record)));
  const other = kind === "file" ? "folder" : "file";
  for (const open of [() => openRecord(key, salt, other, blob), () => openRecord(newDriveKey(), salt, kind, blob), () => openRecord(key, randomBytes(SALT_BYTES), kind, blob)]) {
    expect(open).toThrow();
  }
});
