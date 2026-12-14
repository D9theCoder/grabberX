import "server-only";
import { join } from "node:path";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import type { InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { gatherHome, readJson, writeJson } from "@/server/store";

const settingsFile = () => join(gatherHome(), "interpolation.json");

export async function getSmoothSettings(): Promise<InterpolationSettings> {
  const saved = interpolationSettingsSchema.safeParse(await readJson(settingsFile()));
  return saved.success ? saved.data : interpolationSettingsSchema.parse({});
}

export async function saveSmoothSettings(input: unknown): Promise<InterpolationSettings> {
  const parsed = interpolationSettingsSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "That value isn't valid.");
  await writeJson(settingsFile(), parsed.data);
  return parsed.data;
}
