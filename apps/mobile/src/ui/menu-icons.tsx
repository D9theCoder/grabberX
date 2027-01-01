/** The icons of menu rows, drawn from Lucide's paths (lucide.dev, ISC licence). */
import { ICON_PATHS } from "@grabberx/shared/lib/icon-paths";
import { createIcon } from "./icons";

const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

const box = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;

const icon = (...paths: string[]) => createIcon(paths.join(""), 1.9);

export const FilterIcon = icon(
  "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z",
);
export const GlobeIcon = icon(circle(12, 12, 10), "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20");
export const AllFilesIcon = icon(box(3, 3, 7, 7, 1), box(14, 3, 7, 7, 1), box(14, 14, 7, 7, 1), box(3, 14, 7, 7, 1));
export const PhotoIcon = icon(box(3, 3, 18, 18, 2), circle(9, 9, 2), "M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21");
export const FilmIcon = icon("M16 13l5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5", box(2, 6, 14, 12, 2));
export const FavoriteIcon = icon(
  "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.12 2.12 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.12 2.12 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.12 2.12 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.12 2.12 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.12 2.12 0 0 0 1.597-1.16z",
);
/** Lucide's calendar-arrow-down and calendar-arrow-up: the albums are arranged by month, so the dates run down or up. */
const calendar = "M8 2v3M16 2v3M3 9h18";
export const NewestIcon = icon(calendar, "M21 12.343V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7.37", "M15 18l3 3v-6M18 21l3-3");
export const OldestIcon = icon(calendar, "M21 12.343V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7", "M15 18l3-3 3 3M18 21v-6");
/** Lucide's folder-plus and image-plus, for New folder and Add files. */
export const NewFolderIcon = icon("M12 10v6M9 13h6", "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z");
export const AddFilesIcon = icon("M16 5h6M19 2v6", "M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5", "M21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21", circle(9, 9, 2));
/** Lucide's circle-check, for Select. */
export const SelectIcon = icon(circle(12, 12, 10), "M9 12l2 2 4-4");
/** Lucide's copy, for Duplicates. */
export const CopiesIcon = icon(box(8, 8, 14, 14, 2), "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2");
export const RecentIcon = icon("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2");
/** Lucide's eye, for "Most viewed". */
export const ViewedIcon = icon("M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0", circle(12, 12, 3));
export const ByNameIcon = icon("M3 16l4 4 4-4M7 20V4M20 8h-5M15 10V6.5a2.5 2.5 0 0 1 5 0V10M15 14h5l-5 6h5");
export const BySizeIcon = icon(
  "M10 16h.01M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11zM21.946 12.013H2.054M6 16h.01",
);
export const ReloadIcon = icon("M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5");
export const PauseBarsIcon = icon(box(14, 3, 5, 18, 1), box(5, 3, 5, 18, 1));
export const ResumeIcon = icon("M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z");
export const AccountLinkIcon = icon("M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71");
export const RenameIcon = icon(
  "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4",
);
export const SendIcon = icon(circle(18, 5, 3), circle(6, 12, 3), circle(18, 19, 3), "M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98");
export const LoopIcon = icon("M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3");
export const AutoplayIcon = icon("M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z", circle(12, 12, 10));
export const EraseIcon = icon(
  "M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21M5.082 11.09l8.828 8.828",
);
export const AllRunsIcon = icon("M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13");
export const FailedIcon = icon(circle(12, 12, 10), "M15 9l-6 6M9 9l6 6");
/** Lucide's tick, for the chosen posts, and its two ticks, for a whole list at once. */
export const SeenIcon = icon("M20 6L9 17l-5-5");
export const AllSeenIcon = icon("M18 6L7 17l-5-5", "M22 10l-7.5 7.5L13 16");
export const FinishedIcon = icon(circle(12, 12, 10), "M9 12l2 2 4-4");
export const RunningIcon = icon(circle(12, 12, 10), "M12 6v6l4 2");
export const HaltIcon = icon(box(3, 3, 18, 18, 2));
export const DequeueIcon = icon("M16 5H3M11 12H3M16 19H3M15.5 9.5l5 5M20.5 9.5l-5 5");
export const BinIcon = icon("M10 11v6M14 11v6M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2");
export const AlbumIcon = icon(
  "M6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
);
export const CalendarIcon = icon(box(3, 3, 18, 18, 2), calendar);
export const KeepIcon = icon(
  "M12 17v5",
  "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
);
/** Lucide's split, for a folder that becomes one per site. */
export const SplitIcon = icon("M16 3h5v5M8 3H3v5M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3M15 9l6-6");
/** Lucide's monitor, for "Your PC" in smooth motion menus. */
export const MonitorIcon = icon(box(2, 3, 20, 14, 2), "M8 21h8M12 17v4");
/** Lucide's gauge, for the frame rate. */
export const RateIcon = icon(ICON_PATHS.rate);
/** Lucide's sliders-horizontal, for smooth motion algorithm/method selection. */
export const TuneIcon = icon(ICON_PATHS.tune);
