/**
 * The number (or DID) a site gives an account for good, next to the username, which its owner can change and someone else
 * can then take (ADR-48). gallery-dl prints it while it lists the posts, and stops before the first file when the
 * username belongs to someone else by now.
 */
import type { JobSpec, SiteId, Step } from "./spec";

export const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9:._%-]{0,127}$/;

interface Identity {
  /** Where gallery-dl's fields of a post hold it, and the username it has now. Python, read inside `locals()`. */
  id: string;
  name: string;
  /** How a page's address names the account by it; absent where a site has no such address. */
  inUrl?: (id: string) => string;
}

/** A field of a field, or nothing where one of them is missing or something else: an error would drop the post. */
const inside = (field: string, key: string) => `getattr(locals().get('${field}'), 'get', {}.get)('${key}')`;

/** Pixiv accounts are typed by their number, and a page grabberX doesn't know has none. */
const IDENTITY: Partial<Record<SiteId, Identity>> = {
  x: { id: inside("user", "id"), name: inside("user", "name"), inUrl: (id) => `id:${id}` },
  instagram: { id: "locals().get('owner_id')", name: "locals().get('username')", inUrl: (id) => `id:${id}` },
  // The account's own picture comes first, and its fields are the account's.
  tiktok: {
    id: `${inside("author", "id")} or (locals().get('type') == 'avatar' and locals().get('id'))`,
    name: `${inside("author", "uniqueId")} or (locals().get('type') == 'avatar' and locals().get('uniqueId'))`,
  },
  bluesky: { id: inside("author", "did"), name: inside("author", "handle"), inUrl: (id) => id },
  reddit: { id: inside("user", "id"), name: inside("user", "name") },
};

/** Whether the site gives accounts such a number next to their username. */
export const hasAccountId = (site: SiteId): boolean => IDENTITY[site] !== undefined;

/** Whether an account can be asked for by it, so one with a new username is still found. */
export const findsById = (site: SiteId): boolean => IDENTITY[site]?.inUrl !== undefined;

const python = (text: string) => `'${text.replace(/[\\']/g, "\\$&")}'`;

/**
 * True for each post. The first of an account is told on stderr, once a process, and a username that is another account's
 * by now ends the download before anything of theirs is saved. A post that names someone else, as one made together
 * does, says nothing.
 */
function filterOf({ id, name }: Identity, { account, accountId }: Pick<JobSpec, "account" | "accountId">): string {
  const asked = python(account.toLowerCase());
  const known = python(accountId ?? "");
  const taken = `error('@' + name + ' is another account now: this album is of number ' + ${known} + ', not ' + who)`;
  const tell = "print('[grabberX][info] Account ' + who + ' is @' + name, file=std.sys.stderr, flush=True)";
  const mine = `(name.lower() == ${asked} or who.lower() == ${asked}${accountId ? ` or who == ${known}` : ""})`;
  return (
    "(lambda who, name, seen: not (who and name) or " +
    (accountId ? `(name.lower() == ${asked} and who != ${known} and ${taken}) or ` : "") +
    `not ${mine} or seen.get('gx_who') == who or (seen.__setitem__('gx_who', who), ${tell})) ` +
    `(str(${id} or ''), str(${name} or ''), globals())`
  );
}

const isWholeAccount = (spec: Pick<JobSpec, "postId">) => spec.postId === undefined;

/** The step with the look at whose posts these are. Not part of the commands a run shows, as nobody has to type it. */
export function identityStep(step: Step, spec: Pick<JobSpec, "site" | "account" | "accountId" | "postId">): Step {
  const identity = IDENTITY[spec.site];
  if (!identity || !isWholeAccount(spec)) return step;
  const filter = filterOf(identity, spec);
  const add = (argv: string[]): string[] => {
    const at = argv.indexOf("--post-filter");
    if (at < 0) return [...argv.slice(0, -1), "--post-filter", filter, argv.at(-1)!];
    return argv.map((arg, index) => (index === at + 1 ? `${filter} and (${arg})` : arg));
  };
  return { ...step, argv: add(step.argv), ...(step.workers ? { workers: step.workers.map(add) } : {}) };
}

/** Whether a download that didn't find the username can go on by the number. */
export const canAskById = (spec: Pick<JobSpec, "site" | "account" | "accountId" | "postId">): boolean =>
  spec.accountId !== undefined && isWholeAccount(spec) && findsById(spec.site) && spec.account !== spec.accountId;

/** The step with the account's number in its address in place of the username. */
export function stepById(step: Step, spec: Pick<JobSpec, "site" | "account" | "accountId">): Step {
  const own = IDENTITY[spec.site]!.inUrl!(spec.accountId!);
  const swap = (argv: string[]) => {
    const parts = argv.at(-1)!.split("/");
    // Where it says "stories/alice", the last one: a username can be a word of the address too.
    const at = parts[3] === spec.account ? 3 : parts.lastIndexOf(spec.account);
    return [...argv.slice(0, -1), parts.map((part, index) => (index === at ? own : part)).join("/")];
  };
  return { ...step, argv: swap(step.argv), ...(step.workers ? { workers: step.workers.map(swap) } : {}) };
}

/** What `identityStep` had gallery-dl say about the account. */
export function accountInLine(line: string): { id: string; name: string } | null {
  const [, id, name] = /^(?:\[\d+\/\d+\] )?\[grabberX\]\[info\] Account (\S+) is @(\S+)$/.exec(line.trim()) ?? [];
  return id && name && ACCOUNT_ID.test(id) ? { id, name } : null;
}

/**
 * What a run learned about its account. The number is taken only for the username that was asked for, and a new username
 * only for the number that was known. The folder keeps its name.
 */
export function learnAccount<T extends Pick<JobSpec, "site" | "account" | "accountId" | "folder">>(spec: T, found: { id: string; name: string }, folder: string): T {
  const same = found.name.toLowerCase() === spec.account.toLowerCase() || found.id.toLowerCase() === spec.account.toLowerCase();
  if (spec.accountId === undefined) return same ? { ...spec, accountId: found.id } : spec;
  return spec.accountId === found.id && !same ? { ...spec, account: found.name, folder } : spec;
}

/** The username is someone else's by now, in the words `filterOf` ends the download with. */
export const isTakenLine = (line: string): boolean => /\bis another account now: this album is of number\b/.test(line);
