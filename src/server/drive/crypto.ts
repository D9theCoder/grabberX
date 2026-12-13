import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { Transform } from "node:stream";

/*
 * Client-side encryption of the files grabberX puts on Google Drive (ADR-21).
 *
 * An encrypted file is `header (64 bytes) | sealed thumbnail | block 0 | block 1 | …`. Each block is 64 KiB of the file
 * sealed by itself with AES-256-GCM, so a byte range of the file maps straight to a byte range on Drive and a seek
 * costs no extra request. Every file has a random salt and therefore its own keys, which is what makes the block's
 * index a safe nonce. The header is authenticated with every block, so a changed size, a moved, missing or extra block
 * and a block taken from another file all fail to open.
 */

/** Bytes of the file in one block. A cache chunk (`DRIVE_CHUNK_BYTES`) is a whole number of blocks. */
export const BLOCK_BYTES = 64 * 1024;
export const HEADER_BYTES = 64;
export const SALT_BYTES = 32;
const TAG_BYTES = 16;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const KEY_ID_BYTES = 8;
const FORMAT_VERSION = 1;
const MAGIC = Buffer.from("GBXE", "latin1");
const CIPHER = "aes-256-gcm";
const DOMAIN = "grabberx.drive.v1";

export interface DriveKey {
  /** Names the key without revealing it; stored beside each encrypted file. */
  id: string;
  secret: Buffer;
}

/** The file was encrypted with a key that isn't on this PC. */
export class DriveKeyError extends Error {
  constructor(message = "This file is encrypted with a key this PC doesn't have.") {
    super(message);
  }
}

/** The bytes from Drive aren't the ones that were encrypted. */
export class DriveIntegrityError extends Error {
  constructor(message = "This file on Google Drive is damaged or was changed, so it can't be opened.") {
    super(message);
  }
}

export function driveKeyOf(secret: Buffer): DriveKey {
  const id = createHmac("sha256", secret).update(`${DOMAIN} key id`).digest("hex").slice(0, KEY_ID_BYTES * 2);
  return { id, secret };
}

export function newDriveKey(): DriveKey {
  return driveKeyOf(randomBytes(KEY_BYTES));
}

function derive(key: DriveKey, salt: Buffer, purpose: "data" | "thumbnail" | "record"): Buffer {
  return Buffer.from(hkdfSync("sha256", key.secret, salt, `${DOMAIN} ${purpose}`, KEY_BYTES));
}

/** `ciphertext | tag` back to the plain bytes. Nothing is returned unless the tag matches. */
function openWith(key: Buffer, nonce: Buffer, context: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < TAG_BYTES) throw new DriveIntegrityError();
  const decipher = createDecipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(context);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  const plain = decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES));
  try {
    decipher.final();
  } catch {
    throw new DriveIntegrityError();
  }
  return plain;
}

function sealWith(key: Buffer, nonce: Buffer, context: Buffer, plain: Buffer): Buffer {
  const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(context);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** For the pieces that are sealed only once per salt or more than once: the nonce is random and travels with them. */
function sealBlob(key: Buffer, context: Buffer, plain: Buffer): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  return Buffer.concat([nonce, sealWith(key, nonce, context, plain)]);
}

function openBlob(key: Buffer, context: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) throw new DriveIntegrityError();
  return openWith(key, sealed.subarray(0, NONCE_BYTES), context, sealed.subarray(NONCE_BYTES));
}

export interface FileLayout {
  /** The file's own length. */
  size: number;
  /** Length of the sealed thumbnail after the header; 0 when there is none. */
  thumbBytes: number;
  blockBytes: number;
}

export function sealedThumbnailBytes(plainBytes: number): number {
  return NONCE_BYTES + plainBytes + TAG_BYTES;
}

/** An empty file still has one (empty) block, so that its header is authenticated like any other. */
function blockCount(layout: FileLayout): number {
  return Math.max(1, Math.ceil(layout.size / layout.blockBytes));
}

/** How long the encrypted file is on Drive. */
export function sealedSize(layout: FileLayout): number {
  return HEADER_BYTES + layout.thumbBytes + layout.size + blockCount(layout) * TAG_BYTES;
}

export interface FileCipher {
  layout: FileLayout;
  header: Buffer;
  /** Where block 0 starts in the encrypted file. */
  dataStart: number;
  blocks: number;
  blockStart(index: number): number;
  /** The block that holds byte `position` of the encrypted file, at or past `dataStart`. */
  blockAt(position: number): number;
  plainBlockBytes(index: number): number;
  sealBlock(index: number, plain: Buffer): Buffer;
  openBlock(index: number, sealed: Buffer): Buffer;
  sealThumbnail(plain: Buffer): Buffer;
  openThumbnail(sealed: Buffer): Buffer;
  /** The blocks holding bytes `start..end` of the file, and the bytes `from..to` of the encrypted file they are. */
  span(start: number, end: number): { first: number; last: number; from: number; to: number };
  /** Opens the whole blocks `first..last`, given exactly their bytes. */
  openBlocks(first: number, last: number, sealed: Buffer): Buffer;
}

function headerOf(key: DriveKey, salt: Buffer, layout: FileLayout): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header, 0);
  header.writeUInt8(FORMAT_VERSION, 4);
  header.writeUInt32BE(layout.blockBytes, 8);
  header.writeUInt32BE(layout.thumbBytes, 12);
  header.writeBigUInt64BE(BigInt(layout.size), 16);
  Buffer.from(key.id, "hex").copy(header, 24);
  salt.copy(header, 32);
  return header;
}

