import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { galleryItems } from "@grabberx/shared/testing/arbitraries";
import type { GalleryMeta } from "@grabberx/shared/lib/gallery";
import { accountProblemOf, worseProblem } from "@/lib/account-gone";
import { createFrameCap, FRAME_CAP } from "@/lib/frame-cap";
import { applyChanges, changesBetween } from "@/lib/gallery-changes";
import { LIBRARY_COLUMNS, stepLibraryColumns } from "@/lib/library-columns";
import { maskSecrets } from "@/lib/mask";
import { formEncode, mediaUrl } from "@/lib/media-url";
import { parsePostQuery } from "@grabberx/shared/lib/post-query";
import { jumpMatches } from "@/lib/quick-jump";
import { freeAt, limitedBy, MAX_BUDGET, MIN_BUDGET, newBucket, rolled, spent, WINDOW_MS } from "@/lib/request-budget";
import type { Bucket } from "@/lib/request-budget";
import { compareRunIds } from "@/lib/run-order";
import { DIRECT_EVERY_MS, newOnList } from "@/lib/x-list";
import { parseXPostUrl } from "@/lib/x-url";
import { isDue, MAX_PACE_MS, MAX_SCALE, MIN_PACE_MS, opened, paceOf, postingRate, scaleFor, scoreOf } from "@/lib/update-pace";
import { jobSpec } from "@/test/kit";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 5, 1);

describe("requests to a site", () => {
  /** What happens to a site's bucket, with a clock that may be set forward or back between two events. */
  const event = fc.record({
    step: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 0, max: WINDOW_MS }) }, { weight: 1, arbitrary: fc.integer({ min: -40 * DAY, max: 40 * DAY }) }),
    what: fc.oneof(fc.record({ spend: fc.integer({ min: 0, max: 200 }) }), fc.record({ no: fc.integer({ min: 1, max: 3600 }) })),
  });
  const play = (events: { step: number; what: { spend: number } | { no: number } }[]): { bucket: Bucket; now: number } => {
    let now = NOW;
    let bucket = newBucket(now);
    for (const { step, what } of events) {
      now += step;
      bucket = "spend" in what ? spent(bucket, what.spend, now) : limitedBy(bucket, what.no, now);
    }
    return { bucket, now };
  };

  holds("the budget stays in its bounds, whatever the clock does", [fc.array(event)], (events) => {
    const { bucket } = play(events);
    return bucket.budget >= MIN_BUDGET && bucket.budget <= MAX_BUDGET && bucket.used >= 0;
  });

  holds("no site is held for more than a day and a window once that is settled", [fc.array(event), fc.integer({ min: 0, max: 40 * DAY })], (events, back) => {
    const { bucket, now } = play(events);
    const later = now - back;
    const settled = rolled(bucket, later);
    return freeAt(settled, true, later) - later <= DAY + WINDOW_MS || settled === bucket;
  });

  holds("asking again when a site is free finds it free", [fc.array(event)], (events) => {
    const { bucket, now } = play(events);
    const at = freeAt(bucket, true, now);
    return at <= now || freeAt(bucket, true, Math.ceil(at)) <= Math.ceil(at);
  });

  holds("a no lowers the budget once in a window, however many hear it", [fc.array(event), fc.integer({ min: 2, max: 20 })], (events, times) => {
    const { bucket, now } = play(events);
    const once = limitedBy(bucket, 60, now);
    let all = bucket;
    for (let at = 0; at < times; at += 1) all = limitedBy(all, 60, now);
    expect(all).toEqual(once);
  });
});

