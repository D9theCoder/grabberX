import { describe, expect, it } from "vitest";
import { healthOf } from "./account-health";

const counts = { saved: 0, skipped: 0, failed: 0 };

describe("healthOf", () => {
  it("reads why a run failed, also an older one's, and says nothing for a clean one", () => {
    expect(healthOf(undefined)).toBeNull();
    expect(healthOf({ status: "done", counts })).toBeNull();
    expect(healthOf({ status: "stopped", counts })).toBeNull();

    expect(healthOf({ status: "failed", errorKind: "notFound", counts })).toBe("missing");
    expect(healthOf({ status: "failed", errorKind: "auth", counts })).toBe("signIn");
    expect(healthOf({ status: "failed", errorKind: "rateLimit", counts })).toBe("limited");
    expect(healthOf({ status: "failed", errorKind: "diskFull", counts })).toBe("failed");
    expect(healthOf({ status: "failed", counts })).toBe("failed");

    expect(healthOf({ status: "done", counts: { ...counts, saved: 3, failed: 1 } })).toBe("failed");
  });
});
