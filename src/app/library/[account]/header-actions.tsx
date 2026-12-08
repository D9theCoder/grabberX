"use client";

import { useState } from "react";
import { updateAccount } from "@/app/library/actions";
import { Button, SwapLabel } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { RunStatus } from "@/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAccountMessage } from "@/lib/update-messages";
import type { UpdateMessage } from "@/lib/update-messages";

/** Open folder and Update. Update reads Queued or Running while the account has a run. */
export function HeaderActions({ account, runStatus }: { account: string; runStatus?: RunStatus }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<UpdateMessage | null>(null);

  async function update() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await updateAccount(account);
      if (result.ok) notifyRunsChanged();
      setMessage(result.ok ? updateAccountMessage(account, result.data) : { tone: "danger", text: result.error });
    } catch {
      setMessage({ tone: "danger", text: "The update couldn't be started." });
    } finally {
      setBusy(false);
    }
  }

  function openFolder() {
    void fetch("/api/open-folder", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: account }),
    })
      .then((response) => {
        if (!response.ok) setMessage({ tone: "danger", text: "The folder couldn't be opened." });
      })
      .catch(() => setMessage({ tone: "danger", text: "The folder couldn't be opened." }));
  }

  return (
    <div className="relative flex flex-col items-end">
      <div className="flex gap-2">
        <Button onClick={openFolder}>Open folder</Button>
        <Button variant="primary" loading={busy} disabled={runStatus !== undefined} onClick={() => void update()}>
          <SwapLabel others={["Update", "Queued", "Running"]}>
            {runStatus === undefined ? "Update" : runStatus === "queued" ? "Queued" : "Running"}
          </SwapLabel>
        </Button>
      </div>
      {/* Hangs under the buttons: in the flow it pushed the title and every picture down. */}
      <p
        role="status"
        className={cn(
          "absolute top-full right-0 m-0 mt-1 w-max max-w-[70vw] text-right text-small",
          message?.tone === "danger" ? "text-danger" : "text-ink-2",
        )}
      >
        {message?.text}
      </p>
    </div>
  );
}
