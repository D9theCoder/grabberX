import "server-only";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globalSingleton } from "@/server/singleton";

/** What the shell's browser window read, or why it read nothing: the site's check wasn't passed, or it failed. */
interface Browsed {
  kind: "browsed";
  id: number;
  pages?: unknown[];
  problem?: "check" | "closed" | "failed";
  detail?: string;
}

interface ParentPort {
  on(event: "message", listener: (message: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

export interface BrowsedPage {
  /** For `extractor.page.saved`. It holds the site's cookies, so it goes as soon as the run ends. */
  file: string;
  remove: () => Promise<void>;
}

export type BrowsePage = (url: string, options: { mayShow: boolean; signal: AbortSignal }) => Promise<BrowsedPage | "check" | "failed">;

const waiting = globalSingleton("browse", () => ({ next: 1, listening: false, answers: new Map<number, (answer: Browsed) => void>() }));

/**
 * Asks the Electron shell to read a page in a browser window (electron/browse.cjs, ADR-43). Null without the shell: a run
 * from source, or a server on its own.
 */
export function browser(): BrowsePage | null {
  const { parentPort } = process as unknown as { parentPort?: ParentPort };
  if (!parentPort) return null;
  if (!waiting.listening) {
    waiting.listening = true;
    parentPort.on("message", ({ data }) => {
      const answer = data as Browsed | null;
      if (answer?.kind !== "browsed") return;
      waiting.answers.get(answer.id)?.(answer);
      waiting.answers.delete(answer.id);
    });
  }
  return async (url, { mayShow, signal }) => {
    if (signal.aborted) return "failed";
    const id = waiting.next++;
    const answer = await new Promise<Browsed>((resolve) => {
      waiting.answers.set(id, resolve);
      signal.addEventListener("abort", () => {
        parentPort.postMessage({ kind: "browse-stop", id });
        waiting.answers.delete(id);
        resolve({ kind: "browsed", id, problem: "closed" });
      }, { once: true });
      parentPort.postMessage({ kind: "browse", id, url, mayShow });
    });
    if (answer.problem === "failed") console.warn(`grabberX: the browser window could not read a page: ${answer.detail ?? "no reason given"}`);
    if (answer.problem || !answer.pages?.length) return answer.problem === "failed" ? "failed" : "check";
    const folder = await mkdtemp(join(tmpdir(), "grabberx-browsed-"));
    const file = join(folder, "page.json");
    await writeFile(file, JSON.stringify(answer));
    return { file, remove: () => rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined) };
  };
}