describe("who is asked first", () => {
  const wanted = fc.double({ min: 0.001, max: 1000, noNaN: true });
  const when = fc.integer({ min: NOW - 400 * DAY, max: NOW + 400 * DAY });

  holds("a check from the future never keeps an account from its turn", [when, wanted, fc.double({ min: 0.25, max: 4, noNaN: true })], (checked, rate, scale) =>
    checked <= NOW || (isDue(checked, rate, scale, NOW) && scoreOf(checked, rate, NOW) === Infinity));
  holds("every account gets its turn within the longest pace", [wanted, fc.double({ min: 0.25, max: 4, noNaN: true })], (rate, scale) => {
    const pace = paceOf(rate, scale);
    return pace >= MIN_PACE_MS && pace <= MAX_PACE_MS && isDue(NOW - MAX_PACE_MS, rate, scale, NOW);
  });
  holds("waiting longer never lowers a place in the line", [wanted, fc.nat(300 * DAY), fc.nat(90 * DAY)], (rate, waited, more) =>
    scoreOf(NOW - waited - more, rate, NOW) >= scoreOf(NOW - waited, rate, NOW));
  holds("the scale keeps to the requests of a day where it can", [fc.array(fc.record({ wanted, cost: fc.constantFrom(1, 2, 3), daily: fc.boolean() }), { maxLength: 60 }), fc.integer({ min: 1, max: 500 })], (accounts, perDay) => {
    const scale = scaleFor(accounts, perDay);
    const needs = accounts.reduce((sum, { wanted: rate, cost, daily }) => sum + cost * Math.max(daily ? 1 : 0, DAY / paceOf(rate, scale)), 0);
    return needs <= perDay * 1.001 || scale === MAX_SCALE;
  });
  holds("a posting rate is a positive number, whatever the times are", [fc.array(when, { minLength: 3, maxLength: 30 }).map((times) => times.sort((a, b) => b - a))], (times) => {
    const rate = postingRate(times, NOW);
    return rate === undefined ? times.filter((time) => time < NOW).length < 3 : Number.isFinite(rate) && rate > 0;
  });
  holds("an account counts as opened once a day", [when, fc.integer({ min: 0, max: 50 })], (at, times) => {
    const once = opened(undefined, at);
    let all = once;
    for (let index = 0; index < times; index += 1) all = opened(all, at);
    expect(all).toEqual(once);
  });
});

describe("an open account page", () => {
  const meta: GalleryMeta = { dimensions: {}, durations: {} };
  const byPath = <T extends { path: string }>(items: readonly T[]) => [...items].sort((a, b) => (a.path < b.path ? -1 : 1));

  holds("the changes sent lead from the list it has to the list there is", [galleryItems(), galleryItems()], (before, after) => {
    const { items, removed } = changesBetween(before, after);
    const next = applyChanges({ token: "a", items: before, meta }, { token: "b", base: "a", items, removed, meta });
    expect(byPath(next!.items)).toEqual(byPath(after));
  });
  holds("nothing changed sends nothing and keeps the list as it is", [galleryItems()], (files) => {
    const { items, removed } = changesBetween(files, files.map((item) => ({ ...item })));
    expect({ items, removed }).toEqual({ items: [], removed: [] });
    return applyChanges({ token: "a", items: files, meta }, { token: "b", base: "a", items, removed, meta })!.items === files;
  });
  holds("changes from another list are refused", [galleryItems(), fc.string(), fc.string()], (files, token, base) =>
    token === base || applyChanges({ token, items: [], meta }, { token: "new", base, items: files, removed: [], meta }) === null);
});

describe("the order of the history", () => {
  const id = fc
    .tuple(fc.integer({ min: 0, max: 2 }), fc.constantFrom("acct", "acct-2", "acct-10", "acct_2", "a", "2", "ACCT"), fc.constantFrom("", "-2", "-10", "-02"))
    .map(([second, folder, again]) => `2026-11-11T14-30-0${second}_${folder}${again}`);

  holds("it is one order: no two different runs are equal, and it never goes in a circle", [id, id, id], (a, b, c) => {
    expect(Math.sign(compareRunIds(a, b))).toBe(-Math.sign(compareRunIds(b, a)) + 0);
    expect(compareRunIds(a, b) === 0).toBe(a === b);
    if (compareRunIds(a, b) <= 0 && compareRunIds(b, c) <= 0) expect(compareRunIds(a, c)).toBeLessThanOrEqual(0);
  }, { runs: 500 });
  holds("a later second comes first, and so does a later run of the same second", [fc.nat(58), fc.integer({ min: 2, max: 300 }), fc.integer({ min: 1, max: 300 })], (second, again, more) => {
    const at = (value: number) => `2026-11-11T14-30-${String(value).padStart(2, "0")}_acct`;
    return compareRunIds(at(second + 1), at(second)) < 0 && compareRunIds(`${at(second)}-${again + more}`, `${at(second)}-${again}`) < 0;
  });
});

