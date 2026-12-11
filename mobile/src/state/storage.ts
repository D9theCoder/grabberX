import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import type { Session } from "../core/api";
import { parseListing } from "../core/listing";
import type { Listing } from "../core/listing";
import { LIBRARY_SORTS } from "../core/library";
import type { LibrarySort } from "../core/library";
import { COLUMN_CHOICES } from "../core/library";
import type { Columns } from "../core/library";
import { HISTORY_FILTERS } from "../core/runs";
import type { HistoryFilter } from "../core/runs";

const SESSION_KEY = "grabberx.session";
const listingFile = () => new File(Paths.document, "listing.json");
const prefsFile = () => new File(Paths.document, "prefs.json");

export interface Prefs {
  sort: LibrarySort;
  /** When each album was last opened on this phone, by folder name. */
  openedAt: Record<string, number>;
  /** The person paused the offline sync. */
  syncPaused: boolean;
  /** How many tiles across an album's grid. */
  columns: Columns;
  historyFilter: HistoryFilter;
  videoAutoplay: boolean;
  videoMuted: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  sort: "opened",
  openedAt: {},
  syncPaused: false,
  columns: 3,
  historyFilter: "all",
  videoAutoplay: false,
  videoMuted: false,
};

export async function loadSession(): Promise<Session | null> {
  try {
    const value = JSON.parse((await SecureStore.getItemAsync(SESSION_KEY)) ?? "null") as Partial<Session> | null;
    return value?.baseUrl && value.token ? { baseUrl: value.baseUrl, token: value.token } : null;
  } catch {
    return null;
  }
}

export function saveSession(session: Session): Promise<void> {
  return SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
}

async function read(file: File): Promise<string | null> {
  try {
    return file.exists ? await file.text() : null;
  } catch {
    return null;
  }
}

async function write(file: File, text: string): Promise<void> {
  if (!file.exists) file.create();
  await file.write(text);
}

export async function loadListing(): Promise<Listing | null> {
  const text = await read(listingFile());
  return text === null ? null : parseListing(text);
}

export function saveListing(listing: Listing): Promise<void> {
  return write(listingFile(), JSON.stringify(listing));
}

export async function loadPrefs(): Promise<Prefs> {
  try {
    const value = JSON.parse((await read(prefsFile())) ?? "{}") as Partial<Prefs>;
    return {
      sort: LIBRARY_SORTS.some((sort) => sort.value === value.sort) ? value.sort! : DEFAULT_PREFS.sort,
      openedAt: value.openedAt ?? {},
      syncPaused: value.syncPaused === true,
      columns: COLUMN_CHOICES.find((choice) => choice === value.columns) ?? DEFAULT_PREFS.columns,
      historyFilter: HISTORY_FILTERS.find((item) => item.value === value.historyFilter)?.value ?? DEFAULT_PREFS.historyFilter,
      videoAutoplay: value.videoAutoplay === true,
      videoMuted: value.videoMuted === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: Prefs): Promise<void> {
  return write(prefsFile(), JSON.stringify(prefs));
}

export async function forgetEverything(): Promise<void> {
  await SecureStore.deleteItemAsync(SESSION_KEY);
  for (const file of [listingFile(), prefsFile()]) {
    if (file.exists) file.delete();
  }
}
