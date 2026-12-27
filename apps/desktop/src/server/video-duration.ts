import "server-only";
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";

const MAX_DURATION_SECONDS = 60 * 60 * 24;
const MAX_TOP_BOXES = 128;
const MAX_CHILD_BOXES = 256;
/** Cap on how much of a `moov` box or EBML header we read into memory when parsing headers. */
const MAX_HEADER_BYTES = 512 * 1024;
const EBML_HEAD_BYTES = 64 * 1024;

const TWO_32 = 0x100000000;

/** Reads an unsigned 64-bit big-endian integer as a safe JS number, or null if it exceeds MAX_SAFE_INTEGER or is all 1s. */
function readSafeUInt64BE(buf: Buffer, offset: number): number | null {
  const high = buf.readUInt32BE(offset);
  const low = buf.readUInt32BE(offset + 4);
  if (high === 0xffffffff && low === 0xffffffff) return null;
  // MAX_SAFE_INTEGER = 0x001fffff_ffffffff (high <= 0x1fffff).
  if (high > 0x1fffff) return null;
  return high * TWO_32 + low;
}

function validSeconds(seconds: number): number | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_DURATION_SECONDS) return null;
  return Math.max(0.1, Math.round(seconds * 10) / 10);
}

async function readChunk(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  if (length <= 0) return Buffer.alloc(0);
  const buffer = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, offset + total);
    if (bytesRead <= 0) break;
    total += bytesRead;
  }
  return total === length ? buffer : buffer.subarray(0, total);
}

interface BoxHeader {
  type: string;
  dataOffset: number;
  endOffset: number;
}

async function readBoxHeader(handle: FileHandle, offset: number, limit: number): Promise<BoxHeader | null> {
  if (offset + 8 > limit) return null;
  const head = await readChunk(handle, offset, Math.min(16, limit - offset));
  if (head.length < 8) return null;
  const rawSize = head.readUInt32BE(0);
  const type = head.toString("latin1", 4, 8);
  let headerSize = 8;
  let size: number;
  if (rawSize === 0) {
    size = limit - offset;
  } else if (rawSize === 1) {
    if (head.length < 16) return null;
    headerSize = 16;
    const big = readSafeUInt64BE(head, 8);
    if (big === null) return null;
    size = big;
  } else {
    size = rawSize;
  }
  if (size < headerSize || offset + size > limit) return null;
  return { type, dataOffset: offset + headerSize, endOffset: offset + size };
}

function parseMvhd(buf: Buffer): { timescale: number; seconds: number | null } | null {
  if (buf.length < 20) return null;
  const version = buf[0];
  if (version === 0) {
    const timescale = buf.readUInt32BE(12);
    const duration = buf.readUInt32BE(16);
    if (timescale === 0) return null;
    // 0xFFFFFFFF means unknown duration per ISO 14496-12.
    if (duration === 0 || duration === 0xffffffff) return { timescale, seconds: null };
    return { timescale, seconds: validSeconds(duration / timescale) };
  }
  if (version === 1) {
    if (buf.length < 32) return null;
    const timescale = buf.readUInt32BE(20);
    const duration = readSafeUInt64BE(buf, 24);
    if (timescale === 0) return null;
    if (duration === null || duration === 0) return { timescale, seconds: null };
    return { timescale, seconds: validSeconds(duration / timescale) };
  }
  return null;
}

function parseMdhd(buf: Buffer): number | null {
  if (buf.length < 20) return null;
  const version = buf[0];
  if (version === 0) {
    const timescale = buf.readUInt32BE(12);
    const duration = buf.readUInt32BE(16);
    if (timescale === 0 || duration === 0 || duration === 0xffffffff) return null;
    return validSeconds(duration / timescale);
  }
  if (version === 1) {
    if (buf.length < 32) return null;
    const timescale = buf.readUInt32BE(20);
    const duration = readSafeUInt64BE(buf, 24);
    if (timescale === 0 || duration === null || duration === 0) return null;
    return validSeconds(duration / timescale);
  }
  return null;
}

