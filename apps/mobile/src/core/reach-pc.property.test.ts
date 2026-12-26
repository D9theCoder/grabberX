import { fc, holds } from "@grabberx/shared/testing/property";
import { describe, expect } from "vitest";
import { reachPc } from "./api";

const session = { baseUrl: "http://pc.test", token: "t" };

describe("asking whether the PC is there", () => {
  // A dead connection swallows every request on it until it is let go of; a new one answers as the PC does.
  holds("a connection that died makes no PC look away, and one that is away is asked once", [fc.boolean(), fc.constantFrom("there", "gone", "unpaired"), fc.boolean()], async (dead, pc, answered) => {
    let [asked, renewed, stuck] = [0, 0, dead];
    const fetchImpl = (async () => {
      asked += 1;
      if (stuck || pc === "gone") throw new TypeError("Network request failed");
      return pc === "there" ? Response.json({ access: {} }) : new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    const renew = async () => {
      renewed += 1;
      stuck = false;
    };
    const outcome = await reachPc(session, renew, answered, fetchImpl).then(() => "there", (error: { kind: string }) => error.kind);

    const heard = !dead && pc !== "gone";
    const expected = { there: "there", gone: "unreachable", unpaired: "unauthorized" }[pc];
    expect(outcome).toBe(heard || answered ? expected : "unreachable");
    expect(asked).toBe(heard || !answered ? 1 : 2);
    // Always let go of, so the next look has a new one.
    expect(renewed).toBe(heard ? 0 : 1);
  });
});
