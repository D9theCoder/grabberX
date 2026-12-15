"use client";

import { useEffect, useState } from "react";
import { SwitchRow } from "@/components/setting-fields";
import type { GrabberXShell } from "@/lib/shell";

const FAILED = "Windows didn't take the change. Try again.";

/** Windows keeps this choice, not grabberX's settings, so it is read from there each time the page opens. */
export function StartWithWindows({ shell }: { shell: GrabberXShell | undefined }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void shell?.startsWithWindows?.().then(setOn, () => {});
  }, [shell]);

  async function change(next: boolean) {
    setSaved(false);
    const now = (await shell?.setStartWithWindows?.(next).catch(() => null)) ?? null;
    if (now !== null) setOn(now);
    setFailed(now !== next);
    setSaved(now === next);
  }

  return (
    <SwitchRow
      label="Start grabberX with Windows"
      checked={on === true}
      disabled={on === null}
      onChange={(next) => void change(next)}
      saved={saved}
      hint={failed ? FAILED : "It starts in the tray, without a window, so automatic updates run from sign-in."}
      hintTone={failed ? "danger" : undefined}
    />
  );
}
