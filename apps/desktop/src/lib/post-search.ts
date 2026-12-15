import type { FavoriteGroup } from "@grabberx/shared/lib/gallery";

/** More than anyone scrolls through; narrowing the search is faster. */
export const MAX_FOUND = 500;

export interface PostSearch {
  groups: FavoriteGroup[];
  /** The posts found, and those of them that are favorites, as account and post key. */
  ids: string[];
  favorites: string[];
  posts: number;
  /** There were more than `MAX_FOUND`; the newest are shown. */
  cut: boolean;
  /** Captions are still being read for the first time, so a later look may find more. */
  reading: boolean;
  /** No saved post has a caption, so words can't find any. */
  noCaptions: boolean;
}

/** What was typed into the post search: words of the caption, and a time the post was made in. Pure. */
export interface PostQuery {
  /** Lower case; every one has to be in the caption. */
  words: string[];
  /** Local times, from the start of the first day up to the start of the day after the last. */
  from?: number;
  to?: number;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const monthOf = (word: string) => (word.length < 3 ? -1 : MONTHS.findIndex((month) => month === word || (word.length === 3 && month.startsWith(word))));
const yearOf = (word: string | undefined) => (word && /^(?:19|20)\d{2}$/.test(word) ? Number(word) : null);

/** "2025", "2025-03" and "2025-03-14" as the days they cover, or null. */
function daysOf(word: string): [number, number] | null {
  const match = /^((?:19|20)\d{2})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(word);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), match[2] && Number(match[2]) - 1, match[3] && Number(match[3])];
  if (month === undefined || month === "") return [+new Date(year, 0, 1), +new Date(year + 1, 0, 1)];
  if (month < 0 || month > 11) return null;
  if (day === undefined || day === "") return [+new Date(year, month, 1), +new Date(year, month + 1, 1)];
  const date = new Date(year, month, day);
  return date.getMonth() === month && date.getDate() === day ? [+date, +new Date(year, month, day + 1)] : null;
}

/**
 * A year, month or day narrows by date, also as "march 2025", and two joined by ".." are a span. In quotes it is a
 * word of the caption like any other. A month without a year is a word: "may" is one too often.
 */
export function parsePostQuery(raw: string): PostQuery {
  const query: PostQuery = { words: [] };
  const tokens = [...raw.matchAll(/"([^"]+)"|(\S+)/g)].map((match) => ({ text: (match[1] ?? match[2]!).toLowerCase(), quoted: match[1] !== undefined }));
  const within = ([from, to]: [number, number]) => {
    query.from = Math.max(query.from ?? from, from);
    query.to = Math.min(query.to ?? to, to);
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const { text, quoted } = tokens[index]!;
    const month = quoted ? -1 : monthOf(text);
    const next = tokens[index + 1];
    const year = next && !next.quoted ? yearOf(next.text) : null;
    if (month >= 0 && year !== null) {
      within([+new Date(year, month, 1), +new Date(year, month + 1, 1)]);
      index += 1;
      continue;
    }
    const [start, end] = quoted ? [null, null] : text.split("..").length === 2 ? text.split("..").map(daysOf) : [daysOf(text), daysOf(text)];
    if (start && end) within([start[0], end[1]]);
    else query.words.push(text);
  }
  return query;
}

export const isEmptyQuery = ({ words, from }: PostQuery): boolean => words.length === 0 && from === undefined;