function parseMehd(buf: Buffer, timescale: number): number | null {
  if (timescale <= 0 || buf.length < 8) return null;
  const version = buf[0];
  if (version === 0) {
    const duration = buf.readUInt32BE(4);
    return duration > 0 ? validSeconds(duration / timescale) : null;
  }
  if (version === 1 && buf.length >= 12) {
    const duration = readSafeUInt64BE(buf, 4);
    return duration !== null && duration > 0 ? validSeconds(duration / timescale) : null;
  }
  return null;
}

function readBoxHeaderFromBuf(buf: Buffer, offset: number, limit: number): BoxHeader | null {
  if (offset + 8 > limit) return null;
  const rawSize = buf.readUInt32BE(offset);
  const type = buf.toString("latin1", offset + 4, offset + 8);
  let headerSize = 8;
  let size: number;
  if (rawSize === 0) {
    size = limit - offset;
  } else if (rawSize === 1) {
    if (offset + 16 > limit) return null;
    headerSize = 16;
    const big = readSafeUInt64BE(buf, offset + 8);
    if (big === null) return null;
    size = big;
  } else {
    size = rawSize;
  }
  if (size < headerSize || offset + size > limit) return null;
  return { type, dataOffset: offset + headerSize, endOffset: offset + size };
}

/** Parses `moov` children from a single in-memory buffer, avoiding dozens of tiny OS read syscalls per MP4. */
function parseMoovBuffer(buf: Buffer): number | null {
  const limit = buf.length;
  let mvhdTimescale = 0;
  let maxTrackSeconds: number | null = null;
  let mvexDuration: number | null = null;
  let cursor = 0;

  for (let i = 0; i < MAX_CHILD_BOXES && cursor + 8 <= limit; i++) {
    const child = readBoxHeaderFromBuf(buf, cursor, limit);
    if (!child) break;
    if (child.type === "mvhd") {
      const parsed = parseMvhd(buf.subarray(child.dataOffset, Math.min(child.endOffset, child.dataOffset + 36)));
      if (parsed?.seconds != null) return parsed.seconds;
      if (parsed) mvhdTimescale = parsed.timescale;
    } else if (child.type === "mvex") {
      let inner = child.dataOffset;
      for (let j = 0; j < 32 && inner + 8 <= child.endOffset; j++) {
        const sub = readBoxHeaderFromBuf(buf, inner, child.endOffset);
        if (!sub) break;
        if (sub.type === "mehd") {
          mvexDuration = parseMehd(buf.subarray(sub.dataOffset, Math.min(sub.endOffset, sub.dataOffset + 16)), mvhdTimescale);
        }
        inner = sub.endOffset;
      }
    } else if (child.type === "trak") {
      let trakCursor = child.dataOffset;
      for (let j = 0; j < 32 && trakCursor + 8 <= child.endOffset; j++) {
        const sub = readBoxHeaderFromBuf(buf, trakCursor, child.endOffset);
        if (!sub) break;
        if (sub.type === "mdia") {
          let mdiaCursor = sub.dataOffset;
          for (let k = 0; k < 32 && mdiaCursor + 8 <= sub.endOffset; k++) {
            const leaf = readBoxHeaderFromBuf(buf, mdiaCursor, sub.endOffset);
            if (!leaf) break;
            if (leaf.type === "mdhd") {
              const sec = parseMdhd(buf.subarray(leaf.dataOffset, Math.min(leaf.endOffset, leaf.dataOffset + 36)));
              if (sec !== null && (maxTrackSeconds === null || sec > maxTrackSeconds)) maxTrackSeconds = sec;
              break;
            }
            mdiaCursor = leaf.endOffset;
          }
          break;
        }
        trakCursor = sub.endOffset;
      }
    }
    cursor = child.endOffset;
  }

  return mvexDuration ?? maxTrackSeconds;
}

