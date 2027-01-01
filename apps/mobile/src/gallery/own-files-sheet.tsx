/** New folder and Add files: photos and videos of the phone's own, copied into the library on the PC (ADR-45). */
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { formatBytes, formatCount } from "@grabberx/shared/lib/format";
import { typedAccount } from "@grabberx/shared/lib/own-files";
import type { AddProgress } from "@grabberx/shared/lib/own-upload";
import { SITES } from "@grabberx/shared/lib/sites";
import { counted } from "../core/look";
import { checkNewFolder, copyingLine, saveInto, saveNewFolder, whyNotAdd, withPicked } from "../core/own-files";
import type { NewFolder, PickedFile } from "../core/own-files";
import { useLibrary } from "../state/library-context";
import { addLater } from "../state/outbox";
import { pickMedia, withPc } from "../state/own-files";
import { asWork } from "../state/work";
import { PrimaryButton, SecondaryButton, TextButton } from "../ui/controls";
import { openScreen } from "../ui/go";
import { FieldRow, Group, Row, SelectRow, SwitchRow } from "../ui/group";
import { Sheet } from "../ui/overlays";
import { ProgressRail } from "../ui/progress-rail";
import { Text } from "../ui/text";
import { space, type, useColors } from "../ui/theme";

/** `folder` is the one that gets the files, null for a new one. */
interface Request {
  folder: string | null;
  say: (text: string, danger?: boolean) => void;
}

let ask: ((request: Request) => void) | null = null;

export const askNewFolder = (say: Request["say"]) => ask?.({ folder: null, say });
export const askAddFiles = (folder: string, say: Request["say"]) => ask?.({ folder, say });

/** Holds the one sheet over every screen, so that no screen that goes takes a copy that is under way with it. */
export function OwnFilesHost() {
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
  // Unpaired meanwhile: there is no PC to add anything to.
  const shown = open && session !== null;
  return (
    <Sheet open={shown} held={busy} onClose={close}>
      {shown && request ? <Contents key={request.id} request={request} onBusy={setBusy} onClose={close} /> : null}
    </Sheet>
  );
}

