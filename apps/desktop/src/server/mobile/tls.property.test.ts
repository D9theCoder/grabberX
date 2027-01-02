import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { ensureMobileTls } from "@/server/mobile/tls";
import { fileSandbox } from "@/test/kit";

const box = fileSandbox();
beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const damage = fc.oneof(
  fc.record({ cut: fc.double({ min: 0, max: 0.99, noNaN: true }) }),
  fc.record({ text: fc.constantFrom("", "{}", "null", "[]", '{"version":2}', '{"version":2,"keyPem":"x","certPem":"y"}') }),
);
const apply = (how: { cut: number } | { text: string }, whole: string) => ("cut" in how ? whole.slice(0, Math.floor(whole.length * how.cut)) : how.text);

holds("paired phones go on trusting this PC after its file was damaged, and no damaged file is ever lost", [damage, fc.boolean()], async (how, both) => {
  const file = join(box.home, "mobile-ca.json");
  for (const name of await readdir(box.home)) if (name.startsWith("mobile-ca")) await rm(join(box.home, name));
  const { caPin } = await ensureMobileTls([]);
  const broken = apply(how, await readFile(file, "utf8"));
  await writeFile(file, broken);
  if (both) await writeFile(`${file}.bak`, broken);
  const after = (await ensureMobileTls([])).caPin;
  expect(after === caPin).toBe(!both);
  const aside = (await readdir(box.home)).filter((name) => name.includes(".damaged-"));
  expect(await Promise.all(aside.map((name) => readFile(join(box.home, name), "utf8")))).toEqual([broken]);
  expect((await ensureMobileTls([])).caPin).toBe(after);
}, { runs: 25 });
