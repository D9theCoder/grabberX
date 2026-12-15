import { describe, expect, it } from "vitest";
import { healthOf } from "./account-health";

const counts = { saved: 0, skipped: 0, failed: 0 };

describe("healthOf", () => {
  it("says nothing without a run, or for a clean one", () => {
    expect(healthOf(undefined)).toBeNull();
    expect(healthOf({ status: "done", counts })).toBeNull();
    expect(healthOf({ status: "stopped", counts })).toBeNull();
  });

  it("puts what the run learned about the account first", () => {
    expect(healthOf({ status: "failed", errorKind: "auth", accountProblem: "private", counts })).toBe("private");
    expect(healthOf({ status: "done", accountProblem: "private", counts })).toBe("private");
    expect(healthOf({ status: "failed", errorKind: "notFound", accountProblem: "suspended", counts })).toBe("suspended");
  });

  it("reads older runs from why they failed", () => {
    expect(healthOf({ status: "failed", errorKind: "notFound", counts })).toBe("missing");
    expect(healthOf({ status: "failed", errorKind: "auth", counts })).toBe("signIn");
    expect(healthOf({ status: "failed", errorKind: "rateLimit", counts })).toBe("limited");
    expect(healthOf({ status: "failed", errorKind: "diskFull", counts })).toBe("failed");
    expect(healthOf({ status: "failed", counts })).toBe("failed");
  });

  it("doesn't take a missing post for a missing account", () => {
    expect(healthOf({ status: "failed", errorKind: "notFound", counts }, false)).toBe("failed");
  });

  it("counts a finished run with failed files as failed", () => {
    expect(healthOf({ status: "done", counts: { ...counts, saved: 3, failed: 1 } })).toBe("failed");
  });
});
