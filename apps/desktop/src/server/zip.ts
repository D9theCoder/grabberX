import "server-only";
import { createReadStream } from "node:fs";
import { crc32 } from "node:zlib";

export interface ZipEntry {
  /** Name inside the archive. */
  name: string;
  path: string;
  size: number;
  mtime: Date;
}

/** Plain zip, no zip64: 4 GB and 65,535 files at most. Callers check before streaming. */
export const ZIP_MAX_BYTES = 0xffffffff - 64 * 1024 * 1024;
export const ZIP_MAX_FILES = 0xfffe;
const UINT32_MAX = 0xffffffff;

// Bit 3: sizes and CRC follow the data. Bit 11: names are UTF-8.
const FLAGS = 0x0808;

/** A zip record: little-endian fields one after another, each two or four bytes wide. */
function pack(...fields: [width: 2 | 4, value: number][]): Buffer {
  const out = Buffer.alloc(fields.reduce((sum, [width]) => sum + width, 0));
  let at = 0;
  for (const [width, value] of fields) at = width === 2 ? out.writeUInt16LE(value, at) : out.writeUInt32LE(value >>> 0, at);
  return out;
}

/** The DOS time and date fields, with (year - 1980) in 7 bits. */
function dosStamp(date: Date): [2, number][] {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return [
    [2, (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)],
    [2, ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()],
  ];
}

function uniqueZipName(raw: string, used: Set<string>): string {
  const dot = raw.lastIndexOf(".");
  const stem = dot > 0 ? raw.slice(0, dot) : raw;
  const ext = dot > 0 ? raw.slice(dot) : "";
  let name = raw;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem}_${n}${ext}`;
  used.add(name.toLowerCase());
  return name;
}

function checkSize(...sizes: number[]): void {
  if (sizes.some((size) => size > UINT32_MAX)) throw new Error("Zip archive exceeded the 4 GB limit while streaming.");
}

/**
 * Streams the files into a stored (uncompressed) zip. Photos and videos are already compressed, so storing
 * them is as small as deflating and costs no CPU, and nothing is held in memory beyond one read chunk.
 */
export function zipStream(entries: readonly ZipEntry[]): ReadableStream<Uint8Array> {
  async function* generate(): AsyncGenerator<Buffer> {
    const central: Buffer[] = [];
    const usedNames = new Set<string>();
    let offset = 0;
    for (const entry of entries) {
      const name = Buffer.from(uniqueZipName(entry.name, usedNames), "utf8");
      const stamp = dosStamp(entry.mtime);
      const start = offset;
      checkSize(start);
      // Local file header; CRC and sizes are zero because they follow the data.
      const header = Buffer.concat([pack([4, 0x04034b50], [2, 20], [2, FLAGS], [2, 0], ...stamp, [4, 0], [4, 0], [4, 0], [2, name.length], [2, 0]), name]);
      yield header;
      offset += header.length;
      let crc = 0;
      let written = 0;
      for await (const chunk of createReadStream(entry.path)) {
        const bytes = chunk as Buffer;
        crc = crc32(bytes, crc);
        written += bytes.length;
        checkSize(written, offset + written);
        yield bytes;
      }
      // Data descriptor.
      const tail = pack([4, 0x08074b50], [4, crc], [4, written], [4, written]);
      yield tail;
      offset += written + tail.length;
      // Central directory record.
      central.push(
        pack([4, 0x02014b50], [2, 20], [2, 20], [2, FLAGS], [2, 0], ...stamp, [4, crc], [4, written], [4, written], [2, name.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, start]),
        name,
      );
    }
    const directory = Buffer.concat(central);
    checkSize(offset, directory.length);
    yield directory;
    const count = central.length / 2;
    yield pack([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, directory.length], [4, offset], [2, 0]);
  }

  const iterator = generate();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return(undefined);
    },
  });
}
