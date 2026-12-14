import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import type { InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { gatherHome, writeAtomic } from "@/server/store";

const settingsFile = () => join(gatherHome(), "interpolation.json");

export async function getSmoothSettings(): Promise<InterpolationSettings> {
  try {
    return interpolationSettingsSchema.parse(JSON.parse(await readFile(settingsFile(), "utf8")));
  } catch {
    return interpolationSettingsSchema.parse({});
  }
}

export async function saveSmoothSettings(input: unknown): Promise<InterpolationSettings> {
  const parsed = interpolationSettingsSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "That value isn't valid.");
  await writeAtomic(settingsFile(), `${JSON.stringify(parsed.data, null, 2)}\n`);
  return parsed.data;
}
