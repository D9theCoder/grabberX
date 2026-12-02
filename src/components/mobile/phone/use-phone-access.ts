"use client";

import { useCallback, useEffect, useState } from "react";
import { NO_PHONE_ACCESS } from "@/lib/mobile-actions";
import type { PhoneAccess, PhoneAction, PhoneActionResult } from "@/lib/mobile-actions";

const OFFLINE_MESSAGE = "Couldn't reach the PC. Check that you're on the same network.";

/**
 * The switches the PC gave this phone. Until they are read, nothing is allowed, so no button offers what fails.
 * `enabled: false` (the offline view) never asks the PC.
 */
export function usePhoneAccess(enabled = true): { access: PhoneAccess; loaded: boolean; refresh: () => Promise<void> } {
  const [access, setAccess] = useState<PhoneAccess>(NO_PHONE_ACCESS);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/m/api/access", { cache: "no-store" });
      const body = (await response.json().catch(() => null)) as { access?: PhoneAccess } | null;
      setAccess(body?.access ? { ...NO_PHONE_ACCESS, ...body.access } : NO_PHONE_ACCESS);
    } catch {
      setAccess(NO_PHONE_ACCESS);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, refresh]);

  return { access, loaded, refresh };
}

/** Asks the PC for one change; the PC checks this phone's switches again, whatever the screen offered. */
export async function phoneAct(action: PhoneAction): Promise<PhoneActionResult> {
  try {
    const response = await fetch("/m/api/act", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(action),
    });
    const body = (await response.json().catch(() => null)) as PhoneActionResult | null;
    if (!body) return { ok: false, error: "That didn't work on the PC. Try again." };
    return body;
  } catch {
    return { ok: false, error: OFFLINE_MESSAGE };
  }
}
