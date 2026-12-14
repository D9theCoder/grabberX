"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/group";
import type { GrabberXShell, UpdateState } from "@/lib/shell";
import { updateCopy } from "@/lib/update-copy";

export function AppName({ version }: { version: string }) {
  return (
    <>
      grabberX <span className="text-ink-2">Version {version}</span>
    </>
  );
}

/** Settings → About: a manual update check for the desktop app, live while it downloads. */
export function AppUpdate({ shell, version }: { shell: GrabberXShell | undefined; version: string }) {
  // Null until the shell answers: showing the idle sentence first would swap it for another a moment later.
  const [state, setState] = useState<UpdateState | null>(null);
  const [installing, setInstalling] = useState(false);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!shell) return;
    let alive = true;
    void shell.getUpdateState?.().then((current) => {
      if (alive) setState(current ?? { state: "idle" });
    });
    const stop = shell.onUpdateState?.((next) => {
      setNow(new Date());
      setState(next);
    });
    const clock = setInterval(() => setNow(new Date()), 60_000);
    return () => {
      alive = false;
      stop?.();
      clearInterval(clock);
    };
  }, [shell]);

  if (shell && !shell.checkForUpdate) return <Row label={<AppName version={version} />} />;

  const copy = state ? updateCopy(state, now) : null;
  const busy = state?.state === "checking" || state?.state === "downloading";

  async function check() {
    const next = await shell?.checkForUpdate?.();
    if (next) setState(next);
  }

  async function install() {
    setInstalling(true);
    const started = await shell?.installUpdate?.();
    if (!started) setInstalling(false);
  }

  return (
    <Row
      label={<AppName version={version} />}
      hintTone={copy?.tone === "danger" ? "danger" : "default"}
      // One line, kept from the start: no state of the updater moves anything. A long error is in the tooltip.
      hint={
        <span role="status" title={copy?.text} className="block min-h-[1lh] truncate">
          {copy?.text}
        </span>
      }
    >
      {state?.state === "ready" ? (
        <Button variant="primary" className="min-w-37" loading={installing} onClick={() => void install()}>
          Restart and update
        </Button>
      ) : (
        <Button className="min-w-37" loading={busy} disabled={state?.state === "unavailable"} onClick={() => void check()}>
          Check for update
        </Button>
      )}
    </Row>
  );
}
