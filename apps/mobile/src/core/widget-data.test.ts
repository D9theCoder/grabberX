import { describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { newest, sample, widgetPayload, WIDGET_ITEMS } from "./widget-data";

const file = (account: string, name: string, mtime: number, kind: "image" | "video" = "image"): OfflineIndexFile => ({
  id: `${account}/${name}`,
  account,
  folder: "",
  filename: name,
  kind,
  size: 1,
  mtime,
  v: "1-1",
});

const everywhere = (item: OfflineIndexFile) => ({ local: `file:///${item.id}`, remote: `http://pc/${item.id}` });

describe("newest", () => {
  it("keeps the newest few, newest first", () => {
    const files = [file("a", "1", 5), file("a", "2", 9), file("a", "3", 1), file("a", "4", 7)];
    expect(newest(files, 2).map((item) => item.filename)).toEqual(["2", "4"]);
  });

  it("takes all of a short list", () => {
    expect(newest([file("a", "1", 1)], 5)).toHaveLength(1);
  });
});

describe("sample", () => {
  it("picks the asked number, each once", () => {
    const items = Array.from({ length: 100 }, (_, index) => index);
    const picked = sample(items, 10);
    expect(picked).toHaveLength(10);
    expect(new Set(picked).size).toBe(10);
  });

  it("gives back a short list whole", () => {
    expect(sample([1, 2], 10)).toEqual([1, 2]);
  });
});

describe("widgetPayload", () => {
  const files = [file("cats", "a.jpg", 3), file("cats", "b.mp4", 9, "video"), file("dogs", "c.jpg", 5)];

  it("shows only photos when random, from the chosen account", () => {
    const payload = widgetPayload(files, { mode: "random", account: "cats" }, everywhere);
    expect(payload.items.map((item) => item.local)).toEqual(["file:///cats/a.jpg"]);
    expect(payload.title).toBe("cats");
  });

  it("lists the latest of either kind, newest first", () => {
    const payload = widgetPayload(files, { mode: "latest", account: "" }, everywhere);
    expect(payload.items.map((item) => item.account)).toEqual(["cats", "dogs", "cats"]);
    expect(payload.title).toBe("Latest downloads");
  });

  it("falls back to every account when the chosen one is gone", () => {
    const payload = widgetPayload(files, { mode: "latest", account: "birds" }, everywhere);
    expect(payload.items).toHaveLength(3);
    expect(payload.title).toBe("Latest downloads");
  });

  it("leaves out a file with a picture nowhere", () => {
    const payload = widgetPayload(files, { mode: "latest", account: "" }, () => ({ local: null, remote: null }));
    expect(payload.items).toEqual([]);
  });

  it("caps how many it hands over", () => {
    const many = Array.from({ length: 200 }, (_, index) => file("a", `${index}.jpg`, index));
    expect(widgetPayload(many, { mode: "random", account: "" }, everywhere).items).toHaveLength(WIDGET_ITEMS);
  });
});
