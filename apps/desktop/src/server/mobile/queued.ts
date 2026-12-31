import "server-only";
import { stat } from "node:fs/promises";
import { formatCount } from "@grabberx/shared/lib/format";
import type { PhoneAction, PhoneActionResult } from "@grabberx/shared/lib/mobile-actions";
import { accountIdentity } from "@grabberx/shared/lib/own-files";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import { filesStamp, sameValue } from "@grabberx/shared/lib/queued-changes";
import type { QueuedChange, QueuedOutcome } from "@grabberx/shared/lib/queued-changes";
import { mixedSiteNames } from "@grabberx/shared/lib/site-split";
import { siteDef } from "@grabberx/shared/lib/sites";
import { folderKey } from "@/lib/update-spec";
import { planAccountSplit } from "@/server/account-split";
import { isFolderMoving } from "@/server/folder-claims";
import { etagOf, statMediaFile } from "@/server/media";
import { getOfflineIndexSnapshot } from "@/server/offline/index";
import { resolveAccountDir } from "@/server/paths";
import { rememberedOutcome, rememberOutcome } from "@/server/phone-changes";
import { runQueue } from "@/server/run-queue";
import { accountOf } from "@/server/set-account";
import { getSettings } from "@/server/store";

/** Takes in changes a phone made while this PC was away (ADR-60). The caller has checked the phone's switches. */

/** What a phone may know of this PC's settings, as `GET /m/api/settings` tells it. */
export interface SettingsView {
  settings: Record<string, unknown>;
  drive: Record<string, unknown>;
}
interface Tools {
  act: (action: PhoneAction) => Promise<PhoneActionResult>;
  view: () => Promise<SettingsView>;
}

const counted = (n: number, word: string) => `${formatCount(n)} ${word}${n === 1 ? "" : "s"}`;
const no = (why: string): QueuedOutcome => ({ state: "no", why });
const done = (more: Omit<Extract<QueuedOutcome, { state: "done" }>, "state"> = {}): QueuedOutcome => ({ state: "done", ...more });

/** Something is downloading into the folder or moving it, which ends by itself. */
const isBusy = (folder: string) => isFolderMoving(folder) || runQueue.findActive(folder) !== undefined;
const later = (folder: string): QueuedOutcome => ({ state: "later", why: `${folder} is busy on the PC. It is tried again.` });

/** What an action answered. One that was refused because the folder got busy meanwhile is tried again. */
function outcomeOf(result: PhoneActionResult, folders: readonly string[], more: (result: Extract<PhoneActionResult, { ok: true }>) => QueuedOutcome): QueuedOutcome {
  if (result.ok) return more(result);
  const busy = folders.find(isBusy);
  return busy === undefined ? no(result.error) : later(busy);
}

async function isFolderHere(folder: string): Promise<boolean> {
  try {
    return (await stat(resolveAccountDir((await getSettings()).mediaRoot, folder))).isDirectory();
  } catch {
    return false;
  }
}

/** The account's files as the phone's list has them. */
async function filesOf(account: string) {
  const { files } = await getOfflineIndexSnapshot();
  return files.filter((file) => folderKey(file.account) === folderKey(account));
}

const GONE = (folder: string) => `${folder} isn't in your PC's library any more.`;

async function save(change: Extract<QueuedChange, { action: "settings.save" | "drive.save" }>, { act, view }: Tools): Promise<QueuedOutcome> {
  const now = (await view())[change.action === "drive.save" ? "drive" : "settings"];
  const patch = Object.fromEntries(Object.entries(change.patch).filter(([key, value]) => value !== undefined && !sameValue(now[key], value)));
  const keys = Object.keys(patch);
  if (keys.length === 0) return done();
  // One that this PC changed too goes only by the person's word; the ones beside it are asked with it, as they were saved together.
  if (keys.some((key) => !sameValue(now[key], change.saw[key]))) {
    const saw = Object.fromEntries(keys.map((key) => [key, now[key]]));
    return { state: "ask", why: "This setting was changed on the PC too, after the phone last saw it.", now: { ...change, patch, saw } as QueuedChange };
  }
  return outcomeOf(await act({ action: change.action, patch } as PhoneAction), [], () => done());
}

async function setAccount(change: Extract<QueuedChange, { action: "account.set" }>, { act }: Tools): Promise<QueuedOutcome> {
  const { account, linked, saw } = change;
  if (!(await isFolderHere(account))) return no(GONE(account));
  if (isBusy(account)) return later(account);
  const known = await accountOf(account);
  const now = known.site && known.account !== undefined ? { site: known.site, account: known.account } : null;
  const same = (one: typeof saw, other: typeof saw) => (one === null || other === null ? one === other : accountIdentity(one) === accountIdentity(other));
  if (now && !known.reused && same(now, linked)) return done();
  if (!same(now, saw) && now) {
    return { state: "ask", why: `${account} was set to ${siteDef(now.site).label} account ${now.account} on the PC meanwhile.`, now: { ...change, saw: now } };
  }
  return outcomeOf(await act({ action: "account.set", account, linked }), [account], () => done());
}

