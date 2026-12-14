/** `value` in the largest unit it fills. The unit follows the rounded value: 1,048,575 B reads "1 MB", not "1024 KB". */
export function formatScaled(
  value: number,
  units: readonly string[],
  digitsOf: (value: number, unit: number) => number,
): string {
  let unit = 0;
  while (Number(value.toFixed(digitsOf(value, unit))) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(digitsOf(value, unit)).replace(/\.0$/, "")} ${units[unit]}`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  // Whole bytes and kilobytes; one decimal from megabytes up.
  return formatScaled(n, ["B", "KB", "MB", "GB", "TB"], (_, unit) => (unit < 2 ? 0 : 1));
}

export function formatCount(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

const two = (value: number) => String(value).padStart(2, "0");

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const clock = `${two(Math.floor(total / 60) % 60)}:${two(total % 60)}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatRelative(iso: string, now: Date = new Date()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";

  const elapsed = now.getTime() - time;
  const ago = (size: number, unit: string) => {
    const count = Math.floor(elapsed / size);
    return `${Math.max(1, count)} ${unit}${count === 1 ? "" : "s"} ago`;
  };
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return ago(MINUTE, "minute");
  if (elapsed < DAY) return ago(HOUR, "hour");
  if (elapsed < 30 * DAY) return ago(DAY, "day");
  return elapsed < 365 * DAY ? ago(30 * DAY, "month") : ago(365 * DAY, "year");
}

export function truncateMiddle(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const tail = Math.floor((max - 1) / 2);
  return `${text.slice(0, max - 1 - tail)}…${tail > 0 ? text.slice(-tail) : ""}`;
}
