"use client";

import { useState } from "react";
import { updateAccount } from "@/app/library/actions";
import { FolderIcon } from "@/components/icons";
import { Button, SwapLabel } from "@/components/ui/button";
import { GlassBar } from "@/components/ui/glass";
import { cn } from "@/lib/cn";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import { notifyRunsChanged } from "@/lib/task-list";
import { updateAccountMessage } from "@/lib/update-messages";
import type { UpdateMessage } from "@/lib/update-messages";

/** Open folder and Update. Update reads Queued or Running while the account has a run. */
export function HeaderActions({
  account,
  runStatus,
  hasLocalFolder = true,
}: {
  account: string;
  runStatus?: RunStatus;
  hasLocalFolder?: boolean;
}) {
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
    // The status has its own room: beside the buttons, or under them when the window is narrow. It covers nothing.
    <div className="flex min-w-0 flex-1 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
      <div className="flex gap-2">
        <GlassBar>
          {hasLocalFolder ? (
            <Button icon={<FolderIcon />} onClick={openFolder}>
              Open folder
            </Button>
          ) : null}
          <Button variant="primary" loading={busy} disabled={runStatus !== undefined} onClick={() => void update()}>
            <SwapLabel others={["Update", "Queued", "Running"]}>
              {runStatus === undefined ? "Update" : runStatus === "queued" ? "Queued" : "Running"}
            </SwapLabel>
          </Button>
        </GlassBar>
      </div>
      <p
        role="status"
        className={cn(
          "m-0 min-h-8 w-full text-right text-small leading-[15px] sm:order-first sm:min-h-0 sm:w-auto sm:min-w-0 sm:flex-1",
          message?.tone === "danger" ? "text-danger" : "text-ink-2",
        )}
      >
        {message?.text}
      </p>
    </div>
  );
}
