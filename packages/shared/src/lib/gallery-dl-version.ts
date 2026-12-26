/** What gallery-dl prints for `--version`: "1.32.23", or "1.33.0-dev:2026.12.26" for a daily build. */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-dev:(\d{4})\.(\d{2})\.(\d{2}))?$/;

/**
 * Whether this gallery-dl lists an X account's `/media` as all of its photos and then all of its videos, as it did from
 * 5 to 29 November 2026. An update ends at the first post that is here already, and among the photos there always is
 * one: it never came to the videos. Such a version is asked for the two lists one by one.
 */
export function listsPhotosFirst(version: string | null): boolean {
  const [, major, minor, patch, ...day] = VERSION.exec(version?.trim() ?? "") ?? [];
  if (major === undefined) return false;
  if (day[0] !== undefined) return day.join("") >= "20261106" && day.join("") <= "20261129";
  return major === "1" && minor === "32" && (patch === "20" || patch === "21");
}
