import { describe, expect, it, vi } from "vitest";
import { createPreloader } from "./preloader";

describe("preloader", () => {
  it("loads once however often it is asked, and has the result at hand when it arrives", async () => {
    const load = vi.fn(() => Promise.resolve("picture"));
    const preloader = createPreloader<string>(3);
    const first = preloader.want("a", load);
    expect(preloader.want("a", load)).toBe(first);
    expect(first.value).toBeNull();
    await first.done;
    expect(preloader.find("a")?.value).toBe("picture");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps only the most recently wanted", () => {
    const preloader = createPreloader<string>(2);
    const load = () => Promise.resolve("picture");
    for (const key of ["a", "b", "a", "c"]) preloader.want(key, load);
    expect(["a", "b", "c"].filter((key) => preloader.find(key))).toEqual(["a", "c"]);
  });

  it("forgets one that failed, so it is tried again", async () => {
    const preloader = createPreloader<string>(2);
    await expect(preloader.want("a", () => Promise.reject(new Error("offline"))).done).resolves.toBeNull();
    expect(preloader.find("a")).toBeUndefined();
  });
});
