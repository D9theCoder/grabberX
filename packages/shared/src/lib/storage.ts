/** The space grabberX takes on the PC and on a phone: the sizes a limit can have, and what each thing stored is. */
import { z } from "zod";
import { DRIVE_CACHE_MAX_MB, DRIVE_CACHE_MIN_MB } from "./drive";
import { formatBytes } from "./format";

export const MB = 1024 * 1024;

/** The ready-made sizes, in MB. The slider stops at each, so it moves evenly from small to large. */
const SIZES_MB = [256, 512, 1024, 2048, 5120, 10_240, 20_480, 51_200, 102_400, 204_800, 512_000] as const;
/** Offered where the free space isn't known. */
const ROOM_UNKNOWN_MB = 102_400;
const FEWEST_SIZES = 3;

export interface SizeRange {
  minMB: number;
  maxMB: number;
}

/**
 * The sizes offered for a limit, smallest first. What is saved now is always among them, exactly as it is, so opening the
 * control changes nothing. Sizes past what the device could hold are left to the field for a size of one's own.
 */
export function sizeChoices({ minMB, maxMB }: SizeRange, currentMB: number | null, roomBytes: number | null): number[] {
  const inRange = SIZES_MB.filter((size) => size >= minMB && size <= maxMB);
  const room = roomBytes === null ? ROOM_UNKNOWN_MB : roomBytes / MB;
  const fitting = inRange.filter((size, index) => size <= room || index < FEWEST_SIZES);
  if (currentMB === null) return fitting;
  // The saved 10,000 MB stands for 10 GB too: the two side by side would be no choice.
  return [...fitting.filter((size) => Math.abs(size - currentMB) > currentMB * 0.05), currentMB].sort((a, b) => a - b);
}

export const sizeLabel = (mb: number): string => formatBytes(mb * MB);

/** Where a size sits among the choices: its own place, or the nearest one below it. */
export function sizeIndex(choices: readonly number[], mb: number): number {
  let index = 0;
  for (const [at, choice] of choices.entries()) if (choice <= mb) index = at;
  return index;
}

/** A size typed in GB, in MB, or why it can't be used. A comma is a decimal point. */
export function parseSizeGB(text: string, { minMB, maxMB }: SizeRange): { mb: number } | { error: string } {
  const raw = text.trim().replace(",", ".");
  if (!/^(\d+\.?\d*|\.\d+)$/.test(raw)) return { error: "Type a number of GB, like 3 or 1.5." };
  const mb = Math.round(Number(raw) * 1024);
  if (mb < minMB) return { error: `Use ${sizeLabel(minMB)} or more.` };
  if (mb > maxMB) return { error: `Use ${sizeLabel(maxMB)} or less.` };
  return { mb };
}

/** A limit in GB as it is typed: at most two decimals, none when it is whole. */
export const sizeInGB = (mb: number): string => String(Math.round((mb / 1024) * 100) / 100);

/** What a new limit removes at once. `fixedBytes` is what no limit removes; `trimTo` is how far a cache is brought down. */
export function bytesOver(usedBytes: number, limitMB: number, { fixedBytes = 0, trimTo = 1 }: { fixedBytes?: number; trimTo?: number } = {}): number {
  const limit = limitMB * MB;
  if (usedBytes <= limit) return 0;
  return Math.max(0, Math.min(usedBytes - fixedBytes, usedBytes - limit * trimTo));
}

/** What the PC stores that can be seen in Storage. */
export const PC_STORAGE_IDS = ["phoneCopies", "driveCache", "driveKept", "thumbs", "smooth", "phoneThumbs", "aiEngine", "appData"] as const;
export type PcStorageId = (typeof PC_STORAGE_IDS)[number];

/** What can be cleared. The library, archives, keys, sign-ins, favorites and run records are never among these. */
export const PC_CLEARABLE = ["phoneCopies", "driveCache", "thumbs", "smooth", "phoneThumbs"] as const;
export type PcClearable = (typeof PC_CLEARABLE)[number];
export const isPcClearable = (id: PcStorageId): id is PcClearable => (PC_CLEARABLE as readonly PcStorageId[]).includes(id);

/** What has a limit of its own, and the sizes it may have. The PC checks these again where each is saved. */
export const PC_LIMITS = {
  phoneCopies: { minMB: 256, maxMB: 1_000_000 },
  driveCache: { minMB: DRIVE_CACHE_MIN_MB, maxMB: DRIVE_CACHE_MAX_MB },
  thumbs: { minMB: 256, maxMB: 20_480 },
  smooth: { minMB: 103, maxMB: 1_000_000 },
} as const satisfies Partial<Record<PcClearable, SizeRange>>;
export type PcLimited = keyof typeof PC_LIMITS;
export const PC_LIMITED = Object.keys(PC_LIMITS) as [PcLimited, ...PcLimited[]];
export const isPcLimited = (id: PcStorageId): id is PcLimited => id in PC_LIMITS;

/** The room copies may take on each phone. One choice for every phone. */
export const PHONE_COPIES_LIMIT: SizeRange = { minMB: 500, maxMB: 1_000_000 };
/** One account's own share of that, and the size a file is skipped past. */
export const ACCOUNT_LIMIT: SizeRange = { minMB: 1, maxMB: 1_000_000 };
export const FILE_SIZE_LIMIT: SizeRange = { minMB: 1, maxMB: 100_000 };

