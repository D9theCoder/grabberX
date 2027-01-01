import { describe, expect, it } from "vitest";
import { createDefaultSpec } from "@grabberx/shared/lib/spec";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import type { PhoneJob, PhoneState } from "../../modules/phone-downloads";
import { mergeRuns, outcomeOf, phoneRuns, syncLine, wantsBrowser } from "./phone-runs";
import { runLine } from "./runs";

const spec = { ...createDefaultSpec({ defaultMedia: "all", cookies: { browser: "firefox" } }), account: "alice" };
const at = (minute: number) => Date.UTC(2026, 11, 16, 10, minute);
const job = (id: string, over: Partial<PhoneJob> = {}): PhoneJob => ({
  id: `phone-${id}`,
  folder: "alice",
  site: "x",
  spec,
  status: "done",
  step: 0,
  steps: 1,
  saved: 2,
  skipped: 0,
  failed: 0,
  createdAt: at(1),
  startedAt: at(1),
  endedAt: at(2),
  reason: null,
  synced: false,
  ...over,
});
const pc = (id: string, start: number, end: number, account = "bob"): MobileRunSummary => ({
  id,
  account,
  site: "x",
  media: "all",
  status: "done",
  stepIndex: 0,
  steps: 1,
  counts: { saved: 1, skipped: 0, failed: 0 },
  position: 0,
  remote: false,
  startedAt: new Date(at(start)).toISOString(),
  endedAt: new Date(at(end)).toISOString(),
});

describe("phoneRuns", () => {
  it("numbers the line from the oldest, and puts what goes on now first", () => {
    const queued = { status: "queued" as const, startedAt: 0, endedAt: 0 };
    const runs = phoneRuns({ jobs: [job("b", queued), job("a", queued)], hold: "Waiting for internet" });
    expect(runs.map((run) => [run.id, run.position, run.hold])).toEqual([
      ["phone-b", 2, undefined],
      ["phone-a", 1, "Waiting for internet"],
    ]);
    expect(runLine(runs[1]!, at(5))).toBe("Photos and videos · On this phone · Waiting for internet");

    const merge = (mine: MobileRunSummary[], jobs: PhoneJob[]) => mergeRuns(mine, phoneRuns({ jobs, hold: null }), jobs).map((run) => run.id);
    const going = job("now", { status: "running", startedAt: at(20), endedAt: 0 });
    expect(merge([pc("new", 9, 10), pc("old", 0, 1)], [going, job("mid")])).toEqual(["phone-now", "new", "phone-mid", "old"]);
  });
});

describe("what is said", () => {
  it("names the cause of a failure and how to go on, and how many files the PC doesn't have yet", () => {
    const failed = (reason: string) => outcomeOf(job("1", { status: "failed", reason }))!.text;
    expect(failed("[twitter][error] AuthorizationError: login required")).toMatch(/X asked for a login/);
    expect(failed("diskFull")).toMatch(/almost full/);
    expect(failed("[page][error] No photos or videos found on this page")).toMatch(/Press Open the site/);
    expect(failed("[page][error] ChallengeError: Cloudflare challenge (403 Forbidden) for 'https://a.example/'")).toMatch(/checks for a real person.*Open the site/);
    expect(failed("[page][error] A browser has to start the player of this page first")).toMatch(/video player\. Press Open the site/);
    expect(failed("[grabberX][error] PyPI answered 503.")).toBe("PyPI answered 503.");
    // As `MISSING_FILES` in Downloads.kt says it, with what gallery-dl said of the files behind it.
    expect(failed("[grabberX][error] Everything else is here, but some files couldn't be downloaded. Later updates try them again.\n[download][error] Failed to download 1.mp4")).toMatch(
      /^Everything else is here, but some files couldn't be downloaded\. Later updates try them again\./,
    );

    const state = (sync: Partial<PhoneState["sync"]>) => ({
      files: 3,
      sync: { running: false, problem: null, at: at(1), waiting: 0, waitingBytes: 0, ...sync },
    });
    expect(syncLine(state({}), at(2)).text).toMatch(/^Your PC has every file/);
    expect(syncLine(state({ waiting: 2, waitingBytes: 10, problem: "unreachable" }), at(2)).text).toMatch(/^2 files .* not on your PC yet\. They go/);
    expect(syncLine(state({ problem: "old" }), at(2))).toMatchObject({ danger: true });
  });

  it("says why a run has no stories, whose posts are up to date all the same", () => {
    const both = { ...spec, site: "instagram" as const, content: ["stories" as const, "posts" as const] };
    const lost = outcomeOf(job("1", { spec: both, reason: "[instagram][error] HTTP redirect to login page" }));
    expect(lost).toMatchObject({ tone: "danger" });
    expect(lost!.text).toMatch(/^The posts are up to date, but not the stories\. Instagram asked for a login/);
    expect(outcomeOf(job("1", { spec: { ...both, content: ["stories"] }, reason: "[tiktok][error] failed to retrieve" }))!.text).toMatch(/^Not all stories could be read/);
    expect(outcomeOf(job("1", { spec: both, saved: 0 }))!.text).toMatch(/^Up to date/);
    expect(outcomeOf(job("1", { spec: { ...both, content: ["stories"] }, saved: 0 }))!.text).toBe("No new stories. The account may have none right now.");
  });

  it("offers to open the site only for a link that a browser may read", () => {
    const link = (reason: string, site: PhoneJob["spec"]["site"] = "url") => wantsBrowser(job("1", { status: "failed", reason, spec: { ...job("1").spec, site } }));
    expect(link("[page][error] ChallengeError: Cloudflare challenge (403 Forbidden) for 'https://a.example/'")).toBe(true);
    expect(link("[page][error] HttpError: '403 Forbidden' for 'https://a.example/'")).toBe(true);
    expect(link("[page][error] No photos or videos found on this page")).toBe(true);
    expect(link("[page][error] A browser has to start the player of this page first")).toBe(true);
    expect(link("[page][error] HttpError: NameResolutionError: Failed to resolve 'a.example'")).toBe(false);
    expect(link("[page][error] No photos or videos found on this page", "x")).toBe(false);
  });
});
