import { Paths } from "expo-file-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { formatBytes } from "@grabberx/shared/lib/format";
import type { MediaKind } from "@grabberx/shared/lib/media-types";
import { estimateOfflineBytes, OFFLINE_QUALITIES, OFFLINE_QUALITY_SPECS } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile, OfflineQuality } from "@grabberx/shared/lib/offline";
import { keepChoice, keptAccountOf } from "../core/keep";
import type { KeptBy } from "../core/keep";
import { counted } from "../core/look";
import { phoneCopyOf } from "../core/phone-files";
import { useLibrary } from "../state/library-context";
import type { Action } from "../ui/bars";
import { PrimaryButton, TextButton } from "../ui/controls";
import { Group, Segmented, StackedRow } from "../ui/group";
import { EraseIcon, KeepIcon } from "../ui/menu-icons";
import { Sheet } from "../ui/overlays";
import { Text } from "../ui/text";
import { space, type, useColors } from "../ui/theme";

interface KeepRequest {
  files: readonly OfflineIndexFile[];
  /** The whole account of this name is kept, not only the files it has now. */
  album?: string;
  say: (text: string) => void;
}

let ask: ((request: KeepRequest) => void) | null = null;

/** Asks in which quality to keep these files on this phone, and keeps them. */
export function askKeep(request: KeepRequest) {
  // What this phone downloaded itself is here already.
  const files = request.files.filter((file) => !phoneCopyOf(file.id));
  if (files.length === 0) sayHere(request);
  else ask?.({ ...request, files });
}

const sayHere = ({ files, say }: KeepRequest) => say(files.length === 1 ? "This file is kept on this phone already." : "These files are kept on this phone already.");

/** Why a file can't be kept by hand as well. */
export const KEPT_BY: Record<KeptBy, string> = {
  favorite: "Kept here already, as a favorite. Take the star off to let it go.",
  account: "Kept here already, with its whole album.",
};

/**
 * The selection bar's button. It keeps what is chosen and isn't kept yet; with nothing left to keep, it lets go of what is
 * kept by hand.
 */
export function keepAction({
  chosen,
  pinned,
  keptBy,
  pinFiles,
  say,
  done,
}: {
  chosen: readonly OfflineIndexFile[];
  pinned: Readonly<Record<string, number>>;
  keptBy: (file: OfflineIndexFile) => KeptBy | null;
  pinFiles: (files: readonly OfflineIndexFile[], on: boolean) => void;
  say: (text: string) => void;
  done: () => void;
}): Action {
  const { toKeep, byHand } = keepChoice(chosen, pinned, (file) => keptBy(file) !== null);
  if (toKeep.length === 0 && byHand.length > 0) {
    return {
      label: "Let go",
      icon: (color) => <EraseIcon color={color} {...BAR_ICON} />,
      onPress: () => {
        pinFiles(byHand, false);
        const gone = byHand.filter((file) => !keptBy(file)).length;
        say(gone > 0 ? `${counted(gone, "file")} no longer kept on this phone.` : "No longer kept by hand. Favorites and whole albums stay on this phone.");
        done();
      },
    };
  }
  return {
    label: "Keep here",
    icon: (color) => <KeepIcon color={color} {...BAR_ICON} />,
    disabled: chosen.length === 0,
    blocked: chosen.length > 0 && toKeep.length === 0 ? (chosen.length === 1 ? KEPT_BY[keptBy(chosen[0]!)!] : "These are kept here already, as favorites or with their whole album.") : null,
    onPress: () => {
      askKeep({ files: chosen, say });
      done();
    },
  };
}

/** These two fill their whole 24 px box and the bar's other icons about 16 px of it, so they are drawn smaller to match. */
const BAR_ICON = { size: 20, strokeWidth: 2.2 };

const CHOICES = OFFLINE_QUALITIES.map((value) => ({ value, label: OFFLINE_QUALITY_SPECS[value].label }));
const CHARACTER: Record<OfflineQuality, string> = { original: "", high: "looks the same", balanced: "smaller files", compact: "smallest files" };

function limitOf(kind: MediaKind, quality: OfflineQuality): string {
  const spec = OFFLINE_QUALITY_SPECS[quality];
  if (spec.keep) return "Full quality";
  return `${kind === "image" ? `Up to ${spec.imageMaxEdge} px` : `Up to ${spec.videoShortEdge}p`}, ${CHARACTER[quality]}`;
}

