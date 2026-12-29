import type { PhoneAccess } from "@grabberx/shared/lib/mobile-actions";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { LIBRARY_SORTS, LIST_SORTS } from "../core/library";
import { whyNotAdd } from "../core/own-files";
import { whyNotSet } from "../core/set-account";
import { whyNot } from "../core/runs";
import { useLibrary } from "../state/library-context";
import { whyHere } from "../core/update-with";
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
  QuickSortIcon,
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
  const { access, problem } = useLibrary();
  const why = whyNotAdd(problem?.kind === "unreachable", access) ?? (updating ? "It has to wait for the download in this folder." : null);
  return <SheetRow label="Add files…" icon={AddFilesIcon} disabled={busy || why !== null} hint={why} onPress={onPress} />;
}

/** Says which account an album's updates get. */
export function SetAccountRow({ busy, updating, onlyHere, onPress }: { busy: boolean; updating: boolean; onlyHere: boolean; onPress: () => void }) {
  const { access, problem } = useLibrary();
  const why = whyNotSet(problem?.kind === "unreachable", access, onlyHere) ?? (updating ? "It has to wait for the download in this folder." : null);
  return <SheetRow label="Set account…" icon={AccountLinkIcon} disabled={busy || why !== null} hint={why} onPress={onPress} />;
}

/** What an album does less often; what is used often is on the album itself. */
export function AccountMenu({
  open,
  onClose,
  access,
  away,
  busy,
  paused,
  onlyHere,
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
  onQuickSort,
  updateBlocked,
  updating,
}: {
  open: boolean;
  onClose: () => void;
  access: PhoneAccess;
  away: boolean;
  busy: boolean;
  /** Null until the PC has said. */
  paused: boolean | null;
  /** Only this phone has its files, so deleting them needs no PC. */
  onlyHere: boolean;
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
  /** Null in a tab that has no quick sort of its own. */
  onQuickSort: (() => void) | null;
  /** Why this phone can't update the account now, if it can't. */
  updateBlocked: string | null;
  /** The account is updating already. */
  updating: boolean;
}) {
  const choose = afterClosing(onClose);
  const noDelete = onlyHere ? null : whyNot(away, access, "canManageFiles");

  return (
    <Menu open={open} onClose={onClose}>
      {onQuickSort ? <SheetRow label="Quick sort" icon={QuickSortIcon} disabled={empty} onPress={choose(onQuickSort)} /> : null}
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
        disabled={busy || away || paused === null || !access.canChangeSettings}
        hint={whyNot(away, access, "canChangeSettings")}
        onPress={choose(() => onPause(!paused))}
      />
      <AddFilesRow busy={busy} updating={updating} onPress={choose(onAddFiles)} />
      <SplitRow sites={mixed} busy={busy || updating} onPress={choose(onSplit)} />
      <SheetRow
        label="Rename folder"
        icon={RenameIcon}
        disabled={busy || away || !access.canManageFiles}
        hint={whyNot(away, access, "canManageFiles")}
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
  const blocked = whyNot(away, access, "canDownload");
  const noFolder = whyNotAdd(away, access);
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
        disabled={away}
        hint={away ? "Needs your PC, and it can't be reached right now." : null}
        onPress={choose(() => openScreen("/duplicates"))}
      />
    </Menu>
  );
}
