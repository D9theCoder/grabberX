import "server-only";
import { EventEmitter } from "node:events";
import { globalSingleton } from "@/server/singleton";

/** Tells of each run that is put in the queue, so one that ends within a second is not missed. */
export const enqueuedRuns = globalSingleton("run-signal", () => new EventEmitter());
