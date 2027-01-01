import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { smoothTroubleLine } from "./smooth-trouble";

const engine = fc.constantFrom("svpflow", "lsfg", "rife4");

holds("a method that gave up is said of that method only", [engine, engine], (broke, chosen) => {
  const line = smoothTroubleLine(`${broke} failed`, chosen, "RIFE");
  if (broke === chosen) expect(line).toContain("the video plays as it is");
  else expect(line).toBeNull();
  expect(smoothTroubleLine(null, chosen, "RIFE")).toBeNull();
});
