import { accountName, checkTyped } from "./own-files";
import type { TypedAccount } from "./own-files";
import type { SiteId } from "./spec";

/** Set account, for both apps: the user says which account an album's updates get (ADR-49). */

/** What is known of an album's account already. */
export interface KnownAccount {
  site?: SiteId;
  account?: string;
  /** The username is someone else's by now, so saving it again means that other account. */
  reused?: boolean;
}

/** The form before anything is typed. A link is never read off a folder, so a site that isn't known starts at X. */
export const typedFrom = ({ site = "x", account = "" }: KnownAccount): TypedAccount => ({ site, account });

export const SET_ACCOUNT_HINT = "Updates get the posts of this account. The folder keeps its name and its files.";
export const SET_ACCOUNT_INFO =
  "When the account is a new one for this album, its next update reads the whole account once, so nothing is missed. Files that are here already aren't downloaded again.";
export const SET_ACCOUNT_REUSED = "This username is someone else's by now. Enter the account's new one, or save this one again to get the posts of whoever has it.";

/** Why it can't be saved yet, once something was typed. */
export function typedProblem(typed: TypedAccount): string | undefined {
  if (!typed.account.trim()) return undefined;
  const checked = checkTyped(typed);
  return checked.ok ? undefined : checked.message;
}

export const canSetAccount = (typed: TypedAccount): boolean => typed.account.trim() !== "" && typedProblem(typed) === undefined;

export function accountSetMessage(folder: string, linked: { site: SiteId; account: string }, readsAll: boolean): string {
  return `${folder} is updated from ${accountName(linked)} now.${readsAll ? " Its next update reads the whole account once." : ""}`;
}
