/** How many things go on side by side: the choices of a slider, and what each side of a phone and its PC can take. */

export const AT_ONCE_MAX = 128;

/** Where the slider stops: close together where one more matters, further apart where it doesn't. */
export const AT_ONCE_CHOICES = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, AT_ONCE_MAX] as const;

/** The choices up to `most`, for a PC that takes fewer. */
export const atOnceChoices = (most: number = AT_ONCE_MAX): readonly number[] => AT_ONCE_CHOICES.filter((choice) => choice <= Math.max(1, most));

/** Where a number sits among the choices: its own place, or the one closest to it. */
export function atOnceIndex(count: number, choices: readonly number[] = AT_ONCE_CHOICES): number {
  let index = 0;
  for (const [at, choice] of choices.entries()) if (Math.abs(choice - count) < Math.abs(choices[index]! - count)) index = at;
  return index;
}

/** What a PC takes from one phone. It says so with the phone's access (`/m/api/access`). */
export interface PcLimits {
  /** Files sent to the phone at once. */
  transfers: number;
  /** gallery-dl processes for one download, as `parallel` in its options. */
  parallel: number;
}

export const PC_LIMITS_NOW: PcLimits = { transfers: AT_ONCE_MAX, parallel: AT_ONCE_MAX };

/** For a PC from before it said: it refuses more than 4 processes, and drops the 65th connection of a phone. */
export const PC_LIMITS_BEFORE: PcLimits = { transfers: 32, parallel: 4 };

/** What the PC said, whatever it sent, as numbers this app can use. */
export function parsePcLimits(value: unknown): PcLimits {
  const said = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof PcLimits, unknown>>;
  const whole = (key: keyof PcLimits) => {
    const count = said[key];
    return typeof count === "number" && Number.isInteger(count) && count >= 1 ? Math.min(count, AT_ONCE_MAX) : PC_LIMITS_BEFORE[key];
  };
  return { transfers: whole("transfers"), parallel: whole("parallel") };
}
