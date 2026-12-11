import { File, Paths } from "expo-file-system";
import { parseGlassSettings, STANDARD_GLASS } from "../core/glass-settings";
import type { GlassSettings } from "../core/glass-settings";
import { parseLook } from "../core/look";
import type { Look } from "../core/look";

// Their own files: the look belongs to the app, so unpairing doesn't reset it.
const lookFile = () => new File(Paths.document, "look.txt");
const glassFile = () => new File(Paths.document, "glass.json");

function read(file: File): string | null {
  return file.exists ? file.textSync() : null;
}

function write(file: File, text: string): void {
  try {
    if (!file.exists) file.create();
    file.writeSync(text);
  } catch (error) {
    console.warn("Couldn't keep the look.", error);
  }
}

export function loadLook(): Look {
  try {
    return parseLook(read(lookFile()));
  } catch {
    return "classic";
  }
}

export const saveLook = (look: Look) => write(lookFile(), look);

export function loadGlass(): GlassSettings {
  try {
    return parseGlassSettings(read(glassFile()));
  } catch {
    return STANDARD_GLASS;
  }
}

export const saveGlass = (settings: GlassSettings) => write(glassFile(), JSON.stringify(settings));
