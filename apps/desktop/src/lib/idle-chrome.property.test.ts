import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { createIdleChrome } from "./idle-chrome";

type Step = { after: number } & ({ kind: "move"; x: number; y: number; held: boolean } | { kind: "input" | "press" | "release" | "leave" | "ask"; over: boolean });
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("move" as const), x: fc.nat(3), y: fc.nat(3), held: fc.boolean(), after: fc.nat(4000) }),
  fc.record({ kind: fc.constantFrom("input" as const, "press" as const, "release" as const, "leave" as const, "ask" as const), over: fc.boolean(), after: fc.nat(4000) }),
);

/** Plays the steps as the viewer does: whenever `next` asks to be called again, it is, with the mouse on nothing. */
function play(steps: readonly Step[]) {
  const chrome = createIdleChrome(3000);
  let now = 0;
  for (const own of steps) {
    now += own.after;
    if (own.kind === "move") chrome.move(own.x, own.y, now, own.held);
    else if (own.kind === "ask") chrome.next(now, own.over);
    else if (own.kind === "leave") chrome.leave();
    else chrome[own.kind](now);
  }
  return { chrome, now };
}

describe("the viewer's controls", () => {
  holds("always go once nobody is there, whatever was done before", [fc.array(step, { maxLength: 12 })], (steps) => {
    const { chrome, now } = play(steps);
    chrome.release(now);
    let at = now;
    for (let asked = 0; asked < 3; asked++) {
      const wait = chrome.next(at, false);
      if (wait === null) return !chrome.shown && at - now <= 3000;
      at += wait;
    }
    return false;
  });
  holds("go at once when the mouse leaves the window, unless something is being dragged", [fc.array(step, { maxLength: 12 }), fc.boolean()], (steps, dragging) => {
    const { chrome, now } = play(steps);
    if (dragging) chrome.press(now);
    else chrome.release(now);
    chrome.leave();
    const during = chrome.shown;
    chrome.release(now + 1);
    return (!dragging || during) && (dragging || !during) && !chrome.shown;
  });
  holds("stay while the mouse is on one of them, and come back with any real input", [fc.array(step, { maxLength: 12 }), fc.integer({ min: 1, max: 9 })], (steps, times) => {
    const { chrome, now } = play(steps);
    chrome.move(9, 9, now, false);
    for (let round = 1; round <= times; round++) if (chrome.next(now + round * 3000, true) !== 3000) return false;
    return chrome.shown;
  });
  holds("a mouse that rests never brings them back", [fc.array(step, { maxLength: 12 })], (steps) => {
    const { chrome, now } = play(steps);
    chrome.move(9, 9, now, false);
    chrome.next(now + 3000, false);
    chrome.move(9, 9, now + 3001, false);
    return !chrome.shown;
  });
});
