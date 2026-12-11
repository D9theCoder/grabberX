import { Directory, File, Paths } from "expo-file-system";
import { Asset, requestPermissionsAsync } from "expo-media-library";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import type { OfflineIndexFile } from "@/lib/offline";
import { originalSource } from "../core/api";
import type { Session } from "../core/api";

const exportRoot = () => new Directory(Paths.cache, "export");

/** Removes what earlier saves and shares left behind. */
export function clearExports(): void {
  const directory = exportRoot();
  if (directory.exists) directory.delete();
}

/** Fetches the original from the PC under its own name, which is the name the gallery or the other app shows. */
async function fetchOriginal(session: Session, file: OfflineIndexFile, slot: number): Promise<File> {
  const directory = new Directory(exportRoot(), String(slot));
  directory.create({ intermediates: true, idempotent: true });
  const { uri, headers } = originalSource(session, file);
  return File.downloadFileAsync(uri, new File(directory, file.filename), { headers, idempotent: true });
}

/** Android 10 and later let an app add to the gallery without asking; older ones need the storage permission. */
async function mayAddToGallery(): Promise<boolean> {
  if (Platform.OS !== "android" || Number(Platform.Version) >= 29) return true;
  return (await requestPermissionsAsync(true)).granted;
}

export async function saveToGallery(
  session: Session,
  files: readonly OfflineIndexFile[],
  onProgress: (done: number) => void,
): Promise<{ saved: number; problem: string | null }> {
  if (!(await mayAddToGallery())) return { saved: 0, problem: "Saving needs the storage permission. Allow it in your phone's settings." };
  clearExports();
  let saved = 0;
  let failures = 0;
  let reason = "";
  for (const [slot, file] of files.entries()) {
    onProgress(saved);
    try {
      const local = await fetchOriginal(session, file, slot);
      try {
        await Asset.create(local.uri);
        saved += 1;
      } finally {
        if (local.exists) local.delete();
      }
      failures = 0;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
      console.warn("Couldn't save a file.", error);
      // Three in a row means the PC or the phone has a problem the rest would hit too.
      if (++failures >= 3) break;
    }
  }
  const left = files.length - saved;
  if (left === 0) return { saved, problem: null };
  return { saved, problem: `${left} ${left === 1 ? "file wasn't" : "files weren't"} saved. ${reason.split("\n")[0]!.slice(0, 120)}` };
}

export async function shareFile(session: Session, file: OfflineIndexFile): Promise<void> {
  clearExports();
  const local = await fetchOriginal(session, file, 0);
  // The file stays: the app it is shared to may read it after this returns.
  await Sharing.shareAsync(local.uri);
}