async function rename(change: Extract<QueuedChange, { action: "account.rename" }>, { act }: Tools): Promise<QueuedOutcome> {
  const { account, to } = change;
  const [from, target] = await Promise.all([isFolderHere(account), isFolderHere(to)]);
  // Its answer got lost, or it was given that name on the PC as well.
  if (!from) return target ? done({ folder: to }) : no(GONE(account));
  if (isBusy(account) || isBusy(to)) return later(account);
  return outcomeOf(await act({ action: "account.rename", account, to }), [account, to], (result) => done({ folder: result.folder ?? to }));
}

async function split(change: Extract<QueuedChange, { action: "account.split" }>, { act }: Tools): Promise<QueuedOutcome> {
  const { account, saw } = change;
  if (!(await isFolderHere(account))) return no(GONE(account));
  if (isBusy(account)) return later(account);
  const plan = await planAccountSplit(account);
  // One site left: somebody split it here already.
  if (!plan.ok) return isBusy(account) ? later(account) : no(plan.error);
  const sites = plan.data.groups.map((group) => group.site);
  if (sites.length < 2) return done();
  if (sites.length !== saw.length || !sites.every((site) => saw.includes(site))) {
    return { state: "ask", why: `${account} holds other sites by now: ${mixedSiteNames(sites)}.`, now: { ...change, saw: sites } };
  }
  return outcomeOf(await act({ action: "account.split", account }), [account], (result) => done(result.split ? { split: result.split } : {}));
}

/** Files that changed since stay until the person says yes to what is there now. */
async function deleteFiles(change: Extract<QueuedChange, { action: "files.delete" }>, { act }: Tools): Promise<QueuedOutcome> {
  const { account, files } = change;
  if (isFolderMoving(account)) return later(account);
  if (!(await isFolderHere(account))) return done({ deleted: files.map(({ path }) => path) });
  const go: string[] = [];
  const changed: { path: string; v: string }[] = [];
  for (const { path, v } of files) {
    // Read from the disk now, not from a list. One that is gone, or can't be told, is the delete's own to judge.
    const now = await statMediaFile(account, path).then(({ info }) => etagOf(info).replaceAll('"', ""), () => null);
    if (now === null || now === v) go.push(path);
    else changed.push({ path, v: now });
  }
  let deleted: string[] = [];
  if (go.length > 0) {
    const result = await act({ action: "files.delete", account, paths: go });
    if (!result.ok) return no(result.error);
    deleted = result.deleted ?? [];
    const failed = result.failed?.length ?? 0;
    if (failed > 0 && deleted.length === 0 && changed.length === 0) return no(`${counted(failed, "file")} couldn't be moved to the Recycle Bin. Close anything using ${failed === 1 ? "it" : "them"} on the PC.`);
  }
  if (changed.length > 0) {
    return { state: "ask", why: `${counted(changed.length, "file")} in ${account} changed on the PC since you deleted ${changed.length === 1 ? "it" : "them"} here.`, now: { ...change, files: changed }, deleted };
  }
  return done({ deleted });
}

async function deleteAccount(change: Extract<QueuedChange, { action: "account.delete" }>, { act }: Tools): Promise<QueuedOutcome> {
  const { account, saw } = change;
  if (!(await isFolderHere(account))) return done({ folder: account });
  if (isBusy(account)) return later(account);
  const files = await filesOf(account);
  const now = { files: files.length, stamp: filesStamp(files.map(({ folder, filename, v }) => ({ id: `/${offlineRelPath(folder, filename)}`, v })), "") };
  if (now.stamp !== saw.stamp || now.files !== saw.files) {
    const more = now.files - saw.files;
    return { state: "ask", why: more > 0 ? `${account} has ${counted(more, "more file")} on the PC than when you deleted it here.` : `The files of ${account} changed on the PC since you deleted it here.`, now: { ...change, saw: now } };
  }
  return outcomeOf(await act({ action: "account.delete", account }), [account], () => done({ folder: account }));
}

async function takeIn(change: QueuedChange, tools: Tools): Promise<QueuedOutcome> {
  await runQueue.whenReady();
  switch (change.action) {
    case "account.pause":
      if (!(await isFolderHere(change.account))) return no(GONE(change.account));
      // A switch with two places: whatever it was here, the person wants it so now.
      return outcomeOf(await tools.act({ action: "account.pause", account: change.account, paused: change.paused }), [], () => done());
    case "account.set":
      return setAccount(change, tools);
    case "settings.save":
    case "drive.save":
      return save(change, tools);
    case "account.rename":
      return rename(change, tools);
    case "account.split":
      return split(change, tools);
    case "files.delete":
      return deleteFiles(change, tools);
    case "account.delete":
      return deleteAccount(change, tools);
  }
}

/** One at a time, and each only once: a phone that didn't hear the answer asks again, maybe after something else changed. */
let line: Promise<unknown> = Promise.resolve();
export function takeInQueued(phone: string, id: string, change: QueuedChange, tools: Tools): Promise<QueuedOutcome> {
  const next = line
    .catch(() => {})
    .then(async () => {
      const before = await rememberedOutcome(phone, id);
      if (before) return before;
      const outcome = await takeIn(change, tools);
      if (outcome.state === "done") await rememberOutcome(phone, id, outcome);
      return outcome;
    });
  line = next;
  return next;
}