async function readMp4Duration(handle: FileHandle, fileSize: number): Promise<number | null> {
  let offset = 0;
  let moov: BoxHeader | null = null;
  for (let i = 0; i < MAX_TOP_BOXES && offset + 8 <= fileSize; i++) {
    const box = await readBoxHeader(handle, offset, fileSize);
    if (!box) break;
    if (box.type === "moov") {
      moov = box;
      break;
    }
    offset = box.endOffset;
  }
  if (!moov) return null;

  const moovSize = moov.endOffset - moov.dataOffset;
  if (moovSize > 0 && moovSize <= MAX_HEADER_BYTES) {
    const buf = await readChunk(handle, moov.dataOffset, moovSize);
    return parseMoovBuffer(buf);
  }

  let mvhdTimescale = 0;
  let maxTrackSeconds: number | null = null;
  let mvexDuration: number | null = null;
  let cursor = moov.dataOffset;

  for (let i = 0; i < MAX_CHILD_BOXES && cursor + 8 <= moov.endOffset; i++) {
    const child = await readBoxHeader(handle, cursor, moov.endOffset);
    if (!child) break;
    if (child.type === "mvhd") {
      const data = await readChunk(handle, child.dataOffset, Math.min(36, child.endOffset - child.dataOffset));
      const parsed = parseMvhd(data);
      if (parsed?.seconds != null) return parsed.seconds;
      if (parsed) mvhdTimescale = parsed.timescale;
    } else if (child.type === "mvex") {
      let inner = child.dataOffset;
      for (let j = 0; j < 32 && inner + 8 <= child.endOffset; j++) {
        const sub = await readBoxHeader(handle, inner, child.endOffset);
        if (!sub) break;
        if (sub.type === "mehd") {
          const data = await readChunk(handle, sub.dataOffset, Math.min(16, sub.endOffset - sub.dataOffset));
          mvexDuration = parseMehd(data, mvhdTimescale);
        }
        inner = sub.endOffset;
      }
    } else if (child.type === "trak") {
      let trakCursor = child.dataOffset;
      for (let j = 0; j < 32 && trakCursor + 8 <= child.endOffset; j++) {
        const sub = await readBoxHeader(handle, trakCursor, child.endOffset);
        if (!sub) break;
        if (sub.type === "mdia") {
          let mdiaCursor = sub.dataOffset;
          for (let k = 0; k < 32 && mdiaCursor + 8 <= sub.endOffset; k++) {
            const leaf = await readBoxHeader(handle, mdiaCursor, sub.endOffset);
            if (!leaf) break;
            if (leaf.type === "mdhd") {
              const data = await readChunk(handle, leaf.dataOffset, Math.min(36, leaf.endOffset - leaf.dataOffset));
              const sec = parseMdhd(data);
              if (sec !== null && (maxTrackSeconds === null || sec > maxTrackSeconds)) maxTrackSeconds = sec;
              break;
            }
            mdiaCursor = leaf.endOffset;
          }
          break;
        }
        trakCursor = sub.endOffset;
      }
    }
    cursor = child.endOffset;
  }

  return mvexDuration ?? maxTrackSeconds;
}

/** Reads an EBML element ID (up to 4 bytes, preserving leading marker bits). */
function readEbmlId(buf: Buffer, offset: number): { id: number; length: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset]!;
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 4 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 4 || offset + length > buf.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + buf[offset + i]!;
  return { id, length };
}

/** Reads an EBML VINT data size (up to 8 bytes). Returns `size: null` for unknown/all-ones size. */
function readEbmlSize(buf: Buffer, offset: number): { size: number | null; length: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset]!;
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && (first & mask) === 0) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || offset + length > buf.length) return null;
  const firstValue = first & (mask - 1);
  let allOnes = firstValue === mask - 1;
  let value = firstValue;
  for (let i = 1; i < length; i++) {
    const byte = buf[offset + i]!;
    if (byte !== 0xff) allOnes = false;
    value = value * 256 + byte;
    if (!Number.isSafeInteger(value)) return null;
  }
  if (allOnes) return { size: null, length };
  return { size: value, length };
}

