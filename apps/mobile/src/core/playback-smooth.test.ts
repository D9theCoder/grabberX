import { describe, expect, it } from "vitest";
import { resolveVideoSmooth } from "./playback-smooth";
import type { VideoSmoothInput } from "./playback-smooth";

const base: VideoSmoothInput = {
  canSmooth: true,
  smoothOn: true,
  madeOnPc: true,
  away: false,
  hasPlain: true,
  cachedId: null,
  phoneOverride: false,
};

describe("resolveVideoSmooth", () => {
  it("plays plain when smooth is off, except falling back to cached copy if away with no original", () => {
    expect(resolveVideoSmooth({ ...base, smoothOn: false, cachedId: "c1" })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: false,
    });
    expect(resolveVideoSmooth({ ...base, smoothOn: false, away: true, hasPlain: true, cachedId: "c1" })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: false,
    });
    expect(resolveVideoSmooth({ ...base, smoothOn: false, away: true, hasPlain: false, cachedId: "c1" })).toEqual({
      useCached: true,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: false,
    });
  });

  it("always uses a cached copy by default without double-smoothing, regardless of PC/phone or away state", () => {
    for (const madeOnPc of [true, false]) {
      for (const away of [true, false]) {
        expect(resolveVideoSmooth({ ...base, madeOnPc, away, cachedId: "c1" })).toEqual({
          useCached: true,
          askPc: false,
          smoothOnPhone: false,
          fallbackToPhone: false,
        });
      }
    }
  });

  it("lets the user opt in to smooth a cached video on the phone (using original when available, else the cached copy)", () => {
    expect(resolveVideoSmooth({ ...base, cachedId: "c1", phoneOverride: true, hasPlain: true })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: true,
      fallbackToPhone: false,
    });
    expect(resolveVideoSmooth({ ...base, away: true, cachedId: "c1", phoneOverride: true, hasPlain: false })).toEqual({
      useCached: true,
      askPc: false,
      smoothOnPhone: true,
      fallbackToPhone: false,
    });
  });

  it("uses the PC when Made on PC and reachable with no cached copy", () => {
    expect(resolveVideoSmooth({ ...base, madeOnPc: true, away: false, cachedId: null })).toEqual({
      useCached: false,
      askPc: true,
      smoothOnPhone: false,
      fallbackToPhone: false,
    });
  });

  it("automatically falls back to phone smoothing when Made on PC and detached with no cached copy", () => {
    expect(resolveVideoSmooth({ ...base, madeOnPc: true, away: true, cachedId: null, hasPlain: true })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: true,
      fallbackToPhone: true,
    });
    expect(resolveVideoSmooth({ ...base, madeOnPc: true, away: true, cachedId: null, hasPlain: false })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: true,
    });
  });

  it("uses phone smoothing when Made on phone and no cached copy", () => {
    expect(resolveVideoSmooth({ ...base, madeOnPc: false, away: false, cachedId: null })).toEqual({
      useCached: false,
      askPc: false,
      smoothOnPhone: true,
      fallbackToPhone: false,
    });
  });
});
