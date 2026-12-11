import { File, Paths } from "expo-file-system";
import { parseLook } from "../core/look";
import type { Look } from "../core/look";

// Its own file: the look belongs to the app, so unpairing doesn't reset it.
const lookFile = () => new File(Paths.document, "look.txt");

export function loadLook(): Look {
  try {
    const file = lookFile();
    return parseLook(file.exists ? file.textSync() : null);
  } catch {
    return "classic";
  }
}

export function saveLook(look: Look): void {
  try {
    const file = lookFile();
    if (!file.exists) file.create();
    file.writeSync(look);
  } catch (error) {
    console.warn("Couldn't keep the look.", error);
  }
}
