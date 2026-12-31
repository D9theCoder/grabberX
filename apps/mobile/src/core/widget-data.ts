import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";

/** How many pictures the widget gets to choose from: enough for a different one every hour of a day or so. */
export const WIDGET_ITEMS = 40;

export interface WidgetChoice {
  mode: "random" | "latest";
  /** Empty, or an account that's gone, is every account. */
  account: string;
}

export interface WidgetPlace {
  local: string | null;
  remote: string | null;
  /** Its small picture on Google Drive, for when the PC can't be reached. */
  drive?: string | null;
}

export interface WidgetPayload {
  mode: "random" | "latest";
  title: string;
  items: (WidgetPlace & { account: string })[];
}

/**
 * What the home screen widget draws from. A random photo picks among the chosen account's photos (a video has no
 * picture to show but its poster); the latest downloads are the newest files of either kind. `where` says where a
 * file's picture is: on the phone, on the PC or on Google Drive.
 */
export function widgetPayload(
  files: readonly OfflineIndexFile[],
  choice: WidgetChoice,
  where: (picked: readonly OfflineIndexFile[]) => (file: OfflineIndexFile) => WidgetPlace,
  random: () => number = Math.random,
): WidgetPayload {
  const known = choice.account !== "" && files.some((file) => file.account === choice.account);
  const account = known ? choice.account : "";
  const mine = account ? files.filter((file) => file.account === account) : files;
  const picked = choice.mode === "latest" ? newest(mine, WIDGET_ITEMS) : sample(mine.filter((file) => file.kind === "image"), WIDGET_ITEMS, random);
  const placeOf = where(picked);
  const items = picked.map((file) => ({ ...placeOf(file), account: file.account })).filter(({ local, remote, drive }) => local !== null || remote !== null || Boolean(drive));
  const title = choice.mode === "latest" ? (account ? `Latest from ${account}` : "Latest downloads") : account;
  return { mode: choice.mode, title, items };
}

/** The `count` newest, newest first, without sorting the whole library. */
export function newest(files: readonly OfflineIndexFile[], count: number): OfflineIndexFile[] {
  const kept: OfflineIndexFile[] = [];
  for (const file of files) {
    if (kept.length === count && file.mtime <= kept[count - 1]!.mtime) continue;
    let at = kept.length;
    while (at > 0 && kept[at - 1]!.mtime < file.mtime) at--;
    kept.splice(at, 0, file);
    if (kept.length > count) kept.pop();
  }
  return kept;
}

/** Up to `count` files, each as likely as any other, without copying the whole list. */
export function sample<T>(items: readonly T[], count: number, random: () => number = Math.random): T[] {
  if (items.length <= count) return [...items];
  const chosen = new Set<number>();
  // Floyd's way: exactly `count` draws, no retries.
  for (let top = items.length - count; top < items.length; top++) {
    const pick = Math.floor(random() * (top + 1));
    chosen.add(chosen.has(pick) ? top : pick);
  }
  return [...chosen].map((index) => items[index]!);
}
