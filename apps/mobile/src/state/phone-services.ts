import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
  checkDownloadsSoon,
  readChoices,
  servicesAvailable,
  setServiceSession,
  setWidgetData,
  widgetCount,
} from "../../modules/phone-services";
import { onlineThumbSource } from "../core/api";
import { phoneCopyOf } from "../core/phone-files";
import { widgetPayload } from "../core/widget-data";
import { useLibrary } from "./library-context";

/** Changes in the library settle for this long before the widget is drawn again. */
const WIDGET_SETTLE_MS = 2000;
/** Leaving the app hands the next download look to Android this soon, so a run going on still gets followed. */
const CHECK_AFTER_LEAVING_S = 30;

const widgetListeners = new Set<() => void>();

/** Settings changed what the widget shows: draw it again now. */
export function widgetChoiceChanged(): void {
  for (const listener of widgetListeners) listener();
}

/**
 * Keeps the background parts in step with the app: the download check gets the PC session, and the home screen
 * widget gets a fresh list of pictures when the library changes or the app is left. Mounted once, at the root.
 */
export function usePhoneServices(): void {
  const { booting, session, listing, sync } = useLibrary();
  const state = useRef({ session, listing, sync });
  state.current = { session, listing, sync };
  const drawLater = useRef<() => void>(() => undefined);

  // While booting the session isn't read yet; handing over null then would forget which runs were already seen.
  useEffect(() => {
    if (!servicesAvailable || booting) return;
    setServiceSession(session ? { baseUrl: session.baseUrl, token: session.token } : null);
  }, [booting, session]);

  useEffect(() => {
    if (!servicesAvailable) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      clearTimeout(timer);
      // No widget on the home screen: nothing to work out.
      if (widgetCount() === 0) return;
      const { session: current, listing: files, sync: engine } = state.current;
      if (!files) return;
      const choices = readChoices();
      const payload = widgetPayload(files.files, { mode: choices.widgetMode, account: choices.widgetAccount }, (file) => ({
        // A video's saved copy is a video; only its poster is a picture.
        local: phoneCopyOf(file.id)?.thumb ?? (file.kind === "image" ? engine?.copyUri(file) : null) ?? engine?.thumbUri(file) ?? null,
        remote: current ? onlineThumbSource(current, file).uri : null,
      }));
      void setWidgetData(payload).catch(() => undefined);
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(draw, WIDGET_SETTLE_MS);
    };
    widgetListeners.add(draw);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "background") return;
      draw();
      checkDownloadsSoon(CHECK_AFTER_LEAVING_S);
    });
    drawLater.current = later;
    return () => {
      clearTimeout(timer);
      widgetListeners.delete(draw);
      subscription.remove();
      drawLater.current = () => undefined;
    };
  }, []);

  // A new listing, a new session or the sync starting: draw again once things settle.
  useEffect(() => {
    if (listing) drawLater.current();
  }, [listing, session, sync]);
}
