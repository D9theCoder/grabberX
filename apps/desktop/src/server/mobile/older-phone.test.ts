import { expect, it } from "vitest";
import { parseJobSpec } from "@grabberx/shared/lib/spec-schema";
import { choiceOf } from "@grabberx/shared/lib/stories";
import type { JobSpec } from "@grabberx/shared/lib/spec";
import { forOlderPhone } from "@/server/mobile/older-phone";
import { jobSpec } from "@/test/kit";

it("an update by a phone from before stories doesn't undo the choice of them", () => {
  const spec = jobSpec({ site: "instagram", content: ["stories", "posts"] });
  const told = forOlderPhone({ spec }) as { spec: JobSpec };
  expect(told.spec.content).toBeUndefined();
  const back = parseJobSpec(told.spec);
  expect(back.ok && choiceOf(back.data)).toEqual(["stories", "posts"]);
  expect(forOlderPhone(jobSpec({ site: "instagram" }))).toEqual(jobSpec({ site: "instagram" }));
});
