import type { ReactElement } from "react";
import { HeldLibrary } from "../state/library-context";

/** After the way into the screen on top has played: the one under it is what going back shows. */
const UNDER_MS = 600;
/** A tab that isn't in front is a press away at the least, so it waits for a longer quiet. */
const OTHER_TAB_MS = 3000;

/** `screenLayout` for a stack and for the tabs: a screen out of sight doesn't redraw with every change (`HeldLibrary`). */
export const stackScreen = ({ children }: { children: ReactElement }) => <HeldLibrary after={UNDER_MS}>{children}</HeldLibrary>;
export const tabScreen = ({ children }: { children: ReactElement }) => <HeldLibrary after={OTHER_TAB_MS}>{children}</HeldLibrary>;
