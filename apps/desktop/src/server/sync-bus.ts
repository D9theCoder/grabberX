import "server-only";
import { EventEmitter } from "node:events";
import { globalSingleton } from "@/server/singleton";
import { folderChanges } from "@/server/warm-signal";

function bus(): EventEmitter {
  return globalSingleton("sync-bus", () => {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(64);
    folderChanges.on("changed", () => emitter.emit("change"));
    return emitter;
  });
}

/** Signals open desktop SSE sync streams that library, run, or gallery state changed. */
export function notifySyncChange(): void {
  bus().emit("change");
}

/** Subscribes to server-side change notifications. Returns an unsubscribe callback. */
export function subscribeSync(listener: () => void): () => void {
  const emitter = bus();
  emitter.on("change", listener);
  return () => {
    emitter.off("change", listener);
  };
}
