import { describe, expect, it } from "vitest";
import { phoneActionSchema } from "./mobile-actions";

const account = "someaccount";
describe("account.update", () => {
  it("takes an optional limit and refuses a bad one", () => {
    expect(phoneActionSchema.safeParse({ action: "account.update", account }).success).toBe(true);
    expect(phoneActionSchema.safeParse({ action: "account.update", account, limit: { kind: "newest", files: 10 } }).success).toBe(true);
    expect(phoneActionSchema.safeParse({ action: "account.update", account, limit: { kind: "between", from: "2026-01-01", to: "2026-06-30" } }).success).toBe(true);
    expect(phoneActionSchema.safeParse({ action: "account.update", account, limit: { kind: "newest", files: 0 } }).success).toBe(false);
    expect(phoneActionSchema.safeParse({ action: "account.update", account, limit: { kind: "between" } }).success).toBe(false);
    expect(phoneActionSchema.safeParse({ action: "account.update", account, limit: { kind: "since", from: "yesterday" } }).success).toBe(false);
  });
});
