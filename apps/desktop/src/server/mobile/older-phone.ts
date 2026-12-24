import type { IncomingMessage } from "node:http";
import { PHONE_KNOWS, PHONE_KNOWS_HEADER } from "@grabberx/shared/lib/mobile-actions";
import type { AccountHealth, Content, SiteId } from "@grabberx/shared/lib/spec";
import { choiceOf, takesPosts, withUpdateContent } from "@grabberx/shared/lib/stories";
import { linkedSpec } from "@grabberx/shared/lib/tiktok";

/**
 * A phone app from before TikTok was a site and stories were a thing to download (ADR-46). It ends with an error on a
 * site it doesn't know, so it is told what it was always told: TikTok accounts are pasted links, and there are posts only.
 */

export const isOlderPhone = (req: Pick<IncomingMessage, "headers">): boolean => {
  const said = String(req.headers[PHONE_KNOWS_HEADER] ?? "").split(",");
  return !PHONE_KNOWS.every((word) => said.includes(word));
};

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isSpec = (value: Fields): boolean => isRecord(value.advanced) && typeof value.account === "string" && typeof value.site === "string";
const olderSite = (site: unknown): unknown => (site === ("tiktok" satisfies SiteId) ? "url" : site);
const NEW_HEALTH: AccountHealth = "storySignIn";

/** An answer as that phone can read it. `files` are a listing's and name no site: there can be tens of thousands. */
export function forOlderPhone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(forOlderPhone);
  if (!isRecord(value)) return value;
  if (isSpec(value)) {
    const spec = value as { site: SiteId; account: string; folder?: string; content?: Content[]; ownContent?: Content[] };
    // It hands the spec back with its run, and the stories chosen for the account are still chosen.
    return withUpdateContent(linkedSpec(spec), ["posts"], choiceOf(spec));
  }
  const result: Fields = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "site" || key === "keptSite") result[key] = olderSite(entry);
    else if (key === "mixedSites" && Array.isArray(entry)) result[key] = [...new Set(entry.map(olderSite))];
    else if (key === "health" && entry === NEW_HEALTH) continue;
    else if (key === "health" && entry === ("reused" satisfies AccountHealth)) result[key] = "missing";
    else if (key === "step" && (entry === "stories" || entry === "highlights")) result[key] = "all";
    // How to update an account it can do nothing with: it would take the posts instead.
    else if (key === "spec" && "stamp" in value && isRecord(entry) && !takesPosts(entry)) result[key] = null;
    else result[key] = key === "files" ? entry : forOlderPhone(entry);
  }
  return result;
}

/** The names of a split's new folders, which it gives by the sites it was told of. */
export function newerTargets<T extends Partial<Record<SiteId, string>>>(targets: T | undefined): T | undefined {
  return targets?.url === undefined || targets.tiktok !== undefined ? targets : { ...targets, tiktok: targets.url };
}

/** Its copy of the library has another version than a newer app's, so the first look after an app update reads it whole. */
const OLDER_MARK = "-older";
export const olderVersion = (version: string): string => `${version}${OLDER_MARK}`;
export const plainVersion = (version: string): string => (version.endsWith(OLDER_MARK) ? version.slice(0, -OLDER_MARK.length) : version);

