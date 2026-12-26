import { fc, holds } from "@grabberx/shared/testing/property";
import { describe, expect } from "vitest";
import { parseUpdateWith, UPDATE_WITH, updatesHere } from "./update-with";

const choice = fc.constantFrom(...UPDATE_WITH.map(({ value }) => value));

describe("which device updates accounts", () => {
  holds("the one that was chosen, whether the PC is there or not, and Automatic asks the phone only while it is not", [choice, fc.boolean(), fc.boolean()], (chosen, away, able) => {
    const here = updatesHere(chosen, { away, able });
    if (!able || chosen === "pc") expect(here).toBe(false);
    else expect(here).toBe(chosen === "phone" || away);
  });

  holds("a choice comes back as it was saved, and anything else is Automatic", [choice, fc.anything()], (chosen, other) => {
    expect(parseUpdateWith(chosen)).toBe(chosen);
    if (!UPDATE_WITH.some(({ value }) => value === other)) expect(parseUpdateWith(other)).toBe("auto");
  });
});
