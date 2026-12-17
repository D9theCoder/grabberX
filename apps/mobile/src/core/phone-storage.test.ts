import { describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { accountsOnPhone, onPhoneSummary } from "./phone-storage";

const file = (account: string, name: string): OfflineIndexFile => ({
  id: `${account}/${name}`,
  account,
  folder: "",
  filename: name,
  kind: "image",
  size: 1000,
  mtime: 0,
  v: "1",
});

describe("accountsOnPhone", () => {
  const files = [file("a", "1.jpg"), file("a", "2.jpg"), file("a", "3.jpg"), file("b", "1.jpg"), file("c", "1.jpg")];
  const originals = new Map([
    ["a/1.jpg", 500],
    ["a/2.jpg", 700],
  ]);
  const copies = new Map([
    ["a/3.jpg", 100],
    ["b/1.jpg", 4000],
  ]);
  const accounts = accountsOnPhone(files, {
    original: (f) => originals.get(f.id) ?? null,
    isPhoneOnly: (f) => f.id === "a/2.jpg",
    copy: (f) => copies.get(f.id) ?? null,
  });

  it("lists only accounts with something here, the largest first", () => {
    expect(accounts.map((account) => account.folder)).toEqual(["b", "a"]);
  });

  it("splits originals the PC also has from ones only this phone has", () => {
    const a = accounts.find((account) => account.folder === "a")!;
    expect(a.backedUp.map((f) => f.id)).toEqual(["a/1.jpg"]);
    expect(a.only.map((f) => f.id)).toEqual(["a/2.jpg"]);
    expect(a.copies.map((f) => f.id)).toEqual(["a/3.jpg"]);
    expect(a).toMatchObject({ backedUpBytes: 500, onlyBytes: 700, copiesBytes: 100, files: 3, bytes: 1300 });
  });

  it("says what an account keeps in one line", () => {
    expect(onPhoneSummary(accounts.find((account) => account.folder === "a")!)).toBe("2 files downloaded here, 1 offline copy");
    expect(onPhoneSummary(accounts.find((account) => account.folder === "b")!)).toBe("1 offline copy");
  });
});
