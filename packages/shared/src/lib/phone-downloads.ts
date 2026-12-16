import type { JobSpec } from "./spec";

/** What a phone that downloads by itself and the PC tell each other (ADR-36). */

/** An account on the PC, as a phone needs it to carry on from where the PC is. */
export interface PhoneAccount {
  folder: string;
  /** Changes when the account's archive does. */
  stamp: string;
  paused: boolean;
  /** How the PC would update it now; null when it can't tell. */
  spec: JobSpec | null;
}

/**
 * How one part of a file went. `had`: the PC has this very file. `kept`: it has another one by that name. `deleted`: it
 * was deleted on the PC, and stays so. After any of them the phone is done with the file.
 */
export type PhoneFileAnswer = { done: false; have: number } | { done: true; result: "added" | "had" | "kept" | "deleted" };
