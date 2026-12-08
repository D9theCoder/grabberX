"use client";

import { useEffect, useState } from "react";
import { cancelUpdateCheck, startUpdateCheck, updateCheckState } from "@/app/library/actions";
import type { UpdateCheckState } from "@/lib/update-check";

const POLL_MS = 800;

/** The check runs in the app, not the page, so leaving the Library and coming back shows the same one. */
export function useUpdateCheck(refreshKey: unknown) {
  const [state, setState] = useState<UpdateCheckState>({ status: "idle" });

  // `refreshKey` changes when the page's rows do, which is when a download may have dropped a result.
  useEffect(() => {
    let live = true;
    updateCheckState()
      .then((next) => live && setState(next))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [refreshKey]);

  const checking = state.status === "checking";
  useEffect(() => {
    if (!checking) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const next = await updateCheckState().catch(() => null);
      if (!live) return;
      if (next) setState(next);
      timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [checking]);

  return {
    state,
    start: async () => setState(await startUpdateCheck()),
    cancel: async () => setState(await cancelUpdateCheck()),
    reload: async () => setState(await updateCheckState()),
  };
}
