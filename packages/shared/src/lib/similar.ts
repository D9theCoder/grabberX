import { z } from "zod";
import { formatCount } from "./format";

/** How far the PC is with looking at every picture, which "More like this" goes by. */
export const similarProgressSchema = z.object({ running: z.boolean(), done: z.number().int().min(0), total: z.number().int().min(0) });
export type SimilarProgress = z.infer<typeof similarProgressSchema>;

export const similarSchema = z.object({
  /** Most alike first. */
  files: z.array(z.object({ account: z.string(), path: z.string() })),
  progress: similarProgressSchema,
  /** Why there is no answer at all. */
  problem: z.enum(["missing", "unreadable"]).optional(),
});
export type SimilarAnswer = z.infer<typeof similarSchema>;

export const SIMILAR_PROBLEMS: Record<NonNullable<SimilarAnswer["problem"]>, string> = {
  missing: "This copy of grabberX doesn't have the part that compares pictures.",
  unreadable: "This picture couldn't be read, so nothing can be compared with it.",
};

export function similarText(found: number, { running, done, total }: SimilarProgress): string {
  const files = `${formatCount(found)} ${found === 1 ? "file" : "files"}, most alike first`;
  if (!running) return found === 0 ? "Nothing looks like it." : `${files}.`;
  const at = total === 0 ? "Looking for new pictures" : `Looked at ${formatCount(done)} of ${formatCount(total)} new pictures`;
  return found === 0 ? `${at}…` : `${files}. ${at}…`;
}

/** How alike two looks are, from -1 to 1. Each is 127 times a direction of length 1. */
export function alike(a: Int8Array, b: Int8Array, at = 0): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += a[index]! * b[at + index]!;
  return sum / (127 * 127);
}

/** The places of the looks most like `look`, best first, none under `least`. `all` holds them one after another. */
export function mostAlike(look: Int8Array, all: Int8Array, { most, least, skip = () => false }: { most: number; least: number; skip?: (index: number) => boolean }): { index: number; score: number }[] {
  const found: { index: number; score: number }[] = [];
  for (let index = 0; index * look.length < all.length; index += 1) {
    const score = alike(look, all, index * look.length);
    if (score < least || skip(index)) continue;
    if (found.length === most && score <= found.at(-1)!.score) continue;
    let place = found.length;
    while (place > 0 && found[place - 1]!.score < score) place -= 1;
    found.splice(place, 0, { index, score });
    if (found.length > most) found.pop();
  }
  return found;
}
