import type { SiteId } from "@grabberx/shared/lib/spec";
import { LIBRARY_SORTS, LIST_SORTS } from "../core/library";
import { whyNotAdd } from "../core/own-files";
import { whyNotSet } from "../core/set-account";
import { counted } from "../core/look";
import { whyNot } from "../core/runs";
import { useOutbox } from "../state/outbox";
import { useQueue } from "../state/pc-queue";
import { keptAnswer } from "../state/kept-answers";
import { useLibrary } from "../state/library-context";
import { whyHere } from "../core/update-with";
import { useChange } from "../state/use-change";
import { useUpdatesHere } from "../state/use-updates-here";
import {
  AccountLinkIcon,
  AddFilesIcon,
  AllFilesIcon,
  BinIcon,
  ByNameIcon,
  BySizeIcon,
  CalendarIcon,
  CopiesIcon,
  EraseIcon,
  KeepIcon,
  NewFolderIcon,
  PauseBarsIcon,
  RecentIcon,
  ReloadIcon,
  RenameIcon,
  ResumeIcon,
  ViewedIcon,
} from "../ui/menu-icons";
import { SettingsIcon } from "../ui/icons";
import { SplitRow } from "./split-sheet";
import { openScreen } from "../ui/go";
import { afterClosing, Menu, PromptSheet, SheetHeading, SheetRow } from "../ui/overlays";

/** Keeping a whole account on this phone, in the album's menu and in the one its cover opens when held. */
export function KeepRows({ kept, empty, onKeep, onLetGo }: { kept: boolean; empty: boolean; onKeep: () => void; onLetGo: () => void }) {
  return (
    <>
      <SheetRow
        label={kept ? "Change kept quality…" : "Keep album on this phone…"}
        icon={KeepIcon}
        disabled={empty}
        onPress={onKeep}
      />
      {kept ? <SheetRow label="Stop keeping album" icon={EraseIcon} onPress={onLetGo} /> : null}
    </>
  );
}

/** Adding photos and videos of the phone's own to an account's folder on the PC. */
export function AddFilesRow({ busy, updating, onPress }: { busy: boolean; updating: boolean; onPress: () => void }) {
  const { access, prefs, problem } = useLibrary();
  const why = whyNotAdd(problem?.kind === "unreachable", access, prefs.mayDo) ?? (updating ? "It has to wait for the download in this folder." : null);
  return <SheetRow label="Add files…" icon={AddFilesIcon} disabled={busy || why !== null} hint={why} onPress={onPress} />;
}

/** Says which account an album's updates get. */
export function SetAccountRow({ busy, updating, onlyHere, onPress }: { busy: boolean; updating: boolean; onlyHere: boolean; onPress: () => void }) {
  const { access, prefs, problem } = useLibrary();
  const why = whyNotSet(problem?.kind === "unreachable", access, prefs.mayDo, onlyHere) ?? (updating ? "It has to wait for the download in this folder." : null);
  return <SheetRow label="Set account…" icon={AccountLinkIcon} disabled={busy || why !== null} hint={why} onPress={onPress} />;
}

