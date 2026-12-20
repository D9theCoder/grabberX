/** What grabberX takes on this phone, read off the app's thread while Settings → Storage is in front. */
import { Paths } from "expo-file-system";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { readDriveRoom } from "../../modules/drive-viewer";
import type { DriveRoom } from "../../modules/drive-viewer";
import { phoneEngineBytes } from "../../modules/phone-downloads";
import { copyBytes, copyLimit, pinnedCopyBytes, playedCopyBytes, playedCopyLimit } from "../../modules/smooth-motion";
import { folderBytes } from "../../modules/system";
import { listingBytes, storedFolders } from "./storage";

export interface PhoneSizes {
  /** The PC's copies and the thumbnails. */
  offline: number;
  pictures: number;
  played: number;
  smooth: number;
  /** The part of `smooth` cached whole by hand, which no limit removes. */
  smoothByHand: number;
  smoothLimit: number | null;
  /** The PC's smoothed videos kept whole because they were played, apart from `smooth`; null in a build that can't. */
  smoothPlayed: number | null;
  smoothPlayedLimit: number | null;
  /** Null in a build that can't say. */
  drive: DriveRoom | null;
  /** The phone's own gallery-dl; null in a build that can't say or remove it. */
  engine: number | null;
  listing: number;
  free: number;
}

/** A count that fails is 0: the rest is still worth showing. */
const orZero = (count: Promise<number | null>) => count.then((bytes) => bytes ?? 0).catch(() => 0);

async function readSizes(): Promise<PhoneSizes> {
  const { offline, pictures, played } = storedFolders();
  const [folders, smooth, smoothByHand, smoothPlayed, drive, engine] = await Promise.all([
    folderBytes([offline, pictures, played]),
    orZero(copyBytes()),
    orZero(pinnedCopyBytes()),
    playedCopyBytes().catch(() => 0),
    readDriveRoom().catch(() => null),
    phoneEngineBytes().catch(() => null),
  ]);
  const [offlineBytes = 0, pictureBytes = 0, playedBytes = 0] = folders ?? [];
  return {
    offline: offlineBytes,
    pictures: pictureBytes,
    played: playedBytes,
    smooth,
    smoothByHand,
    smoothLimit: copyLimit(),
    smoothPlayed,
    smoothPlayedLimit: playedCopyLimit(),
    drive,
    engine,
    listing: listingBytes(),
    free: Paths.availableDiskSpace,
  };
}

/** What was read last, so the screen opens full the next time. */
let last: PhoneSizes | null = null;

/** Null until read once. Read again each time the screen comes to the front while `shown`, and by `reload`. */
export function usePhoneSizes(shown: boolean): { sizes: PhoneSizes | null; reload: () => Promise<void> } {
  const [sizes, setSizes] = useState(last);
  const reload = useCallback(async () => {
    last = await readSizes();
    setSizes(last);
  }, []);
  useFocusEffect(
    useCallback(() => {
      if (!shown) return;
      // Once the tab itself is drawn.
      const timer = setTimeout(() => void reload(), 50);
      return () => clearTimeout(timer);
    }, [shown, reload]),
  );
  return { sizes, reload };
}
