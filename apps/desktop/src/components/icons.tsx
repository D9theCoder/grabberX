import type { SVGProps } from "react";
import { ICON_PATHS } from "@grabberx/shared/lib/icon-paths";
import type { IconName } from "@grabberx/shared/lib/icon-paths";

type IconProps = SVGProps<SVGSVGElement> & { strokeWidth?: number };

function createIcon(name: IconName) {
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
        <path d={ICON_PATHS[name]} />
      </svg>
    );
  };
}
export const CheckIcon = createIcon("check");
export const CrossIcon = createIcon("cross");
export const ChevronIcon = createIcon("chevron");
export const CopyIcon = createIcon("copy");
export const FolderIcon = createIcon("folder");
export const ClockIcon = createIcon("clock");
export const AlertIcon = createIcon("alert");
export const InfoIcon = createIcon("info");
export const StopIcon = createIcon("stop");
export const PlayIcon = createIcon("play");
export const SmoothIcon = createIcon("smooth");
export const TuneIcon = createIcon("tune");
export const RateIcon = createIcon("rate");
export const ExternalIcon = createIcon("external");
export const MoreIcon = createIcon("more");
export const DownloadIcon = createIcon("download");
export const SunIcon = createIcon("sun");
export const MoonIcon = createIcon("moon");
export const SelectIcon = createIcon("select");
export const OpenIcon = createIcon("open");
export const BackIcon = createIcon("back");
export const ForwardIcon = createIcon("forward");
export const ReloadIcon = createIcon("reload");
export const FilmIcon = createIcon("film");
export const PictureIcon = createIcon("picture");
export const StarIcon = createIcon("star");
export const SparkleIcon = createIcon("sparkle");
export const StackIcon = createIcon("stack");
export const PlusIcon = createIcon("plus");
export const MinusIcon = createIcon("minus");
export const GridIcon = createIcon("grid");
export const SearchIcon = createIcon("search");
export const DownloadCircleIcon = createIcon("downloadCircle");
export const ArrowDownIcon = createIcon("arrowDown");
export const PhotosIcon = createIcon("photos");
export const SlidersIcon = createIcon("sliders");
export const PauseIcon = createIcon("pause");
export const LinkIcon = createIcon("link");
export const PencilIcon = createIcon("pencil");
export const ListIcon = createIcon("list");
export const UpDownIcon = createIcon("upDown");
export const PhoneIcon = createIcon("phone");
export const DiskIcon = createIcon("disk");
export const CloudIcon = createIcon("cloud");
