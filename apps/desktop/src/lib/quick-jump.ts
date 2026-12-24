export interface JumpTarget {
  name: string;
  /** An account's folder, which can have another name and is found by that too. */
  folder?: string;
  /** Its site, or that it is an album. */
  detail: string;
  href: string;
}

/** Opens the field from somewhere else than the keyboard. */
export const QUICK_JUMP_EVENT = "gather-quick-jump";

const SHOWN = 50;

function rankOf(typed: string, needle: string): number {
  const name = typed.toLowerCase();
  const at = name.indexOf(needle);
  if (at < 0) return Infinity;
  return at === 0 ? 0 : name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(needle)) ? 1 : 2;
}

/** Names that start with what was typed come first, then those with a word that does, then the rest. The given order holds within each. */
export function jumpMatches(targets: readonly JumpTarget[], query: string): JumpTarget[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return targets.slice(0, SHOWN);
  const ranks: JumpTarget[][] = [[], [], []];
  for (const target of targets) {
    const rank = Math.min(rankOf(target.name, needle), rankOf(target.folder ?? "", needle));
    ranks[rank]?.push(target);
  }
  return ranks.flat().slice(0, SHOWN);
}
