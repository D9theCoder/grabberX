import { describe, expect, it } from "vitest";
import { accountInLine, canAskById, findsById, hasAccountId, identityStep, isTakenLine, learnAccount, stepById } from "./account-id";
import { buildCommand } from "./command";
import { classifyError, parseLine } from "./parse-line";
import { parseJobSpec } from "./spec-schema";
import { createDefaultSpec, SITE_IDS } from "./spec";
import type { JobSpec, SiteId } from "./spec";

const settings = { mediaRoot: "D:/media", cookies: { browser: "none" as const } };
const spec = (site: SiteId, account: string, over: Partial<JobSpec> = {}): JobSpec => ({ ...createDefaultSpec({ defaultMedia: "all", ...settings }), site, account, ...over });
const stepsOf = (of: JobSpec) => buildCommand(of, settings).map((step) => identityStep(step, of));
const filterOf = (argv: string[]) => argv[argv.indexOf("--post-filter") + 1]!;

describe("the look at whose posts these are", () => {
  it("goes into every step of a whole account, before the point an update stops at", () => {
    const [step] = stepsOf(spec("x", "Alice", { accountId: "42", advanced: { ...spec("x", "a").advanced, sincePostId: "1990000000000000001" } }));
    const filter = filterOf(step!.argv);
    expect(step!.argv.filter((arg) => arg === "--post-filter")).toHaveLength(1);
    expect(step!.argv.at(-1)).toBe("https://x.com/Alice/media");
    expect(filter).toContain("'alice'");
    expect(filter).toContain("who != '42'");
    expect(filter.endsWith(" and (int(retweet_id or tweet_id) > 1990000000000000001 or abort())")).toBe(true);
    for (const { argv } of stepsOf(spec("instagram", "nora", { content: ["stories", "posts", "highlights"] }))) {
      expect(filterOf(argv)).toContain("owner_id");
      expect(filterOf(argv)).not.toContain("error(");
    }
  });

  it("goes to every worker, and stays out of one post, a pasted page and the command a run shows", () => {
    const parallel = spec("tiktok", "olga", { advanced: { ...spec("x", "a").advanced, parallel: 2 } });
    expect(stepsOf(parallel)[0]!.workers!.every((argv) => argv.includes("--post-filter"))).toBe(true);
    for (const other of [spec("x", "alice", { postId: "123" }), spec("url", "https://example.com/a"), spec("pixiv", "123")]) {
      expect(stepsOf(other)).toEqual(buildCommand(other, settings));
    }
    expect(JSON.stringify(buildCommand(parallel, settings))).not.toContain("gx_who");
  });

  it("says which sites have a number, and which find an account by it", () => {
    const named = SITE_IDS.filter((site) => site !== "url");
    expect(named.filter(hasAccountId)).toEqual(["x", "instagram", "tiktok", "bluesky", "reddit"]);
    expect(named.filter(findsById)).toEqual(["x", "instagram", "bluesky"]);
  });
});

describe("an account with a new username", () => {
  it("is asked for by its number, in every address of it", () => {
    const old = spec("instagram", "old.name", { accountId: "77", content: ["stories", "posts", "highlights"] });
    expect(canAskById(old)).toBe(true);
    expect(buildCommand(old, settings).map((step) => stepById(step, old).argv.at(-1))).toEqual([
      "https://www.instagram.com/stories/id:77/",
      "https://www.instagram.com/id:77/",
      "https://www.instagram.com/id:77/highlights/",
    ]);
    const sky = spec("bluesky", "a.bsky.social", { accountId: "did:plc:abc" });
    expect(stepById(buildCommand(sky, settings)[0]!, sky).argv.at(-1)).toBe("https://bsky.app/profile/did:plc:abc");
    // The username can be a word of the address itself.
    const media = spec("x", "media", { accountId: "5" });
    expect(stepById(buildCommand(media, settings)[0]!, media).argv.at(-1)).toMatch(/^https:\/\/x\.com\/id:5\//);
    for (const no of [spec("x", "a"), spec("tiktok", "a", { accountId: "1" }), spec("x", "a", { accountId: "1", postId: "2" })]) expect(canAskById(no)).toBe(false);
  });

  it("is learned from what gallery-dl printed, only for the account that was asked for", () => {
    const line = "[grabberX][info] Account 42 is @Alice";
    expect(accountInLine(line)).toEqual({ id: "42", name: "Alice" });
    expect(parseLine("stderr", line)).toMatchObject({ t: "log", level: "info" });
    for (const other of ["[x][info] Account 42 is @Alice", "[grabberX][info] Account 4'2 is @a", "[grabberX][info] Account 42 is @a b"]) expect(accountInLine(other)).toBeNull();

    const fresh = spec("x", "alice");
    expect(learnAccount(fresh, { id: "42", name: "Alice" }, "alice")).toEqual({ ...fresh, accountId: "42" });
    // A post made together with someone else, or a stranger's.
    expect(learnAccount(fresh, { id: "9", name: "bob" }, "alice")).toBe(fresh);
    const known = { ...fresh, accountId: "42" };
    expect(learnAccount(known, { id: "9", name: "alice" }, "alice")).toBe(known);
    expect(learnAccount(known, { id: "42", name: "alice_new" }, "alice")).toEqual({ ...known, account: "alice_new", folder: "alice" });
    expect(parseJobSpec({ ...known, account: "alice_new", folder: "alice" }).ok).toBe(true);
    expect(parseJobSpec({ ...known, accountId: "4'2" }).ok).toBe(false);
  });

  it("knows the line that says the username is someone else's", () => {
    const line = "[twitter][error] @alice is another account now: this album is of number 42, not 9";
    expect(isTakenLine(line)).toBe(true);
    expect(classifyError(line)).toBe("otherAccount");
  });
});
