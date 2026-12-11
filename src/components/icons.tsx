import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { strokeWidth?: number };

function createIcon(path: string) {
  return function Icon({ strokeWidth = 1.75, ...rest }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...rest}
      >
        <path d={path} />
      </svg>
    );
  };
}

export const CheckIcon = createIcon("M5 12.5l4.5 4.5L19 7.5");
export const CrossIcon = createIcon("M6 6l12 12M18 6L6 18");
export const ChevronIcon = createIcon("M9 6l6 6-6 6");
export const CopyIcon = createIcon("M9 9h10v10H9zM5 15V5h10");
export const FolderIcon = createIcon(
  "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
);
export const ClockIcon = createIcon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2");
export const AlertIcon = createIcon("M12 3l9.5 17h-19zM12 10v4M12 17.5v.5");
export const InfoIcon = createIcon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5");
export const StopIcon = createIcon("M7 7h10v10H7z");
export const PlayIcon = createIcon("M8 5.5v13l10-6.5z");
export const ExternalIcon = createIcon("M14 4h6v6M20 4l-9 9M18 14v5H5V6h5");
export const GearIcon = createIcon(
  "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
);
export const MoreIcon = createIcon("M5 12h.01M12 12h.01M19 12h.01");
export const DownloadIcon = createIcon("M12 4v11m0 0l-4-4m4 4l4-4M5 19h14");
export const SunIcon = createIcon(
  "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
);
export const MoonIcon = createIcon("M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z");
export const SelectIcon = createIcon("M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17l2 2 4-4");
export const OpenIcon = createIcon("M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5");
export const BackIcon = createIcon("M15 6l-6 6 6 6");
export const ForwardIcon = createIcon("M9 6l6 6-6 6");
export const ReloadIcon = createIcon("M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7");
export const OfflineIcon = createIcon("M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 8v8M8.5 12.5L12 16l3.5-3.5");
export const StarIcon = createIcon("M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8L12 16.9l-5.3 2.7 1-5.8L3.5 9.7l5.9-.9z");
export const StackIcon = createIcon("M9 9h11v11H9zM5 15H4V4h11v1");
export const GridIcon = createIcon("M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z");
export const SearchIcon = createIcon("M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20");
export const DownloadCircleIcon = createIcon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v8.5M8.5 12.5L12 16l3.5-3.5");
export const ArrowDownIcon = createIcon("M12 4v11M7 10.5l5 5 5-5M6 20h12");
export const PhotosIcon = createIcon("M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM6 3.5h12M4 17.5l4.5-4.5 4 3.5 3-2.5 4.5 4");
export const SlidersIcon = createIcon("M3 7h9M18 7h3M3 17h4M13 17h8M15 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM10 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z");
export const HeartIcon = createIcon("M12 20s-8-4.6-8-10.5A4.5 4.5 0 0 1 12 6.7a4.5 4.5 0 0 1 8 2.8C20 15.4 12 20 12 20z");
export const PauseIcon = createIcon("M8 5v14M16 5v14");
export const PencilIcon = createIcon("M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4");
export const ListIcon = createIcon("M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01");
export const UpDownIcon = createIcon("M8 9l4-4 4 4M8 15l4 4 4-4");
export const PhoneIcon = createIcon("M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 18h2");
export const CloudDownIcon = createIcon("M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 11a3.5 3.5 0 0 1-.5 7M12 11v9M9 17.5l3 3 3-3");
