"use client";

import { useEffect, useState } from "react";
import { cancelUpdateCheck, recheckUnknown, startUpdateCheck, updateCheckState } from "@/app/library/actions";
import { CHECK_CHANGED_EVENT } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";

const POLL_MS = 800;
const announce = () => window.dispatchEvent(new Event(CHECK_CHANGED_EVENT));

/** The check runs in the app, not the page, so leaving the Library and coming back shows the same one. */
export function useUpdateCheck(refreshKey: unknown, initial: UpdateCheckState = { status: "idle" }) {
  // Started from the server's state, so a finished check's panel is not added above the albums after they are drawn.
  const [state, setState] = useState<UpdateCheckState>(initial);

  // `refreshKey` changes when the page's rows do, which is when a download may have dropped a result.
  useEffect(() => {
    let live = true;
    const load = () =>
      updateCheckState()
        .then((next) => live && setState(next))
        .catch(() => undefined);
    void load();
    window.addEventListener(CHECK_CHANGED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(CHECK_CHANGED_EVENT, load);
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
    start: async () => {
      setState(await startUpdateCheck());
      announce();
    },
    /** Asks again about these accounts only, and keeps the other answers. */
    recheck: async (folders: string[]) => {
      setState(await recheckUnknown(folders));
      announce();
    },
    cancel: async () => {
      setState(await cancelUpdateCheck());
      announce();
    },
    reload: async () => setState(await updateCheckState()),
  };
}
