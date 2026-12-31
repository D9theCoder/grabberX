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
import { driveAuthority } from "../../modules/drive-viewer";
import { onlineThumbSource } from "../core/api";
import { driveThumbsOf } from "../core/drive-files";
import { phoneCopyOf } from "../core/phone-files";
import { widgetPayload } from "../core/widget-data";
import { heldDriveFiles } from "./drive";
import { planAway } from "./away-schedule";
import { useLibrary } from "./library-context";
import { sessionUnreadable } from "./storage";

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
  const { booting, session, listing, thumbs, prefs } = useLibrary();
  const state = useRef({ session, listing, thumbs });
  state.current = { session, listing, thumbs };
  const drawLater = useRef<() => void>(() => undefined);

  const planNext = useRef(() => {});
  planNext.current = () => {
    if (!booting && !sessionUnreadable()) planAway(prefs, session !== null);
  };
  // The rest of what it goes by is looked at as the app is left.
  useEffect(() => planNext.current(), [booting, session, prefs.awayUpdates]);

  // While booting the session isn't read yet; handing over null then would forget which runs were already seen.
  useEffect(() => {
    if (!servicesAvailable || booting) return;
    setServiceSession(session ? { baseUrl: session.baseUrl, token: session.token } : null);
  }, [booting, session]);

  useEffect(() => {
    if (!servicesAvailable) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let drawing = 0;
    const draw = async () => {
      clearTimeout(timer);
      const mine = ++drawing;
      // No widget on the home screen: nothing to work out.
      if (widgetCount() === 0) return;
      // Asked for at home too, as the widget is drawn later wherever the phone is then.
      const held = (await heldDriveFiles()) ?? [];
      if (mine !== drawing) return;
      const { session: current, listing: files, thumbs: engine } = state.current;
      if (!files) return;
      const choices = readChoices();
      const payload = widgetPayload(files.files, { mode: choices.widgetMode, account: choices.widgetAccount }, (picked) => {
        const onDrive = driveThumbsOf(picked, held, driveAuthority);
        return (file) => ({
          local: phoneCopyOf(file.id)?.thumb ?? engine?.thumbUri(file) ?? null,
          remote: current ? onlineThumbSource(current, file).uri : null,
          drive: onDrive.get(file.id) ?? null,
        });
      });
      void setWidgetData(payload).catch(() => undefined);
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void draw(), WIDGET_SETTLE_MS);
    };
    const drawNow = () => void draw();
    widgetListeners.add(drawNow);
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "background") return;
      planNext.current();
      drawNow();
      checkDownloadsSoon(CHECK_AFTER_LEAVING_S);
    });
    drawLater.current = later;
    return () => {
      clearTimeout(timer);
      drawing += 1;
      widgetListeners.delete(drawNow);
      subscription.remove();
      drawLater.current = () => undefined;
    };
  }, []);

  // A new listing, a new session or the saved thumbnails being read: draw again once things settle.
  useEffect(() => {
    if (listing) drawLater.current();
  }, [listing, session, thumbs]);
}
