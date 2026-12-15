import { describe, expect, it } from "vitest";
import { accountProblemOf, isAccountGoneLine, worseProblem } from "@/lib/account-gone";

const x = { site: "x", account: "someone" } as const;
const other = { site: "url", account: "https://example.com/u/someone" } as const;

describe("isAccountGoneLine", () => {
  it.each([
    "[twitter][error] NotFoundError: Requested user could not be found",
    "[reddit][error] NotFoundError: Suspended User",
    "[bluesky][error] API request failed ('InvalidRequest: Profile not found')",
    "[bluesky][error] API request failed ('AccountTakedown: Account has been suspended')",
    "[kemono][error] HttpError: '410 Gone' for 'https://example.com/u/someone'",
  ])("takes %s as gone", (line) => {
    expect(isAccountGoneLine(line, x)).toBe(true);
  });

  it.each([
    "[twitter][error] NotFoundError: Requested post could not be found",
    "[instagram][error] NotFoundError: Requested story could not be found",
    "[twitter][error] AuthorizationError: someone's Tweets are protected",
    "[twitter][error] HttpError: '404 Not Found' for 'https://x.com/i/api/graphql/abc/UserMedia'",
    "[downloader.http][error] '404 Not Found' for 'https://pbs.twimg.com/media/a.jpg'",
    "[download][error] Failed to download 1_1.jpg",
    "[twitter][error] Your account has been suspended",
  ])("leaves %s alone", (line) => {
    expect(isAccountGoneLine(line, x)).toBe(false);
  });

  it("counts a missing page only on an unknown site", () => {
    const line = "[generic][error] HttpError: '404 Not Found' for 'https://example.com/u/someone'";
    expect(isAccountGoneLine(line, other)).toBe(true);
    expect(isAccountGoneLine(line, x)).toBe(false);
  });
});

describe("accountProblemOf", () => {
  it.each([
    ["[twitter][error] AuthorizationError: someone's Tweets are protected", "private"],
    ["[instagram][warning] someone's posts are private", "private"],
    ["[twitter][error] NotFoundError: Requested user could not be found", "missing"],
    ["[bluesky][error] API request failed ('InvalidRequest: Unable to resolve handle')", "missing"],
    ["[reddit][error] NotFoundError: Suspended User", "suspended"],
    ["[bluesky][error] API request failed ('AccountTakedown: Account has been suspended')", "suspended"],
    ["[twitter][error] NotFoundError: The account was deactivated", "suspended"],
    ["[kemono][error] HttpError: '410 Gone' for 'https://example.com/u/someone'", "suspended"],
  ])("reads %s as %s", (line, problem) => {
    expect(accountProblemOf(line, x)).toBe(problem);
  });

  it.each([
    "[twitter][error] NotFoundError: Requested post could not be found",
    "[twitter][error] Your account has been suspended",
    "[twitter][error] AuthorizationError: Login required",
    "[download][error] Failed to download 1_1.jpg",
  ])("says nothing about %s", (line) => {
    expect(accountProblemOf(line, x)).toBeNull();
  });

  it("keeps the problem that says most", () => {
    expect(worseProblem(undefined, "private")).toBe("private");
    expect(worseProblem("private", "missing")).toBe("missing");
    expect(worseProblem("suspended", "missing")).toBe("suspended");
  });
});
