import type { ErrorKind } from "@grabberx/shared/lib/spec";

/** Causes that signing in again cannot fix come first; an early generic line must not hide them. */
const PRIORITY: ErrorKind[] = ["diskFull", "notFound", "rateLimit", "auth"];

export function pickErrorKind(found: ReadonlySet<ErrorKind>): ErrorKind {
  return PRIORITY.find((kind) => found.has(kind)) ?? [...found][0] ?? "unknown";
}
