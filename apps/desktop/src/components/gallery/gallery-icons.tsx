import type { SVGProps } from "react";
import { ICON_PATHS } from "@grabberx/shared/lib/icon-paths";
import type { IconName } from "@grabberx/shared/lib/icon-paths";

type IconProps = SVGProps<SVGSVGElement>;

/** A stroked 24 px icon from one path; children are drawn over it. */
export function pathIcon(path: string) {
  return function Icon({ children, ...props }: IconProps) {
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
        <path d={path} />
        {children}
      </svg>
    );
  };
}

const createIcon = (name: IconName) => pathIcon(ICON_PATHS[name]);

export const TrashIcon = createIcon("trash");
export const ExpandIcon = createIcon("expand");
export const PrevIcon = createIcon("back");
export const NextIcon = createIcon("forward");
export const LoopIcon = createIcon("loop");
export const AutoplayIcon = createIcon("autoplay");
