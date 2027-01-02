import "server-only";

/**
 * When this request is answered, for a page to hand down as its `now` (relative times must not read a clock of their own).
 * Every page that asks is rendered anew for each request, so it is the same for all of one answer.
 */
export const requestTime = (): number => Date.now();
