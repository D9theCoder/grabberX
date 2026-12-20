/** Settings → Storage in words, and what a phone can do about the PC's side of it, older PCs included. */
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import type { PhoneOfflineSettings } from "@grabberx/shared/lib/offline";
import type { SmoothLibrary } from "@grabberx/shared/lib/smooth-cache";
import { isPcClearable, MB, PC_STORAGE_IDS, pcItem, sizeLabel } from "@grabberx/shared/lib/storage";
import type { PcClearable, PcLimited, PcStorage, PcStorageId } from "@grabberx/shared/lib/storage";
import type { PcSettings } from "./api";
import type { KeepPrefs } from "./keep";
import type { KeepSnapshot } from "./keep-engine";

/** One thing the PC stores, as the phone lists it. */
export interface PcStorageRow {
  id: PcStorageId;
  /** Null where the PC can't say. */
  bytes: number | null;
  limitMB?: number;
  freeBytes: number | null;
  clearable: boolean;
}

/**
 * What the phone can show of the PC's storage. A PC from before Storage (`storage` null) says less: the limits among its
 * settings, and the sizes of what a phone could clear already.
 */
export function pcStorageRows(storage: PcStorage | null, settings: PcSettings | null, smooth: SmoothLibrary | null): PcStorageRow[] {
  if (storage) {
    return PC_STORAGE_IDS.flatMap((id) => {
      const item = pcItem(storage, id);
      return item ? [{ id, bytes: item.bytes, limitMB: item.limitMB, freeBytes: item.freeBytes, clearable: isPcClearable(id) }] : [];
    });
  }
  const rows: PcStorageRow[] = [];
  if (settings) rows.push({ id: "phoneCopies", bytes: null, limitMB: settings.offline.pcCacheMB, freeBytes: null, clearable: false });
  if (settings?.drive) rows.push({ id: "driveCache", bytes: settings.drive.cacheBytes, limitMB: settings.drive.cacheLimitMB, freeBytes: null, clearable: true });
  if (smooth) rows.push({ id: "smooth", bytes: smooth.usedBytes, freeBytes: null, clearable: true });
  return rows;
}

/** `older` is a PC from before Storage, which has actions of its own for what it can do. */
export function clearPcAction(id: PcClearable, older: boolean): PhoneAction {
  if (older && id === "driveCache") return { action: "drive.clearCache" };
  if (older && id === "smooth") return { action: "smooth.clear" };
  return { action: "storage.clear", id };
}

export function limitPcAction(id: PcLimited, limitMB: number, older: boolean): PhoneAction {
  if (older && id === "phoneCopies") return { action: "offline.save", patch: { pcCacheMB: limitMB } };
  if (older && id === "driveCache") return { action: "drive.save", patch: { cacheLimitMB: limitMB } };
  return { action: "storage.limit", id, limitMB };
}

const counted = (count: number, one: string) => `${formatCount(count)} ${one}${count === 1 ? "" : "s"}`;

/** "Favorites, 3 accounts, 12 files by hand". */
export function keepSummary(keep: KeepPrefs): string {
  const accounts = Object.keys(keep.accounts).length;
  const pinned = Object.keys(keep.pinned).length;
  const parts = [
    keep.favorites ? "favorites" : null,
    accounts > 0 ? counted(accounts, "account") : null,
    pinned > 0 ? `${counted(pinned, "file")} by hand` : null,
    keep.autoOpened === "off" ? null : "what you open",
  ].filter((part) => part !== null);
  const text = parts.join(", ");
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : "Nothing yet";
}

const ORDER = { newest: "newest first", oldest: "oldest first", smallest: "smallest first" } as const;

/** "Very high quality, newest first". */
export function copiesSummary(offline: PhoneOfflineSettings): string {
  return offline.enabled ? `${OFFLINE_QUALITY_SPECS[offline.quality].label}, ${ORDER[offline.order ?? "newest"]}` : "Off";
}

export function whenSummary({ onlyWhenCharging, onlyUnmetered }: { onlyWhenCharging: boolean; onlyUnmetered: boolean }): string {
  if (onlyWhenCharging) return onlyUnmetered ? "While charging, on Wi-Fi" : "While charging";
  return onlyUnmetered ? "On Wi-Fi" : "Any time";
}

type KeptSizes = Pick<KeepSnapshot, "held" | "bytes" | "openedHeld" | "openedBytes">;

/** What is kept here on purpose (by hand, favorites, accounts): everything kept but the files kept because they were opened. */
export const keptOnPurpose = (kept: KeptSizes): { held: number; bytes: number } => ({
  held: Math.max(0, kept.held - kept.openedHeld),
  bytes: Math.max(0, kept.bytes - kept.openedBytes),
});

/** "120 MB of 2 GB" while opened files are kept, and what is left of them, or "Off", once they aren't. */
export function openedSummary(keep: Pick<KeepPrefs, "autoOpened" | "openedLimitMB">, bytes: number): string {
  if (keep.autoOpened !== "off") return `${formatBytes(bytes)} of ${sizeLabel(keep.openedLimitMB)}`;
  return bytes > 0 ? `${formatBytes(bytes)}. Off` : "Off";
}

export const toMB = (bytes: number): number => Math.round(bytes / MB);
