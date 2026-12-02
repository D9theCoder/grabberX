import "server-only";
import type { Settings } from "@/lib/spec";
import { runQueue } from "@/server/run-queue";
import { refreshScheduler } from "@/server/scheduler";
import { getSettings, saveSettings } from "@/server/store";

/**
 * Settings changes the desktop Server Actions and the phone's gateway share. They never call `revalidatePath`; the
 * desktop actions do that around them.
 */

/** Pauses or resumes one account for automatic updates. Returns the whole pause list. */
export async function setAccountPaused(folder: string, paused: boolean): Promise<string[]> {
  const settings = await getSettings();
  const key = folder.toLowerCase();
  const others = settings.pausedAccounts.filter((name) => name.toLowerCase() !== key);
  const saved = await saveSettings({ pausedAccounts: paused ? [...others, folder] : others });
  return saved.pausedAccounts;
}

/**
 * Saves a settings patch and applies it at once: a higher run limit starts queued runs, a new schedule is planned
 * from now. `saveSettings` checks every value, and throws a message written for display when one is wrong.
 */
export async function saveAndApplySettings(patch: Partial<Settings>): Promise<Settings> {
  const settings = await saveSettings(patch);
  await runQueue.resume().catch((error: unknown) => {
    console.error("grabberX: could not start queued runs after saving the settings.", error);
  });
  if (patch.schedule || patch.pausedAccounts) {
    await refreshScheduler().catch((error: unknown) => {
      console.error("grabberX: could not re-plan the automatic updates.", error);
    });
  }
  return settings;
}
