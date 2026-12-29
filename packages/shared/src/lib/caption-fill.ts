import { z } from "zod";
import { formatCount } from "./format";

/** Where **Get captions** is: it asks the sites for the captions of posts that were downloaded before captions were saved. */
export const captionFillSchema = z.object({
  running: z.boolean(),
  /** Accounts that were never asked for all of their captions. */
  left: z.number().int().min(0),
  /** Of this time's accounts, how many are over, and how many of those couldn't be read to the end. */
  done: z.number().int().min(0),
  total: z.number().int().min(0),
  failed: z.number().int().min(0),
  account: z.string().optional(),
  /** What it waits for: a site that limits requests, with a time, or downloads that go first. */
  waiting: z.string().optional(),
  stopped: z.boolean().optional(),
});
export type CaptionFill = z.infer<typeof captionFillSchema>;

const accounts = (count: number) => `${formatCount(count)} ${count === 1 ? "account" : "accounts"}`;

/** The line under **Captions of older posts**, on both apps. */
export function captionFillText({ running, left, done, total, failed, account, waiting, stopped }: CaptionFill): string {
  if (running) {
    const at = total === 0 ? "Looking at your accounts…" : `${formatCount(done)} of ${accounts(total)} read.`;
    return waiting ? `${at} ${waiting}` : account ? `${at} Reading ${account}…` : at;
  }
  if (stopped) return `Stopped. ${accounts(left)} left.`;
  if (failed > 0) return `${accounts(failed)} couldn't be read to the end. The others are done.`;
  if (left === 0) return total > 0 ? "Done. Every account was read." : "Every account was read.";
  return `${accounts(left)} to read. It downloads no files, but a big account takes a while.`;
}
