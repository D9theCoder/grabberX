import "server-only";
import { randomBytes } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { z } from "zod";
import type { DriveSealedFile } from "@grabberx/shared/lib/drive";
import type { DriveRemoteItem, SealedUpload } from "@/server/drive/client";
import {
  BLOCK_BYTES,
  fileCipher,
  openRecord,
  SALT_BYTES,
  sealedSize,
  sealedThumbnailBytes,
  sealRecord,
} from "@/server/drive/crypto";
import type { DriveKey } from "@/server/drive/crypto";
import type { DriveKeyring } from "@/server/drive/keys";
import type { ThumbSize } from "@/server/thumbs";

/*
 * How encrypted items look on Drive. Names are random and the type is generic. The real path, size, dates and picture
 * size of a file, and the account of a folder, are in a sealed record split over `appProperties`.
 */

const MARK = "gbx";
const CHUNK_PREFIX = "gbxMeta";
/** Drive allows 124 bytes for one property, its name included, and 30 properties on a file. */
const CHUNK_LENGTH = 100;
const MAX_CHUNKS = 27;

/** The size of the preview an encrypted copy carries; the grid's larger one. */
export const SEALED_THUMB_SIZE = 480 satisfies ThumbSize;

type Kind = "file" | "folder";

const fileSchema = z.object({
  p: z.string(),
  s: z.number().int().nonnegative(),
  m: z.number(),
  t: z.number().int().nonnegative(),
  b: z.number().int().positive(),
  w: z.number().optional(),
  h: z.number().optional(),
  d: z.number().optional(),
});

const folderSchema = z.object({ a: z.string() });

export interface SealedFileInfo {
  /** Account-relative path. */
  path: string;
  size: number;
  mtimeMs: number;
  width?: number;
  height?: number;
  duration?: number;
}

export function isSealedItem(item: Pick<DriveRemoteItem, "appProperties">): boolean {
  return item.appProperties?.[MARK] === "1";
}

function recordProperties(key: DriveKey, salt: Buffer, kind: Kind, record: object): Record<string, string> {
  const text = sealRecord(key, salt, kind, record).toString("base64url");
  const chunks = Math.ceil(text.length / CHUNK_LENGTH);
  if (chunks > MAX_CHUNKS) throw new Error("This file's path is too long to encrypt.");
  const properties: Record<string, string> = { [MARK]: "1", gbxKey: key.id, gbxSalt: salt.toString("base64url") };
  for (let i = 0; i < chunks; i += 1) {
    properties[`${CHUNK_PREFIX}${i}`] = text.slice(i * CHUNK_LENGTH, (i + 1) * CHUNK_LENGTH);
  }
  return properties;
}

/** "locked" without the key, null when what is there doesn't authenticate. */
function readRecord(item: DriveRemoteItem, keyring: DriveKeyring, kind: Kind) {
  const properties = item.appProperties ?? {};
  const key = keyring.find(properties.gbxKey ?? "");
  if (!key) return "locked" as const;
  const salt = Buffer.from(properties.gbxSalt ?? "", "base64url");
  let text = "";
  for (let i = 0; properties[`${CHUNK_PREFIX}${i}`] !== undefined; i += 1) text += properties[`${CHUNK_PREFIX}${i}`];
  try {
    return { key, salt, record: openRecord(key, salt, kind, Buffer.from(text, "base64url")) };
  } catch {
    return null;
  }
}

export function openSealedFile(
  item: DriveRemoteItem,
  keyring: DriveKeyring,
): (SealedFileInfo & { sealed: DriveSealedFile }) | "locked" | null {
  const opened = readRecord(item, keyring, "file");
  if (opened === "locked" || opened === null) return opened;
  const parsed = fileSchema.safeParse(opened.record);
  if (!parsed.success) return null;
  const { p, s, m, t, b, w, h, d } = parsed.data;
  // A copy cut short or padded counts as absent, so the next sync uploads a good one.
  if (item.size !== undefined && Number(item.size) !== sealedSize({ size: s, thumbBytes: t, blockBytes: b })) return null;
  return {
    path: p,
    size: s,
    mtimeMs: m,
    width: w,
    height: h,
    duration: d,
    sealed: { keyId: opened.key.id, salt: opened.salt.toString("base64url"), blockBytes: b, thumbBytes: t },
  };
}

export function openSealedFolder(
  item: DriveRemoteItem,
  keyring: DriveKeyring,
): { account: string; key: DriveKey } | "locked" | null {
  const opened = readRecord(item, keyring, "folder");
  if (opened === "locked" || opened === null) return opened;
  const parsed = folderSchema.safeParse(opened.record);
  return parsed.success ? { account: parsed.data.a, key: opened.key } : null;
}

export function sealedFolderName(): string {
  return `gbx-${randomBytes(12).toString("hex")}`;
}

export function sealedFolderProperties(key: DriveKey, account: string): Record<string, string> {
  return recordProperties(key, randomBytes(SALT_BYTES), "folder", { a: account });
}

/** What a resumed upload reuses so that it produces the same bytes as the attempt it continues. */
export interface SealedSeed {
  salt: Buffer;
  /** Already sealed. */
  thumbnail: Buffer;
}

export function newSealedSeed(key: DriveKey, size: number, thumbnail: Buffer | null): SealedSeed {
  const salt = randomBytes(SALT_BYTES);
  if (!thumbnail) return { salt, thumbnail: Buffer.alloc(0) };
  const layout = { size, thumbBytes: sealedThumbnailBytes(thumbnail.length), blockBytes: BLOCK_BYTES };
  return { salt, thumbnail: fileCipher(key, salt, layout).sealThumbnail(thumbnail) };
}

async function readExactly(source: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await source.read(buffer, filled, length - filled, position + filled);
    if (bytesRead <= 0) throw new Error("The file changed while it was being uploaded.");
    filled += bytesRead;
  }
  return buffer;
}

/** The encrypted form of one local file, sealed block by block as the upload asks for it. */
export function sealedFileUpload(key: DriveKey, seed: SealedSeed, info: SealedFileInfo): SealedUpload {
  const layout = { size: info.size, thumbBytes: seed.thumbnail.length, blockBytes: BLOCK_BYTES };
  const cipher = fileCipher(key, seed.salt, layout);
  const lead = Buffer.concat([cipher.header, seed.thumbnail]);
  const size = sealedSize(layout);
  // Upload chunks end in the middle of a block, so the block they share is kept rather than read and sealed twice.
  let kept: { index: number; bytes: Buffer } | null = null;

  return {
    name: `${randomBytes(16).toString("hex")}.gbx`,
    size,
    appProperties: recordProperties(key, seed.salt, "file", {
      p: info.path,
      s: info.size,
      m: info.mtimeMs,
      t: layout.thumbBytes,
      b: layout.blockBytes,
      w: info.width,
      h: info.height,
      d: info.duration,
    }),
    async read(source, target, position, length) {
      const end = Math.min(position + length, size);
      let at = position;
      while (at < end) {
        let from: Buffer = lead;
        let offset = at;
        if (at >= lead.length) {
          const index = cipher.blockAt(at);
          if (kept?.index !== index) {
            const plain = await readExactly(source, index * layout.blockBytes, cipher.plainBlockBytes(index));
            kept = { index, bytes: cipher.sealBlock(index, plain) };
          }
          from = kept.bytes;
          offset = at - cipher.blockStart(index);
        }
        at += from.copy(target, at - position, offset, offset + (end - at));
      }
      return at - position;
    },
  };
}
