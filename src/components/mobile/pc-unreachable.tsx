"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const CHECK_EVERY_MS = 10_000;
const ANSWER_WITHIN_MS = 3_000;

// HEAD, so the service worker leaves it alone and a saved copy never answers for the PC.
async function pcAnswers(): Promise<boolean> {
  try {
    await fetch("/manifest.webmanifest", {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Shows once the PC stops answering while the app is open, where a tap would otherwise load for minutes.
 * It floats above the tab bar so that arriving late moves nothing.
 */
export function PcUnreachable() {
  const pathname = usePathname();
  // Pairing needs the PC anyway, and the offline view has its own banner.
  return pathname === "/m/pair" || pathname === "/m/offline" ? null : <Notice />;
}

function Notice() {
  const [unreachable, setUnreachable] = useState(false);
  const [offlineHref, setOfflineHref] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let checking = false;
    let misses = 0;
    let timer: number | undefined;

    async function check() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      window.clearTimeout(timer);
      const answered = await pcAnswers();
      checking = false;
      if (stopped) return;
      misses = answered ? 0 : misses + 1;
      // One miss can be a busy connection (a sync takes every one the browser allows), so it asks again first.
      setUnreachable(misses > 1);
      // Without the service worker nothing can open the offline view while the PC is away.
      const from = encodeURIComponent(window.location.pathname + window.location.search);
      setOfflineHref(navigator.serviceWorker?.controller ? `/m/offline?offline=1&from=${from}` : null);
      timer = window.setTimeout(check, misses === 1 ? 0 : CHECK_EVERY_MS);
    }

    const checkNow = () => void check();
    document.addEventListener("visibilitychange", checkNow);
    window.addEventListener("online", checkNow);
    window.addEventListener("offline", checkNow);
    checkNow();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkNow);
      window.removeEventListener("online", checkNow);
      window.removeEventListener("offline", checkNow);
    };
  }, []);

  if (!unreachable) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-[35] mx-auto flex min-h-11 max-w-sm items-center justify-between gap-2 rounded-lg bg-surface pl-3.5 text-small text-ink shadow-float"
    >
      <span>Can’t reach your PC</span>
      {/* A full page load, not a client-side one: only that goes through the service worker. */}
      {offlineHref ? (
        <a href={offlineHref} className="flex min-h-11 items-center px-3.5 font-medium text-accent active:opacity-50">
          Browse offline
        </a>
      ) : null}
    </div>
  );
}
