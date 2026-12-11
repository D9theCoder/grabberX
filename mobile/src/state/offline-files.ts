import { Directory, DownloadTask, File, Paths } from "expo-file-system";
import type { Folder, SyncStore } from "../core/sync-engine";

// In the app's documents, not its cache, which Android may empty when the phone runs short of space.
const root = () => new Directory(Paths.document, "offline");

function folderOf(folder: Folder): Directory {
  const directory = new Directory(root(), folder);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

const fileOf = (folder: Folder, name: string) => new File(folderOf(folder), name);

export const phoneStore: SyncStore = {
  list: (folder) => folderOf(folder).list().map((entry) => entry.name),
  size: (folder, name) => {
    const file = fileOf(folder, name);
    return file.exists ? file.size : 0;
  },
  async transfer(folder, name, url, headers, signal) {
    const file = fileOf(folder, name);
    const from = file.exists ? file.size : 0;
    // On Android a paused download is only "how many bytes there are", so one cut off by a restart continues too.
    const task =
      from > 0
        ? DownloadTask.fromSavable({ url, fileUri: file.uri, isDirectory: false, headers, resumeData: String(from) }, { signal })
        : File.createDownloadTask(url, file, { headers, signal });
    await (from > 0 ? task.resumeAsync() : task.downloadAsync());
    return fileOf(folder, name).size;
  },
  rename(folder, name, to) {
    const target = fileOf(folder, to);
    if (target.exists) target.delete();
    fileOf(folder, name).rename(to);
  },
  remove(folder, name) {
    const file = fileOf(folder, name);
    if (file.exists) file.delete();
  },
  uri: (folder, name) => new File(root(), folder, name).uri,
  freeBytes: () => Paths.availableDiskSpace,
};

export function wipeOfflineFiles(): void {
  const directory = root();
  if (directory.exists) directory.delete();
}
