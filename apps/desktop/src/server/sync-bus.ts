import "server-only";
import { EventEmitter } from "node:events";
import { folderChanges } from "@/server/warm-signal";

const SYNC_BUS = Symbol.for("gather.sync-bus");

interface SyncBusState {
  emitter: EventEmitter;
  subscribed: boolean;
}

function bus(): SyncBusState {
  const holder = globalThis as Record<symbol, SyncBusState | undefined>;
  let state = holder[SYNC_BUS];
  if (!state) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(64);
    state = { emitter, subscribed: false };
    holder[SYNC_BUS] = state;
  }
  if (!state.subscribed) {
    state.subscribed = true;
    folderChanges.on("changed", () => {
      state.emitter.emit("change");
    });
  }
  return state;
}

/** Signals open desktop SSE sync streams that library, run, or gallery state changed. */
export function notifySyncChange(): void {
  bus().emitter.emit("change");
}

/** Subscribes to server-side change notifications. Returns an unsubscribe callback. */
export function subscribeSync(listener: () => void): () => void {
  const { emitter } = bus();
  emitter.on("change", listener);
  return () => {
    emitter.off("change", listener);
  };
}
