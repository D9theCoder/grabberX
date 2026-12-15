import type { SVGProps } from "react";

/** The icons shadcn/ui's components name, drawn like the app's own (24 px grid, round caps): no icon library. */
function icon(path: string) {
  return function Icon(props: SVGProps<SVGSVGElement>) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
        <path d={path} />
      </svg>
    );
  };
}

const CIRCLE = "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18";

export const CheckIcon = icon("M20 6 9 17l-5-5");
export const ChevronDownIcon = icon("m6 9 6 6 6-6");
export const ChevronRightIcon = icon("m9 6 6 6-6 6");
export const ChevronUpIcon = icon("m6 15 6-6 6 6");
export const CircleCheckIcon = icon(`${CIRCLE}M8.5 12l2.5 2.5 4.5-5`);
export const InfoIcon = icon(`${CIRCLE}M12 11v5M12 8h.01`);
export const Loader2Icon = icon("M21 12a9 9 0 1 1-6.2-8.56");
export const OctagonXIcon = icon("M8 3h8l5 5v8l-5 5H8l-5-5V8zM9.5 9.5l5 5M14.5 9.5l-5 5");
export const PanelLeftIcon = icon("M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM9 4v16");
export const TriangleAlertIcon = icon("M12 4 2.5 20h19zM12 10v4M12 17h.01");
export const XIcon = icon("M18 6 6 18M6 6l12 12");