describe("the glass's frame cap", () => {
  holds("it draws 58 frames a second or more, and never much more than twice that", [fc.integer({ min: 24, max: 500 }), fc.integer({ min: 0, max: 40 })], (hertz, jitter) => {
    FRAME_CAP.on = true;
    const skip = createFrameCap();
    let last = 0;
    let drawn = 0;
    const refresh = 1000 / hertz;
    for (let at = 1; at <= hertz; at += 1) {
      const now = 1000 + at * refresh + ((at * 7919) % (jitter + 1)) / 200;
      if (skip(now, last)) continue;
      last = now;
      drawn += 1;
    }
    expect(drawn).toBeGreaterThanOrEqual(Math.min(hertz, 57) - 1);
    if (hertz > 125) expect(drawn).toBeLessThanOrEqual(120);
  });
});

describe("addresses and text", () => {
  holds("a query value is written as URLSearchParams writes it", [fc.oneof(fc.string({ unit: "binary" }), fc.string())], (value) => {
    expect(formEncode(value)).toBe(new URLSearchParams({ v: value }).toString().slice(2));
  }, { runs: 500, examples: [["\ud800"], ["a b+c~!'()*"]] });
  holds("a file's address says its account and path back", [fc.string({ unit: "grapheme", minLength: 1 }), fc.string({ unit: "grapheme" }), fc.string({ unit: "grapheme", minLength: 1 })], (account, path, name) => {
    const params = new URL(mediaUrl(account, path, name, 240, "1-2"), "http://127.0.0.1").searchParams;
    expect([params.get("account"), params.get("path"), params.get("thumb"), params.get("v")]).toEqual([account, path === "" ? name : `${path}/${name}`, "240", "1-2"]);
  });

  const secret = fc.stringMatching(/^[A-Za-z0-9]{12,40}$/).map((text) => `S3${text}`);
  const line = fc.oneof(
    secret.map((value) => ({ value, text: `[debug] auth_token=${value}; ct0=${value}` })),
    secret.map((value) => ({ value, text: `'Cookie': 'auth_token=${value}; lang=en', 'Accept': '*/*'` })),
    secret.map((value) => ({ value, text: `Authorization: Bearer ${value}` })),
    secret.map((value) => ({ value, text: `proxy http://user:p@${value}@10.0.0.1:8080/path?at=a@b failed` })),
    secret.map((value) => ({ value, text: `Set-Cookie: sessionid=${value}` })),
  );
  holds("no secret stays readable in a log line, and masking twice changes nothing", [fc.string(), line], (before, { value, text }) => {
    const masked = maskSecrets(`${before} ${text}`);
    return !masked.includes(value) && maskSecrets(masked) === masked;
  });
  holds("an address without a sign-in is left as it is", [fc.webUrl({ withQueryParameters: true })], (url) => /[:=](?:.*)(auth_token|ct0|sessionid|csrftoken|cookie|authorization)/i.test(url) || maskSecrets(url) === url);

  const handle = fc.stringMatching(/^[A-Za-z0-9_]{1,15}$/).filter((name) => name.toLowerCase() !== "i");
  holds("a post's address is read back from its parts, and nothing else of the address is kept", [handle, fc.stringMatching(/^[1-9]\d{4,18}$/), fc.constantFrom("x.com", "twitter.com", "www.x.com", "mobile.twitter.com"), fc.constantFrom("", "/photo/1", "?s=20&t=abc", "/")], (name, postId, host, end) => {
    expect(parseXPostUrl(` https://${host}/${name}/status/${postId}${end}`)).toEqual({ handle: name, postId, canonicalUrl: `https://x.com/${name}/status/${postId}` });
  });
  holds("another host is never X, whatever X's name is doing in it", [fc.constantFrom("x.com.evil.example", "evilx.com", "x.com@evil.example", "evil.example/x.com", "x.com:8080", "user@x.com"), handle], (host, name) =>
    parseXPostUrl(`https://${host}/${name}/status/12345`) === null);
});

