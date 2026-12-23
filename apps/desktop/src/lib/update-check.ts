// Shared with the phone, which shows the same check in its Updates screen.
export * from "@grabberx/shared/lib/update-check";

/** Fired when what a check found may have changed, so every screen showing its results reads them again. */
export const CHECK_CHANGED_EVENT = "gather-check-changed";
