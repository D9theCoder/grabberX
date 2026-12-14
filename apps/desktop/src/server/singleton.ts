import "server-only";

/**
 * One instance per process, kept on `globalThis` because `instrumentation.ts`, Server Actions and route handlers can
 * each load their own copy of a module.
 */
export function globalSingleton<T>(name: string, create: () => T): T {
  const key = Symbol.for(`gather.${name}`);
  const holder = globalThis as { [key: symbol]: unknown };
  holder[key] ??= create();
  return holder[key] as T;
}