/** A full thumbnail cache is brought down to this share of its limit, so the next thumbnail doesn't start it again. */
export const THUMBS_TRIM_TO = 0.9;

const pcStorageItemSchema = z.object({
  // A newer PC may name something this app doesn't know; it is left out of the list but counted in the total.
  id: z.string(),
  bytes: z.number(),
  limitMB: z.number().optional(),
  /** The most it may ever take, where that can't be changed. */
  fixedMB: z.number().optional(),
  /** Free space on the disk it is on; null when that disk doesn't say. */
  freeBytes: z.number().nullable(),
  /** How many accounts are kept (driveKept). */
  count: z.number().optional(),
});

export const pcStorageSchema = z.object({
  items: z.array(pcStorageItemSchema),
  freeBytes: z.number().nullable(),
  /** Copies cleared while this is on are made again by themselves. */
  offlineOn: z.boolean(),
  /** Days a processed video is kept after it was last watched; 0 for until the room is needed. */
  smoothDays: z.number(),
});

export type PcStorage = z.infer<typeof pcStorageSchema>;
export type PcStorageItem = PcStorage["items"][number];

export const pcItem = (storage: PcStorage | null | undefined, id: PcStorageId): PcStorageItem | undefined => storage?.items.find((item) => item.id === id);
export const totalBytes = (items: readonly { bytes: number }[]): number => items.reduce((sum, item) => sum + item.bytes, 0);

export interface StorageText {
  label: string;
  /** What it is, or what happens after Clear, in a few words. */
  hint: string;
  /** The question before Clear, where it needs one, and what it says. */
  ask: string;
  /** What goes first when the limit is lowered. */
  first?: string;
}

/** The PC's items in words, for both apps. */
export const PC_STORAGE_TEXT: Record<PcStorageId, StorageText> = {
  phoneCopies: {
    label: "Copies for phones",
    hint: "Made from your library for phones to keep offline.",
    ask: "Phones keep the copies they already have. While offline copies are on, the PC makes these again.",
    first: "Copies phones no longer need go first, then the last ones in the order under What phones save.",
  },
  driveCache: {
    label: "Opened Drive files",
    hint: "Fetched again when you open them.",
    ask: "These are fetched again when you open them. Google Drive and accounts kept on this PC are not touched.",
    first: "Files not opened for longest go first. Google Drive keeps them all.",
  },
  driveKept: { label: "Drive accounts kept on this PC", hint: "Kept whole, with no limit.", ask: "" },
  thumbs: {
    label: "Thumbnails",
    hint: "Made again as you scroll.",
    ask: "They are made again as you scroll, so the Library is slower at first.",
    first: "Thumbnails not looked at for longest go first.",
  },
  smooth: {
    label: "Processed videos",
    hint: "Smoothed videos, ready to play.",
    ask: "Your original videos stay. A cleared video has to be processed again, which can take hours with RIFE or EMA-VFI.",
    first: "Videos not watched for longest go first. Your original videos stay.",
  },
  phoneThumbs: { label: "Thumbnails for phones", hint: "Made again when a phone asks.", ask: "Phones keep the thumbnails they already have. The PC makes these again when a phone asks." },
  aiEngine: { label: "AI engine", hint: "RIFE and EMA-VFI. Set up and removed under Motion.", ask: "" },
  appData: { label: "Search, history and app data", hint: "grabberX needs this, so it isn't cleared here.", ask: "" },
};

/**
 * The colours of the overview's bar, as pairs for light and dark. An item keeps its own, whatever its size, and the
 * neighbours can be told apart without colour vision in this order. The last is for what can't be cleared.
 */
const PART_COLORS = [
  ["#257de0", "#338ced"],
  ["#f47230", "#e76624"],
  ["#00b894", "#00a888"],
  ["#f2a600", "#d28e05"],
  ["#ee7fac", "#e24d8b"],
  ["#008a17", "#0aac23"],
  ["#6a4ce2", "#9887ef"],
  ["#8e8e93", "#8e8e93"],
] as const;

export interface StoragePart {
  label: string;
  bytes: number;
  /** 0 to 1. */
  share: number;
  light: string;
  dark: string;
}

/** The bar's parts, in the order the items are listed; an empty one isn't drawn. */
export function storageParts(items: readonly { label: string; bytes: number }[]): StoragePart[] {
  const total = totalBytes(items);
  return items
    .map(({ label, bytes }, index) => {
      const [light, dark] = PART_COLORS[Math.min(index, PART_COLORS.length - 1)]!;
      return { label, bytes, share: total > 0 ? bytes / total : 0, light, dark };
    })
    .filter((part) => part.bytes > 0);
}

/** What a new limit does at once, said before it is saved. */
export function limitNote(usedBytes: number | null, limitMB: number, room: { fixedBytes?: number; trimTo?: number } = {}, first = ""): string {
  if (usedBytes === null) return first;
  const over = bytesOver(usedBytes, limitMB, room);
  return over > 0 ? `About ${formatBytes(over)} will be removed. ${first}`.trim() : "Nothing stored now is removed.";
}

/** "1.2 GB used · 80 GB free". */
export const usedAndFree = (usedBytes: number | null, freeBytes: number | null): string =>
  [usedBytes === null ? null : `${formatBytes(usedBytes)} used`, freeBytes === null ? null : `${formatBytes(freeBytes)} free`].filter(Boolean).join(" · ");
