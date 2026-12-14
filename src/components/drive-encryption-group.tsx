"use client";

import { useEffect, useState, useTransition } from "react";
import {
  addDriveKeyAction,
  createDriveKeyAction,
  driveRecoveryKeyAction,
  markDriveKeySavedAction,
} from "@/app/settings/drive-actions";
import { Button, SwapLabel } from "@/components/ui/button";
import { Group, InputRow, Row } from "@/components/ui/group";
import { Switch } from "@/components/ui/switch";
import type { DriveKeyStatus, DriveStatus } from "@grabberx/shared/lib/drive";

function keyHint(keys: DriveKeyStatus): string {
  if (keys.error) return keys.error;
  if (!keys.keyId) return "Needed before anything uploads. Used encryption on another PC? Enter that key.";
  if (!keys.saved) return "Not saved yet. Without it, your encrypted files can't be opened if this PC's data is lost.";
  return "Opens your encrypted files on another PC.";
}

/** Settings -> Drive: whether uploads are encrypted, and the key that opens them. */
export function DriveEncryptionGroup({
  encrypt,
  keys,
  disabled,
  onEncrypt,
  onStatus,
  onError,
}: {
  encrypt: boolean;
  keys: DriveKeyStatus;
  disabled: boolean;
  onEncrypt: (on: boolean) => void;
  /** The key changed; here is the status that goes with it. */
  onStatus: (status: DriveStatus) => void;
  onError: (message: string | null) => void;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [entering, setEntering] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [working, startWorking] = useTransition();
  const locked = disabled || working;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  function createKey() {
    onError(null);
    startWorking(async () => {
      const result = await createDriveKeyAction();
      if (!result.ok) return onError(result.error);
      onStatus(result.data.status);
      setCode(result.data.recoveryCode);
      setEntering(false);
    });
  }

  function showKey() {
    onError(null);
    startWorking(async () => {
      const result = await driveRecoveryKeyAction();
      if (!result.ok) return onError(result.error);
      setCode(result.data);
    });
  }

  function addKey() {
    onError(null);
    startWorking(async () => {
      const result = await addDriveKeyAction(draft);
      if (!result.ok) return setDraftError(result.error);
      onStatus(result.data);
      setDraft("");
      setEntering(false);
      setCode(null);
    });
  }

  function markSaved() {
    onError(null);
    startWorking(async () => {
      const result = await markDriveKeySavedAction();
      if (!result.ok) return onError(result.error);
      onStatus(result.data);
      setCode(null);
    });
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code ?? "");
      setCopied(true);
    } catch {
      // Clipboard access can be blocked. The key stays selectable.
    }
  }

  function saveFile() {
    const url = URL.createObjectURL(new Blob([`grabberX recovery key\r\n\r\n${code}\r\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "grabberX recovery key.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Group
      title="Encryption"
      foot="Files are encrypted on this PC before upload, so Google can't see them or their names. Files already on Drive stay as they are."
    >
      <Switch
        className="min-h-11.5 px-3.5 py-2.5"
        label="Encrypt uploads"
        checked={encrypt}
        disabled={disabled}
        onChange={onEncrypt}
      />
      <Row
        label="Recovery key"
        hint={keyHint(keys)}
        hintTone={keys.error || (keys.keyId && !keys.saved) ? "danger" : "default"}
      >
        {keys.keyId ? (
          <Button disabled={locked} aria-expanded={code !== null} onClick={code === null ? showKey : () => setCode(null)}>
            <SwapLabel others={["Show", "Hide"]}>{code === null ? "Show" : "Hide"}</SwapLabel>
          </Button>
        ) : (
          <Button disabled={locked || keys.error !== null} onClick={createKey}>
            Create key
          </Button>
        )}
        <Button
          disabled={locked || keys.error !== null}
          aria-expanded={entering}
          onClick={() => {
            setEntering((open) => !open);
            setDraftError(null);
          }}
        >
          Enter a key
        </Button>
      </Row>
      {code !== null ? (
        <div data-group-text className="flex flex-col gap-2.5 px-3.5 py-3">
          <code data-recovery-key className="font-mono text-code break-words select-all">
            {code}
          </code>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button onClick={() => void copy()}>
              <SwapLabel others={["Copy", "Copied"]}>{copied ? "Copied" : "Copy"}</SwapLabel>
            </Button>
            <Button onClick={saveFile}>Save file</Button>
            {keys.saved ? null : (
              <Button disabled={locked} onClick={markSaved}>
                I saved it
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {entering ? (
        <InputRow
          wide
          label="Key to add"
          placeholder="XXXX-XXXX-XXXX-…"
          value={draft}
          error={draftError ?? undefined}
          disabled={locked}
          onChange={(event) => {
            setDraft(event.target.value);
            setDraftError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && draft.trim()) addKey();
          }}
          after={
            <Button disabled={locked || !draft.trim()} onClick={addKey}>
              Add key
            </Button>
          }
        />
      ) : null}
    </Group>
  );
}
