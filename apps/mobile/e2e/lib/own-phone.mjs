// The person's own phone on USB, and grabberX Test on it. Imported first: which app the other files drive is read from the environment.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

process.env.GRABBERX_VARIANT = "test";
/** `METRO_PORT` is another one, for a second Metro with the JavaScript of another commit. */
export const METRO = Number(process.env.METRO_PORT ?? 8081);

const sdk = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");
export const adb = async (...args) => (await promisify(execFile)(join(sdk, "platform-tools", "adb"), args, { timeout: 60_000 })).stdout;

/** Its serial, which the device under test takes from E2E_SERIAL. */
export async function findPhone() {
  const rows = (await adb("devices")).split("\n").slice(1).map((line) => line.trim().split(/\s+/)).filter(([name]) => name && !name.startsWith("emulator-"));
  if (rows.some(([, state]) => state === "unauthorized")) throw new Error("Unlock the phone and allow USB debugging for this PC.");
  const phones = rows.filter(([, state]) => state === "device");
  if (phones.length !== 1) throw new Error(phones.length === 0 ? "No phone is connected with USB debugging on." : "More than one phone is connected.");
  process.env.E2E_SERIAL = phones[0][0];
  return phones[0][0];
}
