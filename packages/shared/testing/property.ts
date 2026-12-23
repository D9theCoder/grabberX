import * as fc from "fast-check";
import { it } from "vitest";

// Otherwise no list or text gets longer than ten, whatever maximum a rule names.
fc.configureGlobal({ defaultSizeToMaxWhenMaxSpecified: true });

type Arbitraries<Values extends unknown[]> = { [Index in keyof Values]: fc.Arbitrary<Values[Index]> };

interface Options<Values extends unknown[]> {
  /** Inputs tried, 100 unless said. `PROPERTY_RUNS` multiplies it, also by less than 1 (a mutation run). */
  runs?: number;
  /** Inputs always tried first: the ones that once went wrong. */
  examples?: Values[];
  timeout?: number;
}

const times = Number(process.env.PROPERTY_RUNS) || 1;
// The same inputs every time, so a build never fails by luck. A longer search draws new ones and prints its seed.
const seed = Number(process.env.PROPERTY_SEED) || (times > 1 ? Date.now() : 1);

/**
 * A rule that must hold for every input. It declares the whole test, because `fc.assert` answers with a promise: a test
 * that forgets to return it passes whatever happens.
 */
export function holds<Values extends [unknown, ...unknown[]]>(
  rule: string,
  arbitraries: Arbitraries<Values>,
  check: (...values: Values) => boolean | void | Promise<boolean | void>,
  { runs = 100, examples, timeout }: Options<Values> = {},
): void {
  const property = fc.property(...(arbitraries as Arbitraries<[unknown, ...unknown[]]>), check as (...values: unknown[]) => boolean | void);
  it(rule, () => fc.assert(property as Parameters<typeof fc.assert>[0], { numRuns: Math.ceil(runs * times), seed, examples }) as Promise<void>, (timeout ?? 20_000) * Math.max(1, times));
}

export { fc };
