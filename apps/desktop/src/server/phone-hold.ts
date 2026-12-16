import "server-only";
import { globalSingleton } from "@/server/singleton";

/**
 * The sites a phone is downloading from by itself. X and the others count requests per sign-in, and the phone uses the
 * same one, so a site is asked from one place at a time while the two can see each other.
 */

/** The phone says it is still at it every 30 s; one that went away stops holding the PC back after this. */
export const PHONE_HOLD_MS = 90_000;

const holds = () => globalSingleton("phone-hold", () => new Map<string, { site: string; until: number }>());

export function holdForPhone(phone: string, site: string, now = Date.now()): void {
  holds().set(phone, { site, until: now + PHONE_HOLD_MS });
}

export function releasePhone(phone: string): void {
  holds().delete(phone);
}

export function hasSite(phone: string, site: string, now = Date.now()): boolean {
  const hold = holds().get(phone);
  return hold !== undefined && hold.site === site && hold.until > now;
}

/** Whether a phone is downloading from this site now. */
export function phoneIsUsing(site: string, now = Date.now()): boolean {
  for (const [phone, hold] of holds()) {
    if (hold.until <= now) holds().delete(phone);
    else if (hold.site === site) return true;
  }
  return false;
}
