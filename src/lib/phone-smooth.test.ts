import { describe, expect, it } from "vitest";
import { DEFAULT_PHONE_SPEED_LIMIT, phoneSmoothSchema, phoneSpeedLimit } from "@/lib/phone-smooth";

const ASK = { account: "a", path: "Video/1_1.mp4", method: "search", target: "120", match: "1", screen: "144" };

describe("the phone's slow motion limit", () => {
  it("is what the phone set, up to what the PC makes for itself", () => {
    expect(phoneSpeedLimit(phoneSmoothSchema.parse({ ...ASK, limit: String(DEFAULT_PHONE_SPEED_LIMIT) }))).toBe(480);
    expect(phoneSpeedLimit({ limit: "999" })).toBe(600);
  });

  it("stays at 240 for a phone app without the setting", () => {
    expect(phoneSpeedLimit(phoneSmoothSchema.parse(ASK))).toBe(240);
  });
});
