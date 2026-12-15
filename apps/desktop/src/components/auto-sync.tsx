"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import type { SyncScope } from "@/lib/refresh";
import { RUNS_CHANGED_EVENT } from "@/lib/task-list";

const RECONNECT_MS = 4000;

/**
 * Keeps a desktop page current via a server-sent event stream (`/api/sync?stream=1`), falling back to one-shot
 * checks only if the stream disconnects. `version` is what the page was rendered from; the page reloads only when
 * the server pushes a different one, and a hidden window closes its stream until it comes back into view.
 */
export function AutoSync({
  scope,
  version,
  catchUp,
}: {
  scope: SyncScope;
  version: string;
  /** Brings the page up to date without reloading it. The page reloads when this resolves to false or fails. */
  catchUp?: () => Promise<boolean>;
}) {
  const router = useRouter();
  const rendered = useRef(version);
  // Catching up takes a while, and another change can come in meanwhile: one at a time, then look again.
  const catching = useRef(false);
  useEffect(() => {
    rendered.current = version;
  }, [version]);

  useEffect(() => {
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let alive = true;
    // One reload per new version, so a page that cannot reach it does not reload in a loop.
    let asked = rendered.current;

    const applyVersion = (nextVersion: string) => {
      if (!alive || catching.current || nextVersion === rendered.current || nextVersion === asked) return;
      asked = nextVersion;
      const reload = () => startTransition(() => router.refresh());
      if (!catchUp) return reload();
      catching.current = true;
      void catchUp()
        .catch(() => false)
        .then((done) => {
          catching.current = false;
          if (!alive) return;
          if (done) void checkOnce();
          else reload();
        });
    };

    const closeStream = () => {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (source) {
        source.close();
        source = null;
      }
    };

    async function checkOnce() {
      if (!alive || checking) return;
      checking = true;
      try {
        const response = await fetch(`/api/sync?scope=${encodeURIComponent(scope)}`, { cache: "no-store" });
        if (response.ok) {
          const body = (await response.json()) as { version: string; busy: boolean };
          applyVersion(body.version);
        }
      } catch {
        /* the server is restarting; reconnect will try again */
      } finally {
        checking = false;
      }
    }

    function openStream() {
      if (!alive || source || document.visibilityState !== "visible") return;
      const es = new EventSource(`/api/sync?scope=${encodeURIComponent(scope)}&stream=1`);
      source = es;
      es.addEventListener("version", (event) => {
        try {
          const body = JSON.parse((event as MessageEvent<string>).data) as { version: string };
          applyVersion(body.version);
        } catch {
          /* ignore malformed frames */
        }
      });
      es.onerror = () => {
        // Close instead of relying on browser's tight retry loop, and reconnect cleanly after backoff.
        if (source === es) source = null;
        es.close();
        if (!alive || document.visibilityState !== "visible") return;
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          void checkOnce();
          openStream();
        }, RECONNECT_MS);
      };
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        openStream();
        void checkOnce();
      } else {
        closeStream();
      }
    };

    const onWake = () => {
      if (document.visibilityState === "visible") {
        void checkOnce();
        if (!source) openStream();
      }
    };

    if (document.visibilityState === "visible") openStream();
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(RUNS_CHANGED_EVENT, onWake);
    return () => {
      alive = false;
      closeStream();
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(RUNS_CHANGED_EVENT, onWake);
    };
  }, [router, scope, catchUp]);

  return null;
}
