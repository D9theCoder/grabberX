/** How grabberX's files look in a Google Drive listing. The PC and a phone that reads Drive by itself share it (ADR-37). */
import { z } from "zod";

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

export interface DriveRemoteItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  appProperties?: Record<string, string>;
  imageMediaMetadata?: { width?: number; height?: number };
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
}

/** Set on everything encrypted. */
export const SEALED_MARK = "gbx";

export const isSealedItem = (item: Pick<DriveRemoteItem, "appProperties">): boolean => item.appProperties?.[SEALED_MARK] === "1";

/** What an encrypted file's sealed record says: path, size, modified time, thumbnail and block length, and the picture. */
export const sealedFileSchema = z.object({
  p: z.string(),
  s: z.number().int().nonnegative(),
  m: z.number(),
  t: z.number().int().nonnegative(),
  b: z.number().int().positive(),
  w: z.number().optional(),
  h: z.number().optional(),
  d: z.number().optional(),
});

/** What an encrypted folder's sealed record says: its account. */
export const sealedFolderSchema = z.object({ a: z.string() });

export type SealedFileRecord = z.infer<typeof sealedFileSchema>;

const isWhole = (value: unknown, least: number): value is number => Number.isSafeInteger(value) && (value as number) >= least;
const isOptionalNumber = (value: unknown) => value === undefined || Number.isFinite(value);

/**
 * `sealedFileSchema` and `sealedFolderSchema` by hand: a library has one record for each file, and tens of thousands of
 * them are read each time the list is put together. The tests hold the two to the same answers.
 */
export function sealedFileOf(record: unknown): SealedFileRecord | null {
  if (typeof record !== "object" || record === null) return null;
  const { p, s, m, t, b, w, h, d } = record as Record<string, unknown>;
  const fits =
    typeof p === "string" &&
    isWhole(s, 0) &&
    Number.isFinite(m) &&
    isWhole(t, 0) &&
    isWhole(b, 1) &&
    isOptionalNumber(w) &&
    isOptionalNumber(h) &&
    isOptionalNumber(d);
  return fits ? (record as SealedFileRecord) : null;
}

export function sealedAccountOf(record: unknown): string | null {
  const account = typeof record === "object" && record !== null ? (record as { a?: unknown }).a : null;
  return typeof account === "string" ? account : null;
}

export const SEALED_HEADER_BYTES = 64;
export const SEALED_TAG_BYTES = 16;

export interface FileLayout {
  /** The file's own length. */
  size: number;
  /** Length of the sealed thumbnail after the header; 0 when there is none. */
  thumbBytes: number;
  blockBytes: number;
}

/** An empty file still has one (empty) block, so that its header is authenticated like any other. */
export function blockCount(layout: FileLayout): number {
  return Math.max(1, Math.ceil(layout.size / layout.blockBytes));
}

/** How long the encrypted file is on Drive. */
export function sealedSize(layout: FileLayout): number {
  return SEALED_HEADER_BYTES + layout.thumbBytes + layout.size + blockCount(layout) * SEALED_TAG_BYTES;
}

/** What Drive and the properties grabberX set say about a plain copy. */
export function plainFacts(item: DriveRemoteItem) {
  const properties = item.appProperties ?? {};
  const number = (text: string | undefined) => (text && Number.isFinite(Number(text)) ? Number(text) : undefined);
  const mtime = Number(properties.gatherMtime);
  const durationMs = number(item.videoMediaMetadata?.durationMillis);
  return {
    size: Number(item.size ?? properties.gatherSize ?? 0) || 0,
    mtimeMs: mtime > 0 ? mtime : Date.parse(item.modifiedTime ?? "") || Date.now(),
    width: item.imageMediaMetadata?.width ?? item.videoMediaMetadata?.width ?? number(properties.gatherWidth),
    height: item.imageMediaMetadata?.height ?? item.videoMediaMetadata?.height ?? number(properties.gatherHeight),
    duration: durationMs !== undefined ? durationMs / 1000 : number(properties.gatherDuration),
  };
}

/**
 * What the PC answers a phone that asks for its Drive access. No `id`: there is nothing to give, and the phone drops
 * what it holds. An `id` alone: the phone's is current. Otherwise the rest opens only with the phone's private key.
 */
export const phoneDriveGrantSchema = z.object({
  ok: z.literal(true),
  id: z.string().nullable(),
  sealed: z.object({ ephemeral: z.string(), nonce: z.string(), data: z.string() }).optional(),
});

export type PhoneDriveGrant = z.infer<typeof phoneDriveGrantSchema>;
