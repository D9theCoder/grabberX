import { NavigationBar } from "expo-navigation-bar";
import * as ScreenOrientation from "expo-screen-orientation";
import { setStatusBarHidden } from "expo-status-bar";
import { useEffect } from "react";

/** The screen given over to a video: no system bars, and turned on its side for one wider than it is tall. */
export function useFullscreen(on: boolean, wide: boolean) {
  useEffect(() => {
    if (!on) return;
    setStatusBarHidden(true, "fade");
    NavigationBar.setHidden(true);
    return () => {
      setStatusBarHidden(false, "fade");
      NavigationBar.setHidden(false);
    };
  }, [on]);

  useEffect(() => {
    if (!on || !wide) return;
    void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
    return () => void ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, [on, wide]);
}
