import Svg, { Circle, Path } from "react-native-svg";

interface IconProps {
  color: string;
  size?: number;
}

function Stroke({ d, color, size = 24, width = 2 }: IconProps & { d: string; width?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d={d} stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export const BackIcon = (props: IconProps) => <Stroke {...props} d="M15 5l-7 7 7 7" width={2.4} />;
export const CloseIcon = (props: IconProps) => <Stroke {...props} d="M6 6l12 12M18 6L6 18" />;
export const CheckIcon = (props: IconProps) => <Stroke {...props} d="M5 12.5l4.5 4.5L19 7.5" width={2.4} />;
export const StackIcon = (props: IconProps) => <Stroke {...props} d="M8 8h11v11H8zM5 16V5h11" />;

export function MoreIcon({ color, size = 24 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      {[5, 12, 19].map((x) => (
        <Circle key={x} cx={x} cy={12} r={2} fill={color} />
      ))}
    </Svg>
  );
}

export function PlayIcon({ color, size = 24 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M8 5.5v13l11-6.5z" fill={color} />
    </Svg>
  );
}

export function PauseIcon({ color, size = 24 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill={color} />
    </Svg>
  );
}

export const SaveIcon = (props: IconProps) => <Stroke {...props} d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14" />;
export const ShareIcon = (props: IconProps) => <Stroke {...props} d="M12 15V4M7.5 8.5L12 4l4.5 4.5M6 12H5v8h14v-8h-1" />;
export const TrashIcon = (props: IconProps) => <Stroke {...props} d="M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5" />;
export const OfflineIcon = (props: IconProps) => <Stroke {...props} d="M7 3h10v18H7zM12 8v7M9 12l3 3 3-3" />;

export function StarIcon({ color, size = 24, filled }: IconProps & { filled?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 3.8l2.5 5.1 5.6.8-4 4 .9 5.6-5-2.6-5 2.6.9-5.6-4-4 5.6-.8z"
        fill={filled ? color : "none"}
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export const GridIcon = (props: IconProps) => <Stroke {...props} d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />;
export const VideoIcon = (props: IconProps) => <Stroke {...props} d="M3 6.5h12v11H3zM15 10.5l6-3.5v10l-6-3.5" />;
export const ArrowDownIcon = (props: IconProps) => <Stroke {...props} d="M12 4v16M6 14l6 6 6-6" />;
export const ArrowUpIcon = (props: IconProps) => <Stroke {...props} d="M12 20V4M6 10l6-6 6 6" />;
export const SizeIcon = (props: IconProps) => <Stroke {...props} d="M4 7h16M4 12h11M4 17h6" />;
export const NameIcon = (props: IconProps) => <Stroke {...props} d="M4 19l5-14 5 14M6 14h6M17 5v14M14.5 16.5L17 19l2.5-2.5" />;
export const RefreshIcon = (props: IconProps) => <Stroke {...props} d="M19.5 12a7.5 7.5 0 11-2.2-5.3M19.5 3.5v4h-4" />;
export const PencilIcon = (props: IconProps) => <Stroke {...props} d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3" />;
export const StopIcon = (props: IconProps) => <Stroke {...props} d="M7 7h10v10H7z" />;
export const ListIcon = (props: IconProps) => <Stroke {...props} d="M9 7h11M9 12h11M9 17h11M4 7h.5M4 12h.5M4 17h.5" />;

export const ChevronIcon =(props: IconProps) => <Stroke {...props} d="M9 5l7 7-7 7" />;
export const SearchIcon = (props: IconProps) => <Stroke {...props} d="M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.5 15.5L20 20" />;
export const PhotosIcon = (props: IconProps) => <Stroke {...props} d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4" />;
export const DownloadIcon = (props: IconProps) => <Stroke {...props} d="M12 3a9 9 0 100 18 9 9 0 000-18zM12 7.5v8M8.5 12l3.5 3.5 3.5-3.5" />;
export const ClockIcon = (props: IconProps) => <Stroke {...props} d="M12 3a9 9 0 100 18 9 9 0 000-18zM12 7.5V12l3 2" />;
export const SettingsIcon = (props: IconProps) => <Stroke {...props} d="M4 7h10M18 7h2M4 17h2M10 17h10M16 4.5v5M8 14.5v5" />;