/** Holds the one sheet, as `ConfirmHost` holds the one question. */
export function KeepHost() {
  const [request, setRequest] = useState<KeepRequest | null>(null);
  const [open, setOpen] = useState(false);
  const { keptBy } = useLibrary();
  const latest = useRef(keptBy);
  latest.current = keptBy;
  useEffect(() => {
    ask = (next) => {
      // A favorite is here as it is, so it isn't kept a second time beside the others chosen with it.
      const files = next.album ? next.files : next.files.filter((file) => latest.current(file) === null);
      if (files.length === 0) return sayHere(next);
      setRequest({ ...next, files });
      setOpen(true);
    };
    return () => {
      ask = null;
    };
  }, []);
  return (
    <Sheet solid open={open} onClose={() => setOpen(false)}>
      {open && request ? <Contents request={request} onClose={() => setOpen(false)} /> : null}
    </Sheet>
  );
}

function Contents({ request: { files, album, say }, onClose }: { request: KeepRequest; onClose: () => void }) {
  const { prefs, pinFiles, keepAccount, setKeep, problem } = useLibrary();
  const colors = useColors();
  const [quality, setQuality] = useState(() => (album && keptAccountOf(prefs.keep, album)?.quality) || prefs.keep.lastQuality);
  const [free] = useState(() => Paths.availableDiskSpace);
  const away = problem?.kind === "unreachable";

  const kinds = useMemo(
    () =>
      (["image", "video"] as const).flatMap((kind) => {
        const own = files.filter((file) => file.kind === kind);
        if (own.length === 0) return [];
        const sizes = Object.fromEntries(OFFLINE_QUALITIES.map((value) => [value, own.reduce((sum, file) => sum + estimateOfflineBytes(file, value), 0)]));
        return [{ kind, count: own.length, sizes: sizes as Record<OfflineQuality, number> }];
      }),
    [files],
  );
  const chosen = kinds.map(({ kind, sizes }) => ({ quality: quality[kind], bytes: sizes[quality[kind]] }));
  const total = chosen.reduce((sum, { bytes }) => sum + bytes, 0);
  const smaller = chosen.some((choice) => choice.quality !== "original");
  const full = total > free;
  const what = kinds.map(({ kind, count }) => counted(count, kind === "image" ? "photo" : "video")).join(" and ");

  function keep() {
    if (album) keepAccount(album, { media: "both", newest: null, quality });
    else pinFiles(files, true, quality);
    // Only what was asked for: a choice for photos says nothing about videos.
    setKeep((current) => ({ ...current, lastQuality: { ...current.lastQuality, ...Object.fromEntries(kinds.map(({ kind }) => [kind, quality[kind]])) } }));
    say(smaller && away ? "Smaller files are saved once your PC can be reached." : `Saving ${what} on this phone.`);
    onClose();
  }

  return (
    <View style={styles.body}>
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[type.title, styles.title, { color: colors.ink }]}>
          Keep on this phone
        </Text>
        <TextButton label="Cancel" onPress={onClose} />
      </View>
      <Text style={[type.body, { color: colors.ink2 }]}>{album ? `${album}: ${what}, and new ones as they are downloaded.` : what}</Text>

      <Group>
        {kinds.map(({ kind, sizes }) => (
          <StackedRow
            key={kind}
            label={kind === "image" ? "Photo quality" : "Video quality"}
            hint={`${limitOf(kind, quality[kind])}. ${quality[kind] === "original" ? "" : "About "}${formatBytes(sizes[quality[kind]])}.`}
          >
            <Segmented
              label={kind === "image" ? "Photo quality" : "Video quality"}
              value={quality[kind]}
              options={CHOICES}
              onChange={(value) => setQuality((current) => ({ ...current, [kind]: value }))}
              stretch
            />
          </StackedRow>
        ))}
      </Group>

      <Text style={[type.small, styles.numbers, { color: full ? colors.danger : colors.ink2 }]}>
        {full ? "Not everything fits. " : ""}
        Takes {smaller ? "about " : ""}{formatBytes(total)}. {formatBytes(free)} free on this phone.
        {away && smaller ? " Your PC makes the smaller sizes, so they wait until it can be reached." : ""}
      </Text>
      <PrimaryButton label="Keep" onPress={keep} />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: space.screen, paddingTop: space.small, gap: space.medium },
  titleRow: { flexDirection: "row", alignItems: "center" },
  title: { flex: 1 },
  numbers: { fontVariant: ["tabular-nums"] },
});
