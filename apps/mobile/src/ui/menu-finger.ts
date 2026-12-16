import * as Haptics from "expo-haptics";
import { makeMutable } from "react-native-reanimated";

/** How far a finger goes before it is choosing by dragging rather than tapping, dp. */
export const DRAG_SLOP = 8;

/**
 * The finger on an open menu, or still holding the button it came out of, in the window's dp. Shared by the two
 * because Android keeps sending a touch to where it began, and the menu lies elsewhere.
 */
export const menuFinger = makeMutable({ down: false, x: 0, y: 0, startX: 0, startY: 0 });

/** Felt as a held button opens its menu, and at each row a dragged finger comes to. */
export const tick = () => void Haptics.selectionAsync().catch(() => {});
