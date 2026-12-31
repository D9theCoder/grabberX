import { describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { newest, widgetPayload, WIDGET_ITEMS } from "./widget-data";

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

const everywhere = () => (item: OfflineIndexFile) => ({ local: `file:///${item.id}`, remote: `http://pc/${item.id}` });

describe("newest", () => {
  it("keeps the newest few, newest first", () => {
    const files = [file("a", "1", 5), file("a", "2", 9), file("a", "3", 1), file("a", "4", 7)];
    expect(newest(files, 2).map((item) => item.filename)).toEqual(["2", "4"]);
  });
});

describe("widgetPayload", () => {
  const files = [file("cats", "a.jpg", 3), file("cats", "b.mp4", 9, "video"), file("dogs", "c.jpg", 5)];

  it("shows the newest few, or random photos of the chosen account, or of every account once that is gone", () => {
    {
      const payload = widgetPayload(files, { mode: "random", account: "cats" }, everywhere);
      expect(payload.items.map((item) => item.local)).toEqual(["file:///cats/a.jpg"]);
      expect(payload.title).toBe("cats");
    }

    {
      const payload = widgetPayload(files, { mode: "latest", account: "birds" }, everywhere);
      expect(payload.items).toHaveLength(3);
      expect(payload.title).toBe("Latest downloads");
    }
  });

  it("leaves out a file with a picture nowhere, and caps how many it hands over", () => {
    const payload = widgetPayload(files, { mode: "latest", account: "" }, () => () => ({ local: null, remote: null }));
    expect(payload.items).toEqual([]);
    expect(widgetPayload(files, { mode: "latest", account: "" }, () => (item) => ({ local: null, remote: null, drive: item.kind === "video" ? "content://b" : null })).items).toHaveLength(1);
    const many = Array.from({ length: 200 }, (_, index) => file("a", `${index}.jpg`, index));
    expect(widgetPayload(many, { mode: "random", account: "" }, everywhere).items).toHaveLength(WIDGET_ITEMS);
  });
});
