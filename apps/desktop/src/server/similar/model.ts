import "server-only";
import { LOOK_SIZE } from "@grabberx/shared/lib/looks-file";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import * as threads from "node:worker_threads";
import { devRoot } from "@/server/dev-root";
import { envSimilar, isPackaged } from "@/server/env";
import { globalSingleton } from "@/server/singleton";

/** The model's picture is square, this many pixels a side. */
export const LOOK_SIDE = 224;
export { LOOK_SIZE };
/** The model takes about 150 MB of memory, so it goes when nobody has asked for a while. */
const REST_MS = 60_000;

interface Model {
  worker: threads.Worker | null;
  asked: Map<number, { resolve: (look: Int8Array | null) => void; reject: (error: Error) => void }>;
  next: number;
  timer?: NodeJS.Timeout;
}

const state = () => globalSingleton("similar-model", (): Model => ({ worker: null, asked: new Map(), next: 0 }));

/** The folder of the runtime and the model, or null when this copy lacks them (a run from source before `npm run fetch:similar`). */
export function similarFolder(): string | null {
  const folder = envSimilar() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "build", "similar"));
  return folder && existsSync(/*turbopackIgnore: true*/ join(folder, "worker.cjs")) && existsSync(/*turbopackIgnore: true*/ join(folder, "model.onnx")) ? folder : null;
}

function fail(worker: threads.Worker, error: Error): void {
  const model = state();
  if (model.worker !== worker) return;
  model.worker = null;
  for (const { reject } of model.asked.values()) reject(error);
  model.asked.clear();
}

function start(folder: string): threads.Worker {
  // Built by name: the bundler would otherwise try to pack the worker, which has to be a plain file.
  const worker = Reflect.construct(threads.Worker, [join(folder, "worker.cjs"), { workerData: { side: LOOK_SIDE, threads: Math.max(1, Math.min(4, Math.floor(availableParallelism() / 3))) } }]) as threads.Worker;
  worker.on("message", ({ id, look }: { id: number; look?: Int8Array }) => {
    const { asked } = state();
    asked.get(id)?.resolve(look?.length === LOOK_SIZE ? look : null);
    asked.delete(id);
  });
  worker.on("error", (error) => fail(worker, error instanceof Error ? error : new Error(String(error))));
  worker.on("exit", () => fail(worker, new Error("The picture model stopped.")));
  worker.unref();
  return worker;
}

/** What a picture of `LOOK_SIDE` by `LOOK_SIDE` RGB pixels looks like, or null when the model can't tell. */
export function lookOf(folder: string, rgb: Uint8Array): Promise<Int8Array | null> {
  const model = state();
  model.worker ??= start(folder);
  clearTimeout(model.timer);
  model.timer = setTimeout(() => void (model.asked.size === 0 && stopModel()), REST_MS);
  model.timer.unref();
  const { worker } = model;
  const id = model.next++;
  return new Promise((resolve, reject) => {
    model.asked.set(id, { resolve, reject });
    worker.postMessage({ id, rgb });
  });
}

export async function stopModel(): Promise<void> {
  const model = state();
  clearTimeout(model.timer);
  const { worker } = model;
  if (!worker) return;
  fail(worker, new Error("The picture model was stopped."));
  await worker.terminate();
}