function readUIntBE(buf: Buffer, offset: number, length: number): number | null {
  if (length <= 0 || length > 8 || offset + length > buf.length) return null;
  let value = 0;
  for (let i = 0; i < length; i++) {
    value = value * 256 + buf[offset + i]!;
    if (!Number.isSafeInteger(value)) return null;
  }
  return value;
}

function parseEbmlInfo(buf: Buffer, start: number, end: number): number | null {
  let timestampScale = 1_000_000; // Matroska / WebM default: 1 ms in nanoseconds
  let rawDuration: number | null = null;
  let cursor = start;
  for (let i = 0; i < 128 && cursor < end; i++) {
    const id = readEbmlId(buf, cursor);
    if (!id) break;
    const size = readEbmlSize(buf, cursor + id.length);
    if (!size || size.size === null) break;
    const dataStart = cursor + id.length + size.length;
    const dataEnd = dataStart + size.size;
    if (dataEnd > end) break;
    if (id.id === 0x2ad7b1) {
      const scale = readUIntBE(buf, dataStart, size.size);
      if (scale && scale > 0) timestampScale = scale;
    } else if (id.id === 0x4489) {
      if (size.size === 4) rawDuration = buf.readFloatBE(dataStart);
      else if (size.size === 8) rawDuration = buf.readDoubleBE(dataStart);
    }
    cursor = dataEnd;
  }
  if (rawDuration === null) return null;
  return validSeconds((rawDuration * timestampScale) / 1e9);
}

/** Finds the Segment-relative offset of `Info` (0x1549A966) inside a `SeekHead` (0x114D9B74) element. */
function findInfoOffsetInSeekHead(buf: Buffer, start: number, end: number): number | null {
  let cursor = start;
  for (let i = 0; i < 64 && cursor < end; i++) {
    const id = readEbmlId(buf, cursor);
    if (!id) break;
    const size = readEbmlSize(buf, cursor + id.length);
    if (!size || size.size === null) break;
    const dataStart = cursor + id.length + size.length;
    const dataEnd = dataStart + size.size;
    if (dataEnd > end) break;
    if (id.id === 0x4dbb) {
      let seekId: number | null = null;
      let seekPos: number | null = null;
      let inner = dataStart;
      for (let j = 0; j < 16 && inner < dataEnd; j++) {
        const subId = readEbmlId(buf, inner);
        if (!subId) break;
        const subSize = readEbmlSize(buf, inner + subId.length);
        if (!subSize || subSize.size === null) break;
        const subStart = inner + subId.length + subSize.length;
        const subEnd = subStart + subSize.size;
        if (subEnd > dataEnd) break;
        if (subId.id === 0x53ab) seekId = readUIntBE(buf, subStart, subSize.size);
        else if (subId.id === 0x53ac) seekPos = readUIntBE(buf, subStart, subSize.size);
        inner = subEnd;
      }
      if (seekId === 0x1549a966 && seekPos !== null) return seekPos;
    }
    cursor = dataEnd;
  }
  return null;
}

