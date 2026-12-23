import { describe, expect, it } from "vitest";
import { accountProblemOf, isAccountGoneLine, worseProblem } from "@/lib/account-gone";

const x = { site: "x", account: "someone" } as const;
const other = { site: "url", account: "https://example.com/u/someone" } as const;

describe("isAccountGoneLine", () => {
  it("counts a missing page only on an unknown site, and keeps the problem that says most", () => {
    const line = "[generic][error] HttpError: '404 Not Found' for 'https://example.com/u/someone'";
    expect(isAccountGoneLine(line, other)).toBe(true);
    expect(isAccountGoneLine(line, x)).toBe(false);

    expect(worseProblem(undefined, "private")).toBe("private");
    expect(worseProblem("private", "missing")).toBe("missing");
    expect(worseProblem("suspended", "missing")).toBe("suspended");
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
});
