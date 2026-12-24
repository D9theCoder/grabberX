import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { jumpMatches } from "./quick-jump";

const name = fc.stringMatching(/^[a-z]{1,6}(_[a-z]{1,6})?$/);
const target = fc.record({ name, folder: name, detail: fc.constant("X"), href: name }, { requiredKeys: ["name", "detail", "href"] });

holds("the jump field finds an account by its name and by its folder, and nothing else, with names that start so first", [fc.array(target, { maxLength: 12 }), fc.stringMatching(/^[a-z]{1,3}$/)], (targets, typed) => {
  const found = jumpMatches(targets, typed);
  expect(new Set(found)).toEqual(new Set(targets.filter(({ name: shown, folder = "" }) => shown.includes(typed) || folder.includes(typed))));
  const starts = found.map(({ name: shown, folder = "" }) => shown.startsWith(typed) || folder.startsWith(typed));
  expect(starts).toEqual([...starts].sort((a, b) => Number(b) - Number(a)));
});
