import type { ErrorKind } from "./spec";

/** Causes that signing in again cannot fix come first; an early generic line must not hide them. */
const PRIORITY: ErrorKind[] = ["diskFull", "otherAccount", "notFound", "rateLimit", "auth"];

export function pickErrorKind(found: ReadonlySet<ErrorKind>): ErrorKind {
  return PRIORITY.find((kind) => found.has(kind)) ?? [...found].find((kind) => kind !== "unknown") ?? "unknown";
}
