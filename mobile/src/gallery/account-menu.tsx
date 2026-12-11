import type { GalleryFilter, GallerySort } from "@/lib/gallery";
import type { PhoneAccess } from "@/lib/mobile-actions";
import { COLUMN_CHOICES, FILTERS, SORTS } from "../core/library";
import type { Columns } from "../core/library";
import { needs } from "../core/runs";
import { ArrowDownIcon, ArrowUpIcon, GridIcon, PauseIcon, PencilIcon, PhotosIcon, PlayIcon, RefreshIcon, StarIcon, VideoIcon } from "../ui/icons";
import { Menu } from "../ui/menu";
import { SheetHeading, SheetRow } from "../ui/sheet";

const FILTER_ICONS = { all: GridIcon, photos: PhotosIcon, videos: VideoIcon, favorites: StarIcon };
const SORT_ICONS = { newest: ArrowDownIcon, oldest: ArrowUpIcon };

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
          icon={(color) => {
            const Icon = FILTER_ICONS[value];
            return <Icon color={color} size={20} />;
          }}
          checked={filter === value}
          onPress={choose(() => onFilter(value))}
        />
      ))}
      <SheetHeading>Sort by</SheetHeading>
      {SORTS.map(({ value, label }) => (
        <SheetRow
          key={value}
          label={label}
          icon={(color) => {
            const Icon = SORT_ICONS[value];
            return <Icon color={color} size={20} />;
          }}
          checked={sort === value}
          onPress={choose(() => onSort(value))}
        />
      ))}
      <SheetHeading>Across the screen</SheetHeading>
      {COLUMN_CHOICES.map((value) => (
        <SheetRow
          key={value}
          label={`${value} across`}
          icon={(color) => <GridIcon color={color} size={20} />}
          checked={columns === value}
          onPress={choose(() => onColumns(value))}
        />
      ))}
      <SheetHeading>Account</SheetHeading>
      <SheetRow
        label="Check for new files"
        icon={(color) => <RefreshIcon color={color} size={20} />}
        disabled={busy || away || !access.canDownload}
        hint={why(access.canDownload, needs("canDownload"))}
        onPress={choose(onCheck)}
      />
      <SheetRow
        label={paused ? "Resume automatic updates" : "Pause automatic updates"}
        icon={(color) => (paused ? <PlayIcon color={color} size={20} /> : <PauseIcon color={color} size={20} />)}
        disabled={busy || away || paused === null || !access.canChangeSettings}
        hint={why(access.canChangeSettings, needs("canChangeSettings"))}
        onPress={choose(() => onPause(!paused))}
      />
      <SheetRow
        label="Rename folder"
        icon={(color) => <PencilIcon color={color} size={20} />}
        disabled={busy || away || !access.canManageFiles}
        hint={why(access.canManageFiles, needs("canManageFiles"))}
        onPress={choose(onRename)}
        last
      />
    </Menu>
  );
}
