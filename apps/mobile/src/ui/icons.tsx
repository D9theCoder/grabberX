import { memo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path, Text as SvgText } from "react-native-svg";
import { ICON_PATHS } from "@grabberx/shared/lib/icon-paths";

export interface IconProps {
  color: string;
  size?: number;
  strokeWidth?: number;
  filled?: boolean;
}

export function createIcon(path: string, defaultWidth = 1.75) {
  return function Icon({ color, size = 24, strokeWidth = defaultWidth, filled }: IconProps) {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Path d={path} fill={filled ? color : "none"} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    );
  };
}

export const BackIcon = createIcon(ICON_PATHS.back);
/** Android's way back, an arrow, for the Material look. */
export const ArrowBackIcon = createIcon("M20 12H4M10 6l-6 6 6 6");
export const CloseIcon = createIcon(ICON_PATHS.cross);
export const CheckIcon = createIcon(ICON_PATHS.check, 2.6);
export const StackIcon = createIcon(ICON_PATHS.stack);
/** Drawn with plain views instead of an SVG bitmap: every row of the Library list carries one. */
export const MoreIcon = memo(function MoreIcon({ color, size = 24, strokeWidth = 2.8 }: IconProps) {
  const dot = (strokeWidth / 24) * size;
  const gap = ((7 - strokeWidth) / 24) * size;
  const circle = { width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color };
  return (
    <View style={[iconStyles.dots, { width: size, height: size, gap }]}>
      <View style={circle} />
      <View style={circle} />
      <View style={circle} />
    </View>
  );
});
const iconStyles = StyleSheet.create({
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
});
export const PlayIcon = createIcon(ICON_PATHS.play);
export const PauseIcon = createIcon(ICON_PATHS.pause, 2.2);
export const SaveIcon = createIcon(ICON_PATHS.download);
export const TrashIcon = createIcon(ICON_PATHS.trash);
export const DiskIcon = createIcon(ICON_PATHS.disk);
export const OfflineIcon = createIcon(ICON_PATHS.cloudDown);
export const CloudIcon = createIcon(ICON_PATHS.cloud);
export const PhoneIcon = createIcon(ICON_PATHS.phone);
export const StarIcon = createIcon(ICON_PATHS.star);
export const GridIcon = createIcon(ICON_PATHS.grid);
export const RefreshIcon = createIcon(ICON_PATHS.reload);
export const PencilIcon = createIcon(ICON_PATHS.pencil);
export const StopIcon = createIcon(ICON_PATHS.stop);
export const ListIcon = createIcon(ICON_PATHS.list);
export const ChevronIcon = createIcon(ICON_PATHS.chevron);
export const UpDownIcon = createIcon(ICON_PATHS.upDown);
/** The arrow on a Material chip that opens a menu. Drawn `filled`. */
export const DropDownIcon = createIcon("M7 10l5 5 5-5z", 0);
export const SearchIcon = createIcon(ICON_PATHS.search);
export const PhotosIcon = createIcon(ICON_PATHS.photos);
export const SmoothIcon = createIcon(ICON_PATHS.smooth);
export const DownloadCircleIcon = createIcon(ICON_PATHS.downloadCircle);
export const ClockIcon = createIcon(ICON_PATHS.clock);
export const SettingsIcon = createIcon(ICON_PATHS.sliders);
export const InfoIcon = createIcon(ICON_PATHS.info);
export const ExternalIcon = createIcon(ICON_PATHS.external);
export const ExpandIcon = createIcon(ICON_PATHS.expand);
export const ShrinkIcon = createIcon("M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3");

// The PC's video controls draw these themselves (`src/components/gallery/video-controls.tsx`).
export const VolumeIcon = createIcon("M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11");
export const MutedIcon = createIcon("M4 9v6h4l5 4V5L8 9zM16.5 9.5l5 5M21.5 9.5l-5 5");

export function SkipIcon({ direction, seconds, color, size = 24 }: IconProps & { direction: "back" | "forward"; seconds: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d={direction === "back" ? "M12 5a8 8 0 1 1-5.66 2.34M14.5 2.5 12 5l2.5 2.5" : "M12 5a8 8 0 1 0 5.66 2.34M9.5 2.5 12 5 9.5 7.5"}
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <SvgText x={12} y={16} textAnchor="middle" fontSize={8.5} fontWeight="600" fill={color}>
        {seconds}
      </SvgText>
    </Svg>
  );
}

// Only the phone app has these.
export const ShareIcon = createIcon("M12 15V4M7.5 8.5L12 4l4.5 4.5M6 12H5v8h14v-8h-1");
export const VideoIcon = createIcon("M3 6.5h12v11H3zM15 10.5l6-3.5v10l-6-3.5");
export const ArrowDownIcon = createIcon("M12 4v16M6 14l6 6 6-6");
export const ArrowUpIcon = createIcon("M12 20V4M6 10l6-6 6 6");
export const SizeIcon = createIcon("M4 7h16M4 12h11M4 17h6");
export const NameIcon = createIcon("M4 19l5-14 5 14M6 14h6M17 5v14M14.5 16.5L17 19l2.5-2.5");
/** Lucide's star-off (ISC licence): takes a favorite away. */
export const UnstarIcon = createIcon("M8.34 8.34L2 9.27l5 4.87L5.82 21 12 17.77 18.18 21l-.59-3.43M18.42 12.76L22 9.27l-6.91-1L12 2l-1.44 2.91M2 2l20 20");
