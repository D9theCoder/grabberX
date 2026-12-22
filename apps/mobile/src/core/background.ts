/**
 * Saving with the app off the screen (ADR-41): what is still being saved, whether that is worth keeping the phone awake
 * for, and what the notification says of it. `state/saving.ts` puts it to work.
 */
import { formatCount } from "@grabberx/shared/lib/format";
import type { KeepPrefs } from "./keep";
import type { KeepSnapshot } from "./keep-engine";
import type { ThumbPrefs, ThumbSnapshot } from "./thumb-engine";

/** Something being saved, or about to be. What can't come now (no charger, no Wi-Fi, a full phone) is no work. */
export interface Work {
  /** Something is on its way at this moment. */
  working: boolean;
  /** Something is in its way that may pass by itself, such as a PC that doesn't answer. */
  trouble?: boolean;
  line: string;
  /** How far it is, for the notification's bar. */
  done?: number;
  total?: number;
}

export interface SavingNote {
  text: string;
  /** Both 0 for no bar. */
  done: number;
  total: number;
}

export function thumbWork({ done, total, failed, working, waiting }: ThumbSnapshot, wants: ThumbPrefs): Work | null {
  if (!wants.saving && wants.keepUp !== true) return null;
  if (done + failed >= total && !working) return null;
  const trouble = waiting === "pc" || waiting === "error";
  if (waiting !== null && !trouble) return null;
  return { working, trouble, line: `${formatCount(done)} of ${formatCount(total)} thumbnails`, done, total };
}

/** `paused` is Battery Saver, which the engine is told of but doesn't say. */
export function keepWork({ wanted, missing, unavailable, resting, current, waiting }: KeepSnapshot, paused: boolean): Work | null {
  if (paused || waiting !== null) return null;
  if (missing - unavailable - resting <= 0 && current === null) return null;
  const done = wanted - missing;
  return { working: current !== null, line: `${formatCount(done)} of ${formatCount(wanted)} kept files`, done, total: wanted };
}

export function noteOf(works: readonly Work[]): SavingNote {
  const measured = works.find(({ total }) => total !== undefined && total > 0);
  return { text: works.map(({ line }) => line).join(", "), done: measured?.done ?? 0, total: measured?.total ?? 0 };
}

/** Whether this phone has anything to keep up to date by itself, which is worth looking for with the app closed. */
export function keepsUp({ thumbs, keep }: { thumbs: ThumbPrefs; keep: KeepPrefs }): boolean {
  const some = (chosen: object) => Object.keys(chosen).length > 0;
  return thumbs.saving || thumbs.keepUp === true || keep.favorites || some(keep.accounts) || some(keep.pinned) || some(keep.opened);
}

/** Between two files, and between two rounds, nothing is on its way for a moment. */
const DONE_MS = 5000;
/** A PC that restarts, or is making a smaller copy, is waited for this long. */
const LEFT_MS = 3 * 60_000;

/** Says when to stop waiting for more. */
export class Patience {
  constructor(
    private last: number,
    private readonly leftMs = LEFT_MS,
  ) {}

  goOn(works: readonly Work[], now: number): boolean {
    if (works.some(({ working }) => working)) this.last = now;
    return now - this.last < (works.length > 0 ? this.leftMs : DONE_MS);
  }
}

/** Android's side: the notification that lets the app go on, and the wake lock under it. */
export interface SavingShell {
  /** False when this build or this phone can't. */
  begin(note: SavingNote): boolean;
  tell(note: SavingNote): void;
  end(): void;
}

const LOOK_MS = 2000;

/** Goes on with what is being saved after the app left the screen, for as long as there is any. */
export class BackgroundRun {
  private patience = new Patience(0);
  private timer: ReturnType<typeof setInterval> | null = null;
  private told = "";
  private waiting: (() => void)[] = [];
  private readonly now: () => number;

  constructor(private readonly options: { shell: SavingShell; works: () => readonly Work[]; onEnd: () => void; now?: () => number }) {
    this.now = options.now ?? Date.now;
  }

  get on(): boolean {
    return this.timer !== null;
  }

  /** The app leaves the screen. True when saving goes on behind it. */
  leave(): boolean {
    if (this.on) return true;
    const works = this.options.works();
    if (!works.some(({ trouble }) => !trouble)) return false;
    const note = noteOf(works);
    if (!this.options.shell.begin(note)) return false;
    this.told = JSON.stringify(note);
    this.patience = new Patience(this.now());
    this.timer = setInterval(() => this.look(), LOOK_MS);
    return true;
  }

  end(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.options.shell.end();
    for (const resolve of this.waiting.splice(0)) resolve();
    this.options.onEnd();
  }

  /** Resolves once it isn't going on. */
  ended(): Promise<void> {
    return this.on ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve();
  }

  private look(): void {
    const works = this.options.works();
    if (!this.patience.goOn(works, this.now())) return this.end();
    if (works.length === 0) return;
    const note = noteOf(works);
    const said = JSON.stringify(note);
    if (said === this.told) return;
    this.told = said;
    this.options.shell.tell(note);
  }
}
