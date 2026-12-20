import { beforeEach, describe, expect, it, vi } from "vitest";
import { findCopy, publishCopy } from "@/server/smooth/cache";
import { cancelAllJobs, cancelJob, enqueue, enqueueForPhone, jobItems } from "@/server/smooth/jobs";
import type { Work } from "@/server/smooth/jobs";
import { renderAi } from "@/server/smooth/render";
import { deferred, fileSandbox, until } from "@/test/kit";

vi.mock("@/server/smooth/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/smooth/cache")>()),
  findCopy: vi.fn(async () => null),
  publishCopy: vi.fn(async () => {}),
}));
vi.mock("@/server/smooth/render", () => ({ renderAi: vi.fn(), renderLive: vi.fn() }));

fileSandbox();
const work = (key: string) => ({ key, base: key, fps: 60, account: "a", path: `${key}.mp4`, settings: { engine: "rife" } }) as unknown as Work;
const keys = () => jobItems().map((item) => item.id);

beforeEach(async () => {
  cancelAllJobs();
  vi.mocked(findCopy).mockReset().mockResolvedValue(null);
  vi.mocked(publishCopy).mockReset().mockResolvedValue(undefined);
  vi.mocked(renderAi).mockReset().mockImplementation(() => ({ done: new Promise(() => {}), stop: () => {} }));
});

describe("the smoothing queue", () => {
  it("cancelling a video while its copy is looked up or saved leaves the others waiting", async () => {
    const looking = deferred<never>();
    vi.mocked(findCopy).mockReturnValueOnce(looking.promise);
    const saving = deferred<void>();
    vi.mocked(renderAi).mockReturnValueOnce({ done: Promise.resolve(), stop: () => {} });
    vi.mocked(publishCopy).mockReturnValueOnce(saving.promise);

    enqueue(work("1"));
    enqueue(work("2"));
    enqueue(work("3"));
    cancelJob("1");
    looking.resolve({} as never);
    await until(() => vi.mocked(publishCopy).mock.calls.length > 0);
    expect(keys()).toEqual(["2", "3"]);
    cancelJob("2");
    saving.resolve();
    await until(() => vi.mocked(renderAi).mock.calls.length > 1);
    expect(keys()).toEqual(["3"]);
  });

  it("lets a phone line up only so many", () => {
    const taken = Array.from({ length: 30 }, (_, index) => enqueueForPhone(work(`p${index}`))).filter(Boolean).length;
    expect(taken).toBeGreaterThanOrEqual(20);
    expect(taken).toBeLessThan(30);
    expect(enqueueForPhone(work("p0"))).toBe(true);
  });
});
