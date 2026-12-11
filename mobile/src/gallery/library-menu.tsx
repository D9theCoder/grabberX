import { LIBRARY_SORTS } from "../core/library";
import { needs } from "../core/runs";
import { useLibrary } from "../state/library-context";
import { ClockIcon, NameIcon, RefreshIcon, SettingsIcon, SizeIcon } from "../ui/icons";
import { Menu } from "../ui/menu";
import { SheetHeading, SheetRow } from "../ui/sheet";

const SORT_ICONS = { opened: ClockIcon, name: NameIcon, size: SizeIcon };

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
          icon={(color) => {
            const Icon = SORT_ICONS[value];
            return <Icon color={color} size={20} />;
          }}
          checked={prefs.sort === value}
          onPress={choose(() => setSort(value))}
        />
      ))}
      <SheetHeading>Library</SheetHeading>
      <SheetRow
        label="Check all accounts for new files"
        icon={(color) => <RefreshIcon color={color} size={20} />}
        disabled={busy || away || !listing?.accounts.length || !access.canDownload}
        hint={away ? "Can't reach your PC." : access.canDownload ? null : needs("canDownload")}
        onPress={choose(onCheckAll)}
      />
      <SheetRow label="Settings" icon={(color) => <SettingsIcon color={color} size={20} />} onPress={choose(onSettings)} last />
    </Menu>
  );
}
