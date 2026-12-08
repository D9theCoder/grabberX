"use client";

import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef } from "react";
import type { SyncScope } from "@/lib/refresh";
import { RUNS_CHANGED_EVENT } from "@/lib/task-list";

const BUSY_POLL_MS = 2000;
const IDLE_POLL_MS = 4000;

/**
 * Keeps a desktop page current. `version` is what the page was rendered from; the page is fetched again only when the
 * server reports a different one, so an unchanged page is never re-rendered. A hidden window does not ask.
 */
export function AutoSync({ scope, version }: { scope: SyncScope; version: string }) {
  const router = useRouter();
  const rendered = useRef(version);
  useEffect(() => {
    rendered.current = version;
  }, [version]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let loading = false;
    let again = false;
    let alive = true;
    // One reload per new version, so a page that cannot reach it does not reload in a loop.
    let asked = rendered.current;

    async function check() {
      clearTimeout(timer);
      if (loading) {
        again = true;
        return;
      }
      loading = true;
      let busy = false;
      try {
        const response = await fetch(`/api/sync?scope=${encodeURIComponent(scope)}`, { cache: "no-store" });
        if (response.ok) {
          const body = (await response.json()) as { version: string; busy: boolean };
          busy = body.busy;
          if (alive && body.version !== rendered.current && body.version !== asked) {
            asked = body.version;
            startTransition(() => router.refresh());
          }
        }
      } catch {
        /* the server is restarting; ask again at the next tick */
      } finally {
        loading = false;
      }
      if (!alive) return;
      if (again) {
        again = false;
        void check();
      } else if (document.visibilityState === "visible") {
        timer = setTimeout(check, busy ? BUSY_POLL_MS : IDLE_POLL_MS);
      }
    }

    // Coming back to the window checks at once: files may have been added or removed in Explorer meanwhile.
    const now = () => {
      if (document.visibilityState === "visible") void check();
    };
    timer = setTimeout(check, IDLE_POLL_MS);
    window.addEventListener("focus", now);
    document.addEventListener("visibilitychange", now);
    window.addEventListener(RUNS_CHANGED_EVENT, now);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener("focus", now);
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener(RUNS_CHANGED_EVENT, now);
    };
  }, [router, scope]);

  return null;
}
