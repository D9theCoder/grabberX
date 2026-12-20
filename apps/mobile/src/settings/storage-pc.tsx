import { useEffect, useState } from "react";
import { formatBytes } from "@grabberx/shared/lib/format";
import { isPcClearable, isPcLimited, PC_LIMITS, PC_STORAGE_IDS, PC_STORAGE_TEXT, sizeLabel, THUMBS_TRIM_TO } from "@grabberx/shared/lib/storage";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import { act, fetchSmoothLibrary, fetchStorage } from "../core/api";
import { clearPcAction, limitPcAction, pcStorageRows } from "../core/storage";
import type { PcStorageRow } from "../core/storage";
import { useLibrary } from "../state/library-context";
import { usePc } from "../state/use-pc";
import { Notice, TextButton } from "../ui/controls";
import { Group, Row } from "../ui/group";
import { confirm } from "../ui/overlays";
import { SizeSheet } from "../ui/size-limit";
import type { SizeLimit } from "../ui/size-limit";
import type { StorageProps } from "./storage";
import { StorageOverview } from "./storage-overview";

const once = () => null;
const quoted = (label: string) => `${label.charAt(0).toLowerCase()}${label.slice(1)}`;

/** The PC's side of Storage, as its own Settings has it. A PC from before it shows what it can. */
export function PcStorageSettings({ form, shown, say }: StorageProps) {
  const { session } = useLibrary();
  const pc = usePc("storage", fetchStorage, once);
  const older = pc.data === null;
  const smooth = usePc(older ? "smooth" : "none", async (session) => (older ? fetchSmoothLibrary(session) : null), once);
  const [limit, setLimit] = useState<SizeLimit | null>(null);
  const [busy, setBusy] = useState(false);
  const { reload } = pc;
  useEffect(() => {
    if (shown) void reload();
  }, [shown, reload]);

  async function change(action: PhoneAction, done: string) {
    if (!session || busy) return;
    setBusy(true);
    try {
      await act(session, action);
      say(done);
    } catch (error) {
      say(error instanceof Error ? error.message : "That didn't work on the PC. Try again.", true);
    }
    await Promise.all([pc.reload(), smooth.reload(), form.reload()]);
    setBusy(false);
  }

  if (pc.data === undefined && pc.error) return <Notice text={pc.error} action="Try again" onAction={() => void pc.reload()} />;

  // Every row has its place before the sizes are there.
  const waiting: PcStorageRow[] = PC_STORAGE_IDS.map((id) => ({ id, bytes: null, freeBytes: null, clearable: isPcClearable(id) }));
  const rows = pc.data === undefined ? waiting : pcStorageRows(pc.data, form.shown ?? null, smooth.data ?? null);
  const locked = form.locked || busy;

  return (
    <>
      {older ? null : (
        <StorageOverview
          items={rows.map(({ id, bytes }) => ({ label: PC_STORAGE_TEXT[id].label, bytes: bytes ?? 0 }))}
          read={pc.data !== undefined}
          where="the PC"
          free={pc.data?.freeBytes ?? null}
          footer="Your library isn't counted here, and nothing here deletes it."
        />
      )}
      {form.viewOnly}
      <Group title="On the PC" footer={older ? "Update grabberX on the PC to see and clear everything it stores from here." : undefined}>
        {rows.map(({ id, bytes, limitMB, freeBytes, clearable }) => {
          const text = PC_STORAGE_TEXT[id];
          const size = bytes === null ? null : formatBytes(bytes);
          const figures = limitMB ? (size ? `${size} of ${sizeLabel(limitMB)}` : `Up to ${sizeLabel(limitMB)}`) : (size ?? "Reading…");
          // On two lines from the start, so a size that arrives moves nothing.
          return (
            <Row
              key={id}
              label={text.label}
              hint={`${figures}\n${text.hint}`}
              onPress={
                isPcLimited(id) && limitMB && !locked
                  ? () =>
                      setLimit({
                        title: `Limit for ${quoted(text.label)}`,
                        value: limitMB,
                        range: PC_LIMITS[id],
                        usedBytes: bytes,
                        freeBytes,
                        room: id === "thumbs" ? { trimTo: THUMBS_TRIM_TO } : undefined,
                        first: text.first,
                        onSave: (mb) => void change(limitPcAction(id, mb!, older), "Limit saved on the PC"),
                      })
                  : undefined
              }
            >
              {clearable && isPcClearable(id) ? (
                <TextButton
                  label="Clear"
                  accessibilityLabel={`Clear ${text.label} on the PC`}
                  disabled={locked || !bytes}
                  onPress={() =>
                    confirm({
                      title: `Clear ${text.label}?`,
                      body: `This frees ${size} on the PC. ${text.ask}`,
                      action: "Clear",
                      onConfirm: () => void change(clearPcAction(id, older), `${text.label} cleared on the PC`),
                    })
                  }
                />
              ) : null}
            </Row>
          );
        })}
      </Group>
      <SizeSheet limit={limit} onClose={() => setLimit(null)} />
    </>
  );
}