async function readWebmDuration(handle: FileHandle, fileSize: number, head: Buffer): Promise<number | null> {
  // Verify EBML header element (0x1A45DFA3) and skip past it to Segment (0x18538067).
  const ebmlId = readEbmlId(head, 0);
  if (!ebmlId || ebmlId.id !== 0x1a45dfa3) return null;
  const ebmlSize = readEbmlSize(head, ebmlId.length);
  if (!ebmlSize || ebmlSize.size === null) return null;
  const segOffset = ebmlId.length + ebmlSize.length + ebmlSize.size;
  if (segOffset >= head.length) return null;

  const segId = readEbmlId(head, segOffset);
  if (!segId || segId.id !== 0x18538067) return null;
  const segSize = readEbmlSize(head, segOffset + segId.length);
  if (!segSize) return null;
  const segDataStart = segOffset + segId.length + segSize.length;

  let infoSeekPos: number | null = null;
  let cursor = segDataStart;
  for (let i = 0; i < 64 && cursor < head.length; i++) {
    const id = readEbmlId(head, cursor);
    if (!id) break;
    const size = readEbmlSize(head, cursor + id.length);
    if (!size) break;
    const dataStart = cursor + id.length + size.length;
    if (id.id === 0x1549a966 && size.size !== null) {
      const infoEnd = dataStart + size.size;
      if (infoEnd <= head.length) return parseEbmlInfo(head, dataStart, infoEnd);
      if (size.size <= MAX_HEADER_BYTES && dataStart + size.size <= fileSize) {
        const fullInfo = await readChunk(handle, dataStart, size.size);
        return parseEbmlInfo(fullInfo, 0, fullInfo.length);
      }
      return null;
    }
    if (size.size === null) break;
    const dataEnd = dataStart + size.size;
    if (id.id === 0x114d9b74 && dataEnd <= head.length && infoSeekPos === null) {
      infoSeekPos = findInfoOffsetInSeekHead(head, dataStart, dataEnd);
    }
    // Stop walking once we hit Cluster (0x1F43B675) and fall back to SeekHead if we found one.
    if (id.id === 0x1f43b675 || dataEnd > head.length) break;
    cursor = dataEnd;
  }

  if (infoSeekPos !== null) {
    const absOffset = segDataStart + infoSeekPos;
    if (absOffset < fileSize) {
      const chunk = await readChunk(handle, absOffset, Math.min(16 * 1024, fileSize - absOffset));
      const id = readEbmlId(chunk, 0);
      const size = id?.id === 0x1549a966 ? readEbmlSize(chunk, id.length) : null;
      if (id && size && size.size !== null) {
        const dataStart = id.length + size.length;
        if (dataStart + size.size <= chunk.length) {
          return parseEbmlInfo(chunk, dataStart, dataStart + size.size);
        }
        if (size.size <= MAX_HEADER_BYTES && absOffset + dataStart + size.size <= fileSize) {
          const fullInfo = await readChunk(handle, absOffset + dataStart, size.size);
          return parseEbmlInfo(fullInfo, 0, fullInfo.length);
        }
      }
    }
  }
  return null;
}

/**
 * Reads a video's duration in seconds from its container header (MP4 / M4V / MOV / WebM) without spawning ffmpeg or
 * decoding frames. Returns null if the container has no header duration or cannot be parsed.
 */
export async function readVideoDuration(fullPath: string): Promise<number | null> {
  const handle = await open(fullPath, "r").catch(() => null);
  if (!handle) return null;
  try {
    const info = await handle.stat();
    if (info.size < 16) return null;
    const peek = await readChunk(handle, 0, Math.min(16, info.size));
    if (peek.length < 12) return null;

    // WebM / Matroska starts with the EBML signature 0x1A 0x45 0xDF 0xA3.
    if (peek[0] === 0x1a && peek[1] === 0x45 && peek[2] === 0xdf && peek[3] === 0xa3) {
      const head = await readChunk(handle, 0, Math.min(EBML_HEAD_BYTES, info.size));
      return await readWebmDuration(handle, info.size, head);
    }

    // ISO BMFF / QuickTime (MP4, M4V, MOV): top-level box type is usually `ftyp`, `moov`, `mdat`, `free`, `wide`, `skip`.
    const firstType = peek.toString("latin1", 4, 8);
    if (
      firstType === "ftyp" ||
      firstType === "moov" ||
      firstType === "mdat" ||
      firstType === "free" ||
      firstType === "wide" ||
      firstType === "skip" ||
      firstType === "pdin" ||
      firstType === "meta"
    ) {
      return await readMp4Duration(handle, info.size);
    }

    return null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}
