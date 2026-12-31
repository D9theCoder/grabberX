/** Android's side of adding files of the phone's own: its picker, and reading what was picked a part at a time. */
import { getDocumentAsync } from "expo-document-picker";
import { File, FileMode } from "expo-file-system";
import type { FileHandle } from "expo-file-system";
import { fetch as nativeFetch } from "expo/fetch";
import { formatCount } from "@grabberx/shared/lib/format";
import { FileProblem } from "@grabberx/shared/lib/own-upload";
import type { AddProgress } from "@grabberx/shared/lib/own-upload";
import { act, ApiError, sendOwnPart } from "../core/api";
import type { Fetch, Session } from "../core/api";
import type { OwnFilesPc, PickedFile } from "../core/own-files";
import { asWork } from "./work";

/**
 * Asks Android for photos and videos; null when none were chosen. Its file picker and not its photo picker, which
 * gives neither a file's name nor its date. Nothing is copied: the files are read where they are.
 */
export async function pickMedia() {
  const picked = await getDocumentAsync({ type: ["image/*", "video/*"], multiple: true, copyToCacheDirectory: false });
  return picked.canceled ? null : picked.assets;
}

/** One file is open at a time. */
export function reader() {
  let open: { uri: string; handle: FileHandle } | null = null;
  const close = () => {
    try {
      open?.handle.close();
    } catch {
      // It is gone already.
    }
    open = null;
  };
  return {
    close,
    read: async (file: PickedFile, from: number, to: number): Promise<Uint8Array<ArrayBuffer>> => {
      try {
        if (open?.uri !== file.uri) {
          close();
          open = { uri: file.uri, handle: new File(file.uri).open(FileMode.ReadOnly) };
        }
        const { handle } = open;
        handle.offset = from;
        const bytes = await handle.readBytes(to - from);
        if (bytes.length === to - from) return bytes;
      } catch {
        // Said below.
      }
      close();
      // An app that keeps its files in the cloud may hand them out from start to end only, and not a part.
      throw new FileProblem(`${file.name} couldn't be read. If it is in the cloud, save it on this phone first.`);
    },
  };
}

// The app's own `fetch` turns bytes into text on their way to Android; this one hands them over as they are.
export const sendBytes = nativeFetch as unknown as Fetch;
export const newId = () => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");

/** `session` is asked for each part, as the phone can be paired again meanwhile. */
export async function withPc<T>(session: () => Session | null, stop: AbortSignal, onProgress: (progress: AddProgress) => void, job: (pc: OwnFilesPc) => Promise<T>): Promise<T> {
  const files = reader();
  let line = "Adding files";
  const paired = () => {
    const now = session();
    if (!now) throw new ApiError("unauthorized", "This phone is no longer paired.");
    return now;
  };
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      stop.addEventListener("abort", done);
    });
  try {
    return await asWork(
      () => line,
      () =>
        job({
          act: async (action) => act(paired(), action),
          sendPart: async (query, bytes) => {
            const now = session();
            return now ? sendOwnPart(now, query, bytes, stop, sendBytes) : { ok: false, status: 401, error: "This phone is no longer paired." };
          },
          read: files.read,
          newId,
          stop,
          wait,
          onProgress: (progress) => {
            line = `${formatCount(Math.min(progress.done + 1, progress.total))} of ${formatCount(progress.total)} files to your PC`;
            onProgress(progress);
          },
        }),
    );
  } finally {
    files.close();
  }
}
