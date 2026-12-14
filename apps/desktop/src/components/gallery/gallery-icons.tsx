import type { SVGProps } from "react";
import { ICON_PATHS } from "@grabberx/shared/lib/icon-paths";
import type { IconName } from "@grabberx/shared/lib/icon-paths";

type IconProps = SVGProps<SVGSVGElement>;

function createIcon(name: IconName) {
  return function Icon(props: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...props}
      >
        <path d={ICON_PATHS[name]} />
      </svg>
    );
  };
}

export const TrashIcon = createIcon("trash");
export const ExpandIcon = createIcon("expand");
export const PrevIcon = createIcon("back");
export const NextIcon = createIcon("forward");
export const LoopIcon = createIcon("loop");
export const AutoplayIcon = createIcon("autoplay");
