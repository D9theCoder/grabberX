import { describe, expect, it, vi } from "vitest";
import { createPreloader } from "./preloader";

describe("preloader", () => {
  it("loads once however often it is asked, keeps the most recently wanted, and tries a failed one again", async () => {
    {
      const load = vi.fn(() => Promise.resolve("picture"));
      const preloader = createPreloader<string>(3);
      const first = preloader.want("a", load);
      expect(preloader.want("a", load)).toBe(first);
      expect(first.value).toBeNull();
      await first.done;
      expect(preloader.find("a")?.value).toBe("picture");
      expect(load).toHaveBeenCalledTimes(1);
    }

    {
      const preloader = createPreloader<string>(2);
      const load = () => Promise.resolve("picture");
      for (const key of ["a", "b", "a", "c"]) preloader.want(key, load);
      expect(["a", "b", "c"].filter((key) => preloader.find(key))).toEqual(["a", "c"]);
    }

    {
      const preloader = createPreloader<string>(2);
      await expect(preloader.want("a", () => Promise.reject(new Error("offline"))).done).resolves.toBeNull();
      expect(preloader.find("a")).toBeUndefined();
    }
  });
});
