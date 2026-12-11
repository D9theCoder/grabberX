import { describe, expect, it } from "vitest";
import { readPage } from "./page-data";

// Rows as the PC's pages send them: module references, hints, markup, then the component with its data.
const page = (...rows: string[]) =>
  [
    '1:"$Sreact.fragment"',
    '5:I[1844,["$2","$3"],"$4"]',
    ':HL["/_next/static/chunks/a.css","style"]',
    '0:{"t":["$","html",null,{"lang":"en","children":"$L13"}]}',
    ...rows,
    "",
  ].join("\n");

describe("readPage", () => {
  it("finds the component's data among the page's rows", () => {
    const text = page('13:["$","$L21",null,{"runs":[{"id":"a","progress":{"etaSeconds":"$undefined","done":true}}],"total":1,"now":5}]');
    expect(readPage(text, ["runs", "total", "now"])).toEqual({
      kind: "found",
      props: { runs: [{ id: "a", progress: { etaSeconds: undefined, done: true } }], total: 1, now: 5 },
    });
  });

  it("undoes escaped dollar signs and follows references", () => {
    const text = page('13:["$","$L21",null,{"log":["$$ cost","$22"],"settings":[],"run":{"account":"a"},"again":"$13:3:run"}]', '22:"second"');
    const result = readPage(text, ["run", "settings", "log", "again"]);
    expect(result.kind === "found" && result.props).toMatchObject({ log: ["$ cost", "second"], again: { account: "a" } });
  });

  it("reads a long string by its length in bytes, newlines and all", () => {
    const long = "é ✓ 😀\nsecond line";
    const bytes = new TextEncoder().encode(long).length.toString(16);
    const text = `22:T${bytes},${long}13:["$","$L21",null,{"log":["$22"],"settings":[],"run":{}}]\n`;
    const result = readPage(text, ["run", "settings", "log"]);
    expect(result.kind === "found" && (result.props as { log: string[] }).log).toEqual([long]);
  });

  it("says when the page isn't there", () => {
    expect(readPage(page('14:E{"digest":"NEXT_HTTP_ERROR_FALLBACK;404"}'), ["run"])).toEqual({ kind: "missing" });
  });

  it("says when there is nothing it can read", () => {
    expect(readPage("<!doctype html><title>grabberX</title>", ["run"])).toEqual({ kind: "unreadable" });
    expect(readPage("", ["run"])).toEqual({ kind: "unreadable" });
  });
});