describe("the post search", () => {
  const word = fc.stringMatching(/^[b-z]{4,9}$/).filter((text) => parsePostQuery(text).words.length === 1);
  const year = fc.integer({ min: 1900, max: 2099 });
  holds("a day lies in its month, and the month in its year", [year, fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 })], (y, m, d) => {
    const [inYear, inMonth, inDay] = [`${y}`, `${y}-${m}`, `${y}-${m}-${d}`].map(parsePostQuery) as [ReturnType<typeof parsePostQuery>, ReturnType<typeof parsePostQuery>, ReturnType<typeof parsePostQuery>];
    return inYear.from! <= inMonth.from! && inMonth.from! <= inDay.from! && inDay.from! < inDay.to! && inDay.to! <= inMonth.to! && inMonth.to! <= inYear.to!;
  });
  holds("the order of the words and dates makes no difference to the days", [fc.array(word, { maxLength: 3 }), year, year], (words, a, b) => {
    const [from, to] = [Math.min(a, b), Math.max(a, b)];
    const query = parsePostQuery([...words, `${from}..${to}`].join(" "));
    const turned = parsePostQuery([`${from}..${to}`, ...words].join(" "));
    expect(turned).toEqual(query);
    expect(query.words).toEqual(words);
  });
  holds("what is in quotes is always a word", [fc.constantFrom("2025", "march 2025", "2025-03-14", "may", "a..b")], (text) => {
    expect(parsePostQuery(`"${text}"`)).toEqual({ words: [text] });
  });
  holds("any text gives an answer", [fc.string({ unit: "binary" })], (text) => {
    parsePostQuery(text);
  });
});

holds("Ctrl+K finds every name with what was typed in it and no other, and first those that begin with it", [fc.uniqueArray(fc.stringMatching(/^[abAB_.]{1,8}$/), { maxLength: 40 }), fc.stringMatching(/^[abAB_ ]{0,3}$/)], (names, query) => {
  const wanted = query.trim().toLowerCase();
  const found = jumpMatches(names.map((name) => ({ name, detail: "X", href: name })), query).map(({ name }) => name);
  const first = found.map((name) => name.toLowerCase().startsWith(wanted));
  return [...found].sort().join() === names.filter((name) => name.toLowerCase().includes(wanted)).sort().join() && first.lastIndexOf(true) < (first.includes(false) ? first.indexOf(false) : first.length);
});

describe("the Library's columns", () => {
  holds("a zoom step goes the way it was asked, or stays", [fc.constantFrom(...LIBRARY_COLUMNS), fc.integer({ min: 1, max: 20 }), fc.constantFrom(-1 as const, 1 as const)], (current, shown, direction) => {
    const next = stepLibraryColumns(current, shown, direction);
    const across = (columns: string) => (columns === "auto" ? shown : Number(columns));
    return next === current || Math.sign(across(next) - across(current)) === direction;
  });
});

describe("what an X List may answer for an account", () => {
  const file = fc.record({ author: fc.constantFrom("alice", "bob"), id: fc.integer({ min: 1, max: 40 }).map(BigInt), video: fc.boolean() });
  const question = fc.record({ cutoff: fc.integer({ min: 1, max: 40 }), covered: fc.integer({ min: 0, max: 20 }), checked: fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined }), direct: fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined }) });
  holds("it says nothing is new only of a member it covers, asked itself within the week", [fc.array(file), fc.subarray(["alice", "bob"]), question], (files, members, { cutoff, covered, checked, direct }) => {
    const now = NOW;
    const ago = (days: number | undefined) => (days === undefined ? undefined : now - days * DAY);
    const spec = jobSpec({}, { sincePostId: String(cutoff), replies: true });
    spec.account = "Alice";
    const answer = newOnList({ files, members: new Set(members), coveredSince: ago(covered)! }, { spec, checkedAt: ago(checked), directAt: ago(direct) }, now);
    const fresh = files.filter(({ author, id }) => author === "alice" && id > BigInt(cutoff)).length;
    if (!members.includes("alice")) return answer === null;
    if (fresh > 0) return answer === fresh;
    if (answer === 0) return checked !== undefined && covered >= checked && direct !== undefined && direct * DAY < DIRECT_EVERY_MS;
    return answer === null;
  });
});

describe("an account that is gone", () => {
  const spec = { site: "x" as const, account: "alice" };
  holds("a problem of the user's own sign-in never blames the account", [fc.constantFrom("NotFoundError: Suspended User", "account has been suspended", "HttpError: '410 Gone'", ""), fc.constantFrom("AuthorizationError", "AuthenticationError", "AuthRequired")], (text, own) =>
    accountProblemOf(`[twitter][error] ${own}: ${text}`, spec) === null);
  holds("the worst that was said stays, in whatever order it was said", [fc.shuffledSubarray(["private", "missing", "suspended"] as const, { minLength: 1 })], (said) => {
    const forward = said.reduce<ReturnType<typeof worseProblem> | undefined>(worseProblem, undefined);
    expect([...said].reverse().reduce<ReturnType<typeof worseProblem> | undefined>(worseProblem, undefined)).toBe(forward);
  });
});
