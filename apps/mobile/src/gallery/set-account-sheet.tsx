/** Set account: which account an album's updates get, asked where nothing says it or where it has changed (ADR-49). */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { typedAccount } from "@grabberx/shared/lib/own-files";
import type { TypedAccount } from "@grabberx/shared/lib/own-files";
import { canSetAccount, SET_ACCOUNT_HINT, SET_ACCOUNT_INFO, SET_ACCOUNT_REUSED, typedFrom, typedProblem } from "@grabberx/shared/lib/set-account";
import type { KnownAccount } from "@grabberx/shared/lib/set-account";
import { SITES } from "@grabberx/shared/lib/sites";
import { fetchKnownAccount } from "../core/api";
import { TOO_OLD } from "../core/own-files";
import { setAccount, whyNotSet } from "../core/set-account";
import { useLibrary } from "../state/library-context";
import { queueChange, supersede } from "../state/pc-queue";
import { keptAccountOf } from "../state/phone";
import { TOLD_LATER } from "../state/use-change";
import { PrimaryButton, TextButton } from "../ui/controls";
import { FieldRow, Group, SelectRow } from "../ui/group";
import { Sheet } from "../ui/overlays";
import { Text } from "../ui/text";
import { space, type, useColors } from "../ui/theme";

interface Request {
  folder: string;
  say: (text: string, danger?: boolean) => void;
  /** The PC has it. */
  onSet?: () => void;
}

let ask: ((request: Request) => void) | null = null;

export const askSetAccount = (request: Request) => ask?.(request);

/** Holds the one sheet over every screen that can open it. */
export function SetAccountHost() {
  const [request, setRequest] = useState<(Request & { id: number }) | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { session } = useLibrary();
  useEffect(() => {
    ask = (next) => {
      setRequest((last) => ({ ...next, id: (last?.id ?? 0) + 1 }));
      setOpen(true);
    };
    return () => {
      ask = null;
    };
  }, []);
  const close = () => setOpen(false);
  const shown = open && session !== null;
  return (
    <Sheet open={shown} held={busy} onClose={close}>
      {shown && request ? <Contents key={request.id} request={request} onBusy={setBusy} onClose={close} /> : null}
    </Sheet>
  );
}

function Contents({ request: { folder, say, onSet }, onBusy, onClose }: { request: Request; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const { session, access, prefs, problem, changed } = useLibrary();
  const away = problem?.kind === "unreachable";
  const start = useRef(away);
  const colors = useColors();
  /** Undefined until the PC has answered, null from one too old to be asked. */
  const [known, setKnown] = useState<KnownAccount | null | undefined>(undefined);
  const [typed, setTyped] = useState<TypedAccount>(typedFrom({}));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      onBusy(false);
    },
    [],
  );
  useEffect(() => {
    if (!session) return;
    if (start.current) {
      // What this phone knows of it from the PC's list.
      const kept = keptAccountOf(folder);
      setKnown(kept ?? {});
      setTyped(typedFrom(kept ?? {}));
      return;
    }
    fetchKnownAccount(session, folder).then(
      (answer) => {
        if (!alive.current) return;
        setKnown(answer);
        if (answer) setTyped(typedFrom(answer));
      },
      (reason: unknown) => {
        if (!alive.current) return;
        setKnown({});
        setError(reason instanceof Error ? reason.message : "Your PC couldn't be asked. Try again.");
      },
    );
  }, []);

  const blocked = whyNotSet(away, access, prefs.mayDo) ?? (known === null ? TOO_OLD : null);
  const ready = known !== undefined && canSetAccount(typed) && blocked === null;
  const change = (next: TypedAccount) => {
    setError(null);
    setTyped(next);
  };

  async function save() {
    if (!session || !ready || saving) return;
    if (away) {
      queueChange({ action: "account.set", account: folder, linked: typed, saw: keptAccountOf(folder) });
      onSet?.();
      onClose();
      say(`Set the account of ${folder}. ${TOLD_LATER}`);
      return;
    }
    setSaving(true);
    setError(null);
    onBusy(true);
    try {
      const said = await setAccount(session, folder, typed);
      supersede((change) => change.action === "account.set" && change.account.toLowerCase() === folder.toLowerCase());
      await changed();
      onSet?.();
      if (alive.current) onClose();
      say(said);
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : "The account couldn't be saved. Try again.");
    } finally {
      if (alive.current) setSaving(false);
      onBusy(false);
    }
  }

  return (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[type.title, styles.title, { color: colors.ink }]}>
          Set account of {folder}
        </Text>
        <TextButton label="Cancel" disabled={saving} onPress={onClose} />
      </View>
      <Group footer={`${known?.reused ? SET_ACCOUNT_REUSED : SET_ACCOUNT_HINT} ${SET_ACCOUNT_INFO}`}>
        <SelectRow label="Site" value={typed.site} options={SITES.map((site) => ({ value: site.id, label: site.label }))} onChange={(site) => change({ ...typed, site })} />
        <FieldRow
          wide
          label={typed.site === "url" ? "Page URL" : "Account"}
          placeholder={typed.site === "url" ? "Link" : "Username or link"}
          keyboard={typed.site === "url" ? "url" : undefined}
          value={typed.account}
          error={typedProblem(typed)}
          onChange={(raw) => change(typedAccount(typed.site, typed.account, raw))}
        />
      </Group>
      {(error ?? blocked) ? (
        <Text accessibilityLiveRegion="polite" style={[type.small, { color: colors.danger }]}>
          {error ?? blocked}
        </Text>
      ) : null}
      <PrimaryButton label="Save" disabled={!ready || saving} onPress={() => void save()} />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  titleRow: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
});