export function fileCipher(key: DriveKey, salt: Buffer, layout: FileLayout): FileCipher {
  const header = headerOf(key, salt, layout);
  const dataKey = derive(key, salt, "data");
  const thumbKey = derive(key, salt, "thumbnail");
  const blocks = blockCount(layout);
  const dataStart = HEADER_BYTES + layout.thumbBytes;
  const stride = layout.blockBytes + TAG_BYTES;

  const nonceOf = (index: number) => {
    const nonce = Buffer.alloc(NONCE_BYTES);
    nonce.writeBigUInt64BE(BigInt(index), NONCE_BYTES - 8);
    return nonce;
  };
  const blockStart = (index: number) => dataStart + index * stride;
  const plainBlockBytes = (index: number) => Math.max(0, Math.min(layout.blockBytes, layout.size - index * layout.blockBytes));
  const openBlock = (index: number, sealed: Buffer) => {
    if (sealed.length !== plainBlockBytes(index) + TAG_BYTES) throw new DriveIntegrityError();
    return openWith(dataKey, nonceOf(index), header, sealed);
  };

  return {
    layout,
    header,
    dataStart,
    blocks,
    blockStart,
    blockAt: (position) => Math.floor((position - dataStart) / stride),
    plainBlockBytes,
    openBlock,
    sealBlock: (index, plain) => sealWith(dataKey, nonceOf(index), header, plain),
    sealThumbnail: (plain) => sealBlob(thumbKey, header, plain),
    openThumbnail: (sealed) => openBlob(thumbKey, header, sealed),
    span(start, end) {
      const first = Math.floor(start / layout.blockBytes);
      const last = Math.floor(end / layout.blockBytes);
      return { first, last, from: blockStart(first), to: blockStart(last) + plainBlockBytes(last) + TAG_BYTES - 1 };
    },
    openBlocks(first, last, sealed) {
      if (sealed.length !== blockStart(last) + plainBlockBytes(last) + TAG_BYTES - blockStart(first)) {
        throw new DriveIntegrityError();
      }
      const plain: Buffer[] = [];
      for (let index = first; index <= last; index += 1) {
        const at = blockStart(index) - blockStart(first);
        plain.push(openBlock(index, sealed.subarray(at, at + plainBlockBytes(index) + TAG_BYTES)));
      }
      return Buffer.concat(plain);
    },
  };
}

/** Turns a whole encrypted file, as downloaded, back into the file. Fails rather than end short. */
export function decryptStream(cipher: FileCipher): Transform {
  let pending: Buffer = Buffer.alloc(0);
  let headerChecked = false;
  let skip = cipher.dataStart;
  let index = 0;

  const drain = (out: Transform) => {
    if (!headerChecked) {
      if (pending.length < HEADER_BYTES) return;
      if (!pending.subarray(0, HEADER_BYTES).equals(cipher.header)) throw new DriveIntegrityError();
      headerChecked = true;
    }
    if (skip > 0) {
      const skipped = Math.min(skip, pending.length);
      pending = pending.subarray(skipped);
      skip -= skipped;
    }
    while (skip === 0 && index < cipher.blocks) {
      const length = cipher.plainBlockBytes(index) + TAG_BYTES;
      if (pending.length < length) return;
      out.push(cipher.openBlock(index, pending.subarray(0, length)));
      pending = pending.subarray(length);
      index += 1;
    }
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      try {
        drain(this);
        callback();
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback) {
      callback(index === cipher.blocks && pending.length === 0 ? null : new DriveIntegrityError());
    },
  });
}

/** A small description sealed on its own (a file's real name and size, a folder's account). */
export function sealRecord(key: DriveKey, salt: Buffer, kind: "file" | "folder", record: object): Buffer {
  return sealBlob(derive(key, salt, "record"), Buffer.from(`${DOMAIN} ${kind}`), Buffer.from(JSON.stringify(record)));
}

export function openRecord(key: DriveKey, salt: Buffer, kind: "file" | "folder", sealed: Buffer): unknown {
  const plain = openBlob(derive(key, salt, "record"), Buffer.from(`${DOMAIN} ${kind}`), sealed);
  return JSON.parse(plain.toString("utf8"));
}

/** Crockford's base32: no I, L, O or U, so a code survives being written down and typed back. */
const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHECK_BYTES = 3;
/** 32 key bytes and 3 check bytes are exactly 56 symbols. */
const CODE_LENGTH = ((KEY_BYTES + CHECK_BYTES) * 8) / 5;

function checkBytes(secret: Buffer): Buffer {
  return createHash("sha256").update(`${DOMAIN} recovery`).update(secret).digest().subarray(0, CHECK_BYTES);
}

/** The key as text the user can keep: 14 groups of 4. */
export function recoveryCodeOf(secret: Buffer): string {
  let value = 0;
  let bits = 0;
  let code = "";
  for (const byte of Buffer.concat([secret, checkBytes(secret)])) {
    value = ((value << 8) | byte) & 0x1fff;
    bits += 8;
    while (bits >= 5) {
      code += CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return code.match(/.{4}/g)!.join("-");
}

/** The key a recovery code stands for, or null when it was mistyped. Spacing and case don't matter. */
export function parseRecoveryCode(text: string): Buffer | null {
  const code = text.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  if (code.length !== CODE_LENGTH) return null;
  let value = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const symbol of code) {
    const digit = CODE_ALPHABET.indexOf(symbol);
    if (digit < 0) return null;
    value = ((value << 5) | digit) & 0x1fff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const secret = Buffer.from(bytes.slice(0, KEY_BYTES));
  return Buffer.from(bytes.slice(KEY_BYTES)).equals(checkBytes(secret)) ? secret : null;
}
