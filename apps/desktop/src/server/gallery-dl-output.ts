import "server-only";
import type { Settings } from "@grabberx/shared/lib/spec";
import { startProcess } from "@/server/runner";
import type { ProcessHandle } from "@/server/runner";

const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

/**
 * What gallery-dl prints for a short question. Undefined when it failed, took too long or was called off. It runs through
 * `startProcess`, so a stop or timeout ends the whole process tree the way Stop does: the one-file exe is a launcher plus
 * a second process, and killing only the launcher would leave the second one asking the site.
 */
export function askGalleryDl(argv: string[], settings: Pick<Settings, "galleryDlPath" | "mediaRoot">, signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const lines: string[] = [];
  let size = 0;
  let cut = false;
  let handle: ProcessHandle | undefined;
  const stop = (): void => {
    cut = true;
    void handle?.stop();
  };
  handle = startProcess({
    exe: settings.galleryDlPath,
    argv,
    cwd: settings.mediaRoot,
    onEvent: () => {},
    onRaw: (stream, line) => {
      if (stream !== "stdout" || cut) return;
      size += line.length + 1;
      if (size > MAX_OUTPUT_BYTES) {
        stop();
        return;
      }
      lines.push(line);
    },
  });
  signal?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, TIMEOUT_MS);
  timer.unref?.();
  return handle.done.then((result) => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    return cut || result.exitCode !== 0 ? undefined : lines.join("\n");
  });
}
