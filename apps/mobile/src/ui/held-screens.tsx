import type { ReactElement } from "react";
import { HeldLibrary } from "../state/library-context";
import { BarTitlePlace } from "./bar-title";

/** After the way into the screen on top has played: the one under it is what going back shows. */
const UNDER_MS = 600;
/** A tab that isn't in front is a press away at the least, so it waits for a longer quiet. */
const OTHER_TAB_MS = 3000;

const held = (after: number) =>
  function Screen({ children }: { children: ReactElement }) {
    return (
      <BarTitlePlace>
        <HeldLibrary after={after}>{children}</HeldLibrary>
      </BarTitlePlace>
    );
  };

/** `screenLayout` for a stack and for the tabs: a screen out of sight doesn't redraw with every change (`HeldLibrary`). */
export const stackScreen = held(UNDER_MS);
export const tabScreen = held(OTHER_TAB_MS);
