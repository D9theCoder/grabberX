import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { smoothTroubleLine } from "./smooth-trouble";

const engine = fc.constantFrom("svpflow", "lsfg", "rife4");

holds("a method that gave up is said of that method only, whatever the reason", [engine, engine, fc.constantFrom("heavy", "hot", "failed")], (broke, chosen, why) => {
  const line = smoothTroubleLine(`${broke} ${why}`, chosen, "RIFE");
  if (broke === chosen) expect(line).toContain("the video plays as it is");
  else expect(line).toBeNull();
  expect(smoothTroubleLine(null, chosen, "RIFE")).toBeNull();
});
