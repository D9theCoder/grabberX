import type { Page } from "@playwright/test";

/**
 * Makes motion deterministic: every Web Animation created while `hold` is on starts paused, so a test can put it at
 * any point of its timeline, read computed styles there, and finish it. Wall-clock sampling would flake.
 */
export async function installAnimationHold(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __hold: boolean; __anims: { el: Element; anim: Animation; frames: Keyframe[] }[] };
    w.__hold = false;
    w.__anims = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
      const anim = original.call(this, frames, options);
      if (w.__hold) anim.pause();
      w.__anims.push({ el: this, anim, frames: frames as Keyframe[] });
      return anim;
    } as typeof Element.prototype.animate;
  });
}

export const hold = (page: Page, on: boolean) =>
  page.evaluate((value) => {
    (window as unknown as { __hold: boolean }).__hold = value;
  }, on);

export const forgetAnimations = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as { __anims: unknown[] }).__anims.length = 0;
  });

/** Moves every held animation matching `selector` to `fraction` of its timeline and reads the styles of the elements. */
export function sampleAt(page: Page, selector: string, fraction: number) {
  return page.evaluate(
    ({ selector, fraction }) => {
      const w = window as unknown as { __anims: { el: Element; anim: Animation }[] };
      // A cancelled animation comes back to life when its time is set, so only the ones still held count.
      const matches = w.__anims.filter((entry) => entry.el.isConnected && entry.el.matches(selector) && entry.anim.playState === "paused");
      for (const { anim } of matches) {
        const timing = anim.effect?.getComputedTiming();
        anim.currentTime = (Number(timing?.duration ?? 0) + Number(timing?.delay ?? 0)) * fraction;
      }
      return matches.map(({ el, anim }) => {
        const style = getComputedStyle(el);
        return {
          transform: style.transform,
          opacity: style.opacity,
          clipPath: style.clipPath,
          duration: Number(anim.effect?.getComputedTiming().duration ?? 0),
        };
      });
    },
    { selector, fraction },
  );
}

export const finishAll = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __anims: { anim: Animation }[] };
    for (const { anim } of w.__anims) if (anim.playState === "paused") anim.finish();
  });
