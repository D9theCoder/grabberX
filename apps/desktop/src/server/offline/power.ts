import "server-only";
import { collect } from "@/server/runner";
import { globalSingleton } from "@/server/singleton";

const CACHE_TTL_MS = 60_000;
const CHECK_TIMEOUT_MS = 4_000;
const BATTERY_QUERY =
  "(Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -ExpandProperty BatteryStatus) -join ','";

/**
 * `Win32_Battery.BatteryStatus` codes: 1=Discharging, 2=AC/Unknown, 3=Fully Charged, 4=Low, 5=Critical, 6-9=Charging.
 * A desktop PC has no battery (empty output) and counts as plugged in.
 */
function parseBatteryStatusOutput(stdout: string): boolean {
  const codes = stdout.split(/[\s,]+/).filter(Boolean).map(Number);
  const onAc = codes.some((code) => code === 2 || code === 3 || (code >= 6 && code <= 9));
  return onAc || !codes.some((code) => code === 1 || code === 4 || code === 5);
}

/** Anything that goes wrong counts as plugged in. */
async function queryPluggedIn(): Promise<boolean> {
  if (process.platform !== "win32") return true;
  const chunks: Buffer[] = [];
  const { code } = await collect("powershell", ["-NoProfile", "-NonInteractive", "-Command", BATTERY_QUERY], {
    timeoutMs: CHECK_TIMEOUT_MS,
    onOut: (chunk) => void chunks.push(chunk),
  });
  return code !== 0 || parseBatteryStatusOutput(Buffer.concat(chunks).toString("utf8"));
}

/** Whether the PC is on AC power. Cached for a minute, so background throttling never hammers WMI. */
export function isPluggedIn(): Promise<boolean> {
  const state = globalSingleton("offline.power", () => ({ checkedAt: 0, answer: Promise.resolve(true) }));
  if (Date.now() - state.checkedAt >= CACHE_TTL_MS) {
    state.checkedAt = Date.now();
    state.answer = queryPluggedIn().catch(() => true);
  }
  return state.answer;
}