/** What an album does less often; what is used often is on the album itself. */
export function AccountMenu({
  open,
  onClose,
  away,
  busy,
  paused,
  onlyHere,
  ownCopies,
  kept,
  empty,
  mixed,
  onKeep,
  onLetGo,
  onPause,
  onSplit,
  onRename,
  onDelete,
  onLimits,
  onSettings,
  onAddFiles,
  onSetAccount,
  updateBlocked,
  updating,
}: {
  open: boolean;
  onClose: () => void;
  away: boolean;
  busy: boolean;
  /** Null until the PC has said. */
  paused: boolean | null;
  /** Only this phone has its files, so deleting them needs no PC. */
  onlyHere: boolean;
  /** This phone has a copy of its own of every file, which can go while the PC is away. */
  ownCopies: boolean;
  /** This phone keeps the account. */
  kept: boolean;
  empty: boolean;
  /** The sites its files came from, when there is more than one. */
  mixed: readonly SiteId[] | undefined;
  onKeep: () => void;
  onLetGo: () => void;
  onSplit: () => void;
  onPause: (paused: boolean) => void;
  onRename: () => void;
  onDelete: () => void;
  /** Opens Update settings. */
  onLimits: () => void;
  /** Null where the toolbar has a button for Settings. */
  onSettings: (() => void) | null;
  onAddFiles: () => void;
  /** Null in Singles, which holds files of many. */
  onSetAccount: (() => void) | null;
  /** Why this phone can't update the account now, if it can't. */
  updateBlocked: string | null;
  /** The account is updating already. */
  updating: boolean;
}) {
  const choose = afterClosing(onClose);
  const { whyNotChange } = useChange();
  const noPause = whyNotChange("canChangeSettings");
  const noManage = whyNotChange("canManageFiles") ?? (away && onlyHere ? "Your PC doesn't have this folder yet." : null);
  const noDelete = onlyHere || (away && ownCopies) ? null : whyNotChange("canManageFiles");

  return (
    <Menu open={open} onClose={onClose}>
      <KeepRows kept={kept} empty={empty} onKeep={choose(onKeep)} onLetGo={choose(onLetGo)} />
      <SheetRow
        label="Update settings…"
        icon={CalendarIcon}
        disabled={busy || updating || updateBlocked !== null}
        hint={updateBlocked}
        onPress={choose(onLimits)}
      />
      <SheetRow
        label={paused ? "Resume automatic updates" : "Pause automatic updates"}
        icon={paused ? ResumeIcon : PauseBarsIcon}
        disabled={busy || paused === null || noPause !== null}
        hint={noPause}
        onPress={choose(() => onPause(!paused))}
      />
      <AddFilesRow busy={busy} updating={updating} onPress={choose(onAddFiles)} />
      <SplitRow sites={mixed} busy={busy || updating} onPress={choose(onSplit)} />
      <SheetRow
        label="Rename folder"
        icon={RenameIcon}
        disabled={busy || noManage !== null}
        hint={noManage}
        onPress={choose(onRename)}
      />
      {onSetAccount ? <SetAccountRow busy={busy} updating={updating} onlyHere={onlyHere} onPress={choose(onSetAccount)} /> : null}
      <SheetRow
        danger
        label="Delete folder"
        icon={BinIcon}
        disabled={busy || noDelete !== null}
        hint={noDelete}
        onPress={choose(onDelete)}
      />
      {onSettings ? <SheetRow label="Settings" icon={SettingsIcon} onPress={choose(onSettings)} /> : null}
    </Menu>
  );
}

/** Asks for an account folder's new name; `folder` is the one it has. */
export function RenameFolderSheet({ open, folder, onClose, onRename }: { open: boolean; folder: string; onClose: () => void; onRename: (to: string) => void }) {
  return (
    <PromptSheet
      open={open}
      onClose={onClose}
      title="Rename folder"
      label="Folder name on the PC"
      initial={folder}
      action="Rename"
      hint="Favorites and download history move with it."
      onSubmit={onRename}
    />
  );
}

export const LIBRARY_ICONS = { opened: RecentIcon, updated: ReloadIcon, viewed: ViewedIcon, name: ByNameIcon, size: BySizeIcon, files: AllFilesIcon };

export function LibraryMenu({
  open,
  onClose,
  busy,
  onUpdateAll,
  onNewFolder,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  onUpdateAll: () => void;
  onNewFolder: () => void;
}) {
  const { prefs, setSort, access, problem, listing } = useLibrary();
  const list = prefs.view === "list";
  // Covers don't order by file count.
  const sort = !list && prefs.sort === "files" ? "opened" : prefs.sort;
  const away = problem?.kind === "unreachable";
  const here = useUpdatesHere();
  const waiting = useQueue().length + useOutbox().length;
  const blocked = whyNot(away, access, "canDownload");
  const noFolder = whyNotAdd(away, access, prefs.mayDo);
  const choose = afterClosing(onClose);

  return (
    <Menu open={open} onClose={onClose}>
      <SheetHeading>Sort accounts</SheetHeading>
      {(list ? LIST_SORTS : LIBRARY_SORTS).map(({ value, label }) => (
        <SheetRow
          key={value}
          label={label}
          icon={LIBRARY_ICONS[value]}
          checked={sort === value}
          onPress={choose(() => setSort(value))}
        />
      ))}
      <SheetHeading>Library</SheetHeading>
      <SheetRow
        label="Update all"
        icon={ReloadIcon}
        disabled={busy || !listing?.accounts.length || (!here && blocked !== null)}
        hint={here ? whyHere(prefs.updateWith) : blocked}
        onPress={choose(onUpdateAll)}
      />
      <SheetRow label="New folder…" icon={NewFolderIcon} disabled={busy || noFolder !== null} hint={noFolder} onPress={choose(onNewFolder)} />
      <SheetRow
        label="Duplicates"
        icon={CopiesIcon}
        disabled={away && !keptAnswer("duplicates")}
        hint={!away ? null : keptAnswer("duplicates") ? "As your PC found them last." : "Look for them once while your PC can be reached."}
        onPress={choose(() => openScreen("/duplicates"))}
      />
      {waiting > 0 ? <SheetRow label="Waiting changes…" icon={RecentIcon} hint={`${counted(waiting, "change")} for your PC.`} onPress={choose(() => openScreen("/waiting"))} /> : null}
    </Menu>
  );
}
