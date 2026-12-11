import type { ViewInstance } from "react-native";
import type { Rect } from "../core/look";

let last: Rect | null = null;

/** Where the control just pressed is, for the menu or question it opens to grow out of. */
export function rememberAnchor(node: ViewInstance | null): void {
  node?.measureInWindow((x, y, width, height) => {
    last = { x, y, width, height };
  });
}

export const lastAnchor = (): Rect | null => last;
