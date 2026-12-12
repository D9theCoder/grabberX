import type { GalleryFilter, GallerySort } from "@/lib/gallery";
import type { PhoneAccess } from "@/lib/mobile-actions";
import { COLUMN_CHOICES, FILTERS, SORTS, LIBRARY_SORTS } from "../core/library";
import type { Columns } from "../core/library";
import { needs } from "../core/runs";
import { useLibrary } from "../state/library-context";
import {
  AllFilesIcon,
  ByNameIcon,
  BySizeIcon,
  ColumnsIcon,
  FavoriteIcon,
  FilmIcon,
  GearIcon,
  NewestIcon,
  OldestIcon,
  PauseBarsIcon,
  PhotoIcon,
  RecentIcon,
  ReloadIcon,
  RenameIcon,
  ResumeIcon,
} from "../ui/menu-icons";
import { Menu, SheetHeading, SheetRow } from "../ui/overlays";

const FILTER_ICONS = { all: AllFilesIcon, photos: PhotoIcon, videos: FilmIcon, favorites: FavoriteIcon };
const SORT_ICONS = { newest: NewestIcon, oldest: OldestIcon };

export function AccountMenu({
  open,
  onClose,
  filter,
  sort,
  columns,
  onFilter,
  onSort,
  onColumns,
  access,
  away,
  busy,
  paused,
  onCheck,
  onPause,
  onRename,
}: {
  open: boolean;
  onClose: () => void;
  filter: GalleryFilter;
  sort: GallerySort;
  columns: Columns;
  onFilter: (filter: GalleryFilter) => void;
  onSort: (sort: GallerySort) => void;
  onColumns: (columns: Columns) => void;
  access: PhoneAccess;
  away: boolean;
  busy: boolean;
  /** Null until the PC has said. */
  paused: boolean | null;
  onCheck: () => void;
  onPause: (paused: boolean) => void;
  onRename: () => void;
}) {
  const choose = (run: () => void) => () => {
    onClose();
    run();
  };
  const why = (allowed: boolean, hint: string) => (away ? "Can't reach your PC." : allowed ? null : hint);

  return (
    <Menu open={open} onClose={onClose}>
      <SheetHeading>Show</SheetHeading>
      {FILTERS.map(({ value, label }) => (
        <SheetRow
          key={value}
          label={label}
          icon={FILTER_ICONS[value]}
          checked={filter === value}
          onPress={choose(() => onFilter(value))}
        />
      ))}
      <SheetHeading>Sort by</SheetHeading>
      {SORTS.map(({ value, label }) => (
        <SheetRow
          key={value}
          label={label}
          icon={SORT_ICONS[value]}
          checked={sort === value}
          onPress={choose(() => onSort(value))}
        />
      ))}
      <SheetHeading>Across the screen</SheetHeading>
      {COLUMN_CHOICES.map((value) => (
        <SheetRow
          key={value}
          label={`${value} across`}
          icon={ColumnsIcon}
          checked={columns === value}
          onPress={choose(() => onColumns(value))}
        />
      ))}
      <SheetHeading>Account</SheetHeading>
      <SheetRow
        label="Check for new files"
        icon={ReloadIcon}
        disabled={busy || away || !access.canDownload}
        hint={why(access.canDownload, needs("canDownload"))}
        onPress={choose(onCheck)}
      />
      <SheetRow
        label={paused ? "Resume automatic updates" : "Pause automatic updates"}
        icon={paused ? ResumeIcon : PauseBarsIcon}
        disabled={busy || away || paused === null || !access.canChangeSettings}
        hint={why(access.canChangeSettings, needs("canChangeSettings"))}
        onPress={choose(() => onPause(!paused))}
      />
      <SheetRow
        label="Rename folder"
        icon={RenameIcon}
        disabled={busy || away || !access.canManageFiles}
        hint={why(access.canManageFiles, needs("canManageFiles"))}
        onPress={choose(onRename)}
      />
    </Menu>
  );
}

const LIBRARY_ICONS = { opened: RecentIcon, name: ByNameIcon, size: BySizeIcon };

export function LibraryMenu({
  open,
  onClose,
  busy,
  onCheckAll,
  onSettings,
}: {
  open: boolean;
  onClose: () => void;
  busy: boolean;
  onCheckAll: () => void;
  onSettings: () => void;
}) {
  const { prefs, setSort, access, problem, listing } = useLibrary();
  const away = problem?.kind === "unreachable";
  const choose = (run: () => void) => () => {
    onClose();
    run();
  };

  return (
    <Menu open={open} onClose={onClose}>
      <SheetHeading>Sort accounts</SheetHeading>
      {LIBRARY_SORTS.map(({ value, label }) => (
        <SheetRow
          key={value}
          label={label}
          icon={LIBRARY_ICONS[value]}
          checked={prefs.sort === value}
          onPress={choose(() => setSort(value))}
        />
      ))}
      <SheetHeading>Library</SheetHeading>
      <SheetRow
        label="Check all accounts for new files"
        icon={ReloadIcon}
        disabled={busy || away || !listing?.accounts.length || !access.canDownload}
        hint={away ? "Can't reach your PC." : access.canDownload ? null : needs("canDownload")}
        onPress={choose(onCheckAll)}
      />
      <SheetRow label="Settings" icon={GearIcon} onPress={choose(onSettings)} />
    </Menu>
  );
}
