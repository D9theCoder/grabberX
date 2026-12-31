/** Has Android start this phone's own updates when the PC's schedule says so, and does them if the PC is away. See `core/away-schedule.ts`. */
import { DEFAULT_SCHEDULE, frequencyKey, nextRunAt } from "@grabberx/shared/lib/schedule";
import { awayWorkAvailable, planAwayWork } from "../../modules/phone-downloads";
import { readChoices } from "../../modules/phone-services";
import { setTrustedPcs } from "../../modules/system";
import { ApiError, fetchAccess, fetchSettings } from "../core/api";
import type { Session } from "../core/api";
import { awayWork, nextPass, parseAway, pickAccounts } from "../core/away-schedule";
import type { AwayState } from "../core/away-schedule";
import { withQueuedSettings } from "../core/pc-queue";
import { keepAnswer, keptAnswer } from "./kept-answers";
import { queueNow } from "./pc-queue";
import { checkByItself, updateByItself } from "./phone";
import { loadPrefs, loadSession, prefsUnreadable, readDocNow, sessionUnreadable, writeDocNow } from "./storage";
import type { Prefs } from "./storage";

export const AWAY_FILE = "away-schedule.json";

/** As the PC told it last, with what was changed here since. */
export function scheduleKnown() {
  const kept = keptAnswer("settings");
  return kept && withQueuedSettings(kept, queueNow()).settings.schedule;
}

const TOLD_FOR_MS = 60 * 60_000;
let toldAt = 0;

/** The PC's schedule may have changed since this phone's Settings last showed it. */
export async function readSchedule(session: Session, isCurrent: () => boolean): Promise<void> {
  if (!awayWorkAvailable || Date.now() - toldAt < TOLD_FOR_MS) return;
  toldAt = Date.now();
  try {
    const settings = await fetchSettings(session);
    if (isCurrent()) keepAnswer("settings", settings);
  } catch (error) {
    console.warn("Couldn't read the PC's schedule.", error instanceof Error ? error.message : "");
  }
}

const save = (state: AwayState) => writeDocNow(AWAY_FILE, JSON.stringify(state));
const workNow = (prefs: Prefs) => awayWork({ updates: prefs.awayUpdates, tellNew: readChoices().notifyNew === "on", schedule: scheduleKnown() });

function arm(prefs: Prefs, work: ReturnType<typeof awayWork>, dueAt: Date): void {
  // A check moves little data, and is only there for who asked to be told.
  void planAwayWork(work ? dueAt.getTime() : null, work === "update" && prefs.awayUpdates === "wifi").catch((error: unknown) => console.warn("Couldn't plan the updates with the app closed.", error));
}

/** Called whenever what it goes by may have changed, and as the app leaves the screen. */
export function planAway(prefs: Prefs, paired: boolean): void {
  if (!awayWorkAvailable) return;
  const work = paired ? workNow(prefs) : null;
  if (!work) return arm(prefs, null, new Date());
  const schedule = scheduleKnown();
  const state = readDocNow(AWAY_FILE, parseAway);
  const dueAt = nextPass(schedule, state, new Date());
  const { frequency } = schedule?.enabled ? schedule : DEFAULT_SCHEDULE;
  if (state.nextDueAt !== dueAt.toISOString() || state.frequency !== frequencyKey(frequency)) save({ ...state, nextDueAt: dueAt.toISOString(), frequency: frequencyKey(frequency) });
  arm(prefs, work, dueAt);
}

/** What Android starts when it is time, with the app closed or not. Only puts things in line: the job goes on with them. */
export async function runSchedule(): Promise<void> {
  const [session, prefs] = await Promise.all([loadSession(), loadPrefs()]);
  if (sessionUnreadable() || prefsUnreadable()) return;
  const work = session ? workNow(prefs) : null;
  if (!session || !work) return arm(prefs, null, new Date());
  // Moved on first: something that goes wrong in the middle must not do all of it again at once.
  const schedule = scheduleKnown();
  const { frequency } = schedule?.enabled ? schedule : DEFAULT_SCHEDULE;
  const next = nextRunAt(frequency, new Date());
  const { looked } = readDocNow(AWAY_FILE, parseAway);
  const state: AwayState = { nextDueAt: next.toISOString(), frequency: frequencyKey(frequency), looked };
  save(state);
  arm(prefs, work, next);
  try {
    setTrustedPcs(session.pin ? [session.pin] : []);
    await fetchAccess(session);
    // The PC is there, and does it itself.
    return;
  } catch (error) {
    if (!(error instanceof ApiError) || error.kind !== "unreachable") return;
  }
  const pick = (accounts: Parameters<typeof pickAccounts>[0]) => pickAccounts(accounts, looked, Date.now());
  const asked = await (work === "update" ? updateByItself(pick) : checkByItself(pick));
  const now = Date.now();
  save({ ...state, looked: { ...looked, ...Object.fromEntries(asked.map((folder) => [folder, now])) } });
}