function Contents({ request: { folder, say }, onBusy, onClose }: { request: Request; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const { session, access, prefs, problem, changed, listing } = useLibrary();
  const away = problem?.kind === "unreachable";
  const colors = useColors();
  const [form, setForm] = useState<NewFolder>({ name: "", linked: false, account: { site: "x", account: "" } });
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [left, setLeft] = useState(0);
  const [progress, setProgress] = useState<AddProgress | null>(null);
  const [error, setError] = useState<{ text: string; field?: "account" } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const picking = useRef(false);
  const latest = useRef(session);
  latest.current = session;
  useEffect(
    () => () => {
      abort.current?.abort();
      onBusy(false);
    },
    [],
  );

  const check = checkNewFolder(form, files.length);
  const ready = folder === null ? check.ready : files.length > 0;
  const blocked = whyNotAdd(away, access, prefs.mayDo);
  const change = (next: Partial<NewFolder>) => {
    setError(null);
    setForm((current) => ({ ...current, ...next }));
  };

  async function choose() {
    if (picking.current) return;
    picking.current = true;
    setError(null);
    try {
      const picked = await pickMedia();
      if (!picked) return;
      const next = withPicked(files, picked);
      setFiles(next.files);
      setLeft(next.left);
    } catch {
      setError({ text: "Android couldn't open its file picker. Try again." });
    } finally {
      picking.current = false;
    }
  }

  async function save() {
    if (!ready || blocked || progress) return;
    const controller = (abort.current = new AbortController());
    setError(null);
    onBusy(true);
    setProgress({ done: 0, total: files.length, fraction: 0 });
    try {
      if (away) {
        const name = folder ?? form.name.trim();
        if (folder === null && listing?.accounts.some((account) => account.folder.toLowerCase() === name.toLowerCase())) {
          setError({ text: `There is a folder called ${name} already. Add your files to that one.` });
          return;
        }
        await asWork(
          () => "Copying files into grabberX",
          () => addLater(name, folder === null ? form : null, files, controller.signal, (done) => setProgress({ done, total: files.length, fraction: done / files.length })),
        );
        onClose();
        say(`${counted(files.length, "file")} ${files.length === 1 ? "waits" : "wait"} here for your PC and ${files.length === 1 ? "goes" : "go"} to ${name} when it's back.`);
        return;
      }
      const saved = await withPc(() => latest.current, controller.signal, setProgress, async (pc) =>
        folder === null ? saveNewFolder(pc, form, files) : { folder, ...(await saveInto(pc, folder, files)) },
      );
      if (saved.folder === null) {
        if (saved.error) setError({ text: saved.error, field: saved.field });
        // It says at once when the PC went away, or what this phone may do there changed.
        void changed();
        return;
      }
      await changed();
      onClose();
      say(saved.text, saved.danger);
      if (folder === null && !saved.danger) openScreen({ pathname: "/account/[name]", params: { name: saved.folder } });
    } catch (reason) {
      setError({ text: reason instanceof Error ? reason.message : "The files couldn't be added. Try again." });
    } finally {
      setProgress(null);
      onBusy(false);
    }
  }

  const title = folder === null ? "New folder" : `Add files to ${folder}`;
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const general = error && !error.field ? error.text : blocked;

  return (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[type.title, styles.title, { color: colors.ink }]}>
          {title}
        </Text>
        {progress ? null : <TextButton label="Cancel" onPress={onClose} />}
      </View>
      {progress ? (
        <>
          <ProgressRail label="Files copied" fraction={progress.fraction} />
          <Text accessibilityLiveRegion="polite" style={[type.small, styles.numbers, { color: colors.ink2 }]}>
            {copyingLine(progress)}
          </Text>
          <SecondaryButton label="Stop" onPress={() => abort.current?.abort()} />
        </>
      ) : (
        <>
          {folder === null ? (
            <Group>
              <FieldRow wide label="Folder name" value={form.name} error={check.name} onChange={(name) => change({ name })} />
              <SwitchRow
                label="Linked to an account"
                hint={form.linked ? "It is updated like any other account." : "Without one, this folder is never updated."}
                info="The first update reads the whole account, so a post you already have can be saved twice."
                value={form.linked}
                onChange={(linked) => change({ linked })}
              />
              {form.linked ? (
                <SelectRow
                  label="Site"
                  value={form.account.site}
                  options={SITES.map((site) => ({ value: site.id, label: site.label }))}
                  onChange={(site) => change({ account: { ...form.account, site } })}
                />
              ) : null}
              {form.linked ? (
                <FieldRow
                  wide
                  label={form.account.site === "url" ? "Page URL" : "Account"}
                  placeholder={form.account.site === "url" ? "Link" : "Username or link"}
                  keyboard={form.account.site === "url" ? "url" : undefined}
                  value={form.account.account}
                  error={check.account ?? (error?.field === "account" ? error.text : undefined)}
                  onChange={(raw) => change({ account: typedAccount(form.account.site, form.account.account, raw) })}
                />
              ) : null}
            </Group>
          ) : null}
          <Group
            title="Photos and videos"
            footer={
              left > 0
                ? `${formatCount(left)} ${left === 1 ? "file isn't a photo or video" : "files aren't photos or videos"} grabberX can show.`
                : away
                  ? "Your PC is away, so grabberX keeps a copy on this phone and sends it when it's back. Your originals stay where they are."
                  : "They are copied to your PC. Your originals stay where they are."
            }
          >
            <Row label={files.length === 0 ? "None chosen" : counted(files.length, "file")} hint={files.length === 0 ? null : formatBytes(bytes)}>
              {files.length > 0 ? (
                <TextButton
                  label="Clear"
                  onPress={() => {
                    setFiles([]);
                    setLeft(0);
                  }}
                />
              ) : null}
              <TextButton label={files.length === 0 ? "Choose" : "Add more"} accessibilityLabel="Choose photos and videos" onPress={() => void choose()} />
            </Row>
          </Group>
          {general ? (
            <Text accessibilityLiveRegion="polite" style={[type.small, { color: colors.danger }]}>
              {general}
            </Text>
          ) : null}
          <PrimaryButton label="Save" disabled={!ready || blocked !== null} onPress={() => void save()} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  titleRow: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
});
