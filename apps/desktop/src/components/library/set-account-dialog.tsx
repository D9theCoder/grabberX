"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { readAccount, saveAccount } from "@/app/library/actions";
import { AccountField } from "@/components/download/account-field";
import { InfoTip } from "@/components/ui/info-tip";
import { DialogActions, LookDialog } from "@/components/ui/look-dialog";
import { typedAccount } from "@grabberx/shared/lib/own-files";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { accountSetMessage, canSetAccount, SET_ACCOUNT_HINT, SET_ACCOUNT_INFO, SET_ACCOUNT_REUSED, typedFrom, typedProblem } from "@grabberx/shared/lib/set-account";
import type { KnownAccount } from "@grabberx/shared/lib/set-account";

type Said = { tone: "info" | "danger"; text: string };

function SetAccountForm({ folder, onClose, onDone }: { folder: string; onClose: () => void; onDone: (said: Said) => void }) {
  /** Null until the PC has said what is known of it. */
  const [known, setKnown] = useState<KnownAccount | null>(null);
  const [typed, setTyped] = useState<TypedAccount>(typedFrom({}));
  const [saving, setSaving] = useState(false);
  /** Why it wasn't saved; said under the field until that changes. */
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const start = (answer: KnownAccount) => {
      if (!live) return;
      setKnown(answer);
      setTyped(typedFrom(answer));
    };
    readAccount(folder).then(start, () => start({}));
    return () => {
      live = false;
    };
  }, [folder]);

  const change = (next: (current: TypedAccount) => TypedAccount) => {
    setRefused(null);
    setTyped(next);
  };
  const ready = known !== null && canSetAccount(typed);

  async function save() {
    setSaving(true);
    setRefused(null);
    try {
      const result = await saveAccount(folder, typed);
      if (result.ok) onDone({ tone: "info", text: accountSetMessage(result.data.folder, result.data.linked, result.data.readsAll) });
      else setRefused(result.error);
    } catch {
      setRefused("The account couldn't be saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !saving) void save();
      }}
      className="flex flex-col gap-4"
    >
      <p className="m-0 text-label text-ink-2">
        {known?.reused ? SET_ACCOUNT_REUSED : SET_ACCOUNT_HINT}
        <span className="inline-flex align-text-bottom">
          <InfoTip about="Set account">{SET_ACCOUNT_INFO}</InfoTip>
        </span>
      </p>
      <fieldset disabled={saving || known === null} className="m-0 min-w-0 border-0 p-0">
        <AccountField
          site={typed.site}
          value={typed.account}
          accounts={[]}
          error={refused ?? typedProblem(typed)}
          onSite={(site) => change((current) => ({ ...current, site }))}
          onInput={(raw) => change((current) => typedAccount(current.site, current.account, raw))}
          onPick={() => undefined}
        />
      </fieldset>
      <DialogActions confirm="Save" busy={saving} disabled={!ready} onCancel={onClose} />
    </form>
  );
}

/** Says which account the updates of an album get, where nothing else does or where that has changed. */
export function SetAccountDialog({ folder, onClose, onMessage }: { folder: string | null; onClose: () => void; onMessage: (message: Said) => void }) {
  const router = useRouter();
  return (
    <LookDialog open={folder !== null} title={`Set account of ${folder ?? ""}`} wide onClose={onClose}>
      {folder !== null ? (
        <SetAccountForm
          key={folder}
          folder={folder}
          onClose={onClose}
          onDone={(said) => {
            onClose();
            onMessage(said);
            router.refresh();
          }}
        />
      ) : null}
    </LookDialog>
  );
}
