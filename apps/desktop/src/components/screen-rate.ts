/** Frames drawn to time a screen's rate. */
const SAMPLES = 12;

/** A browser has no way to ask, so there the rate is how often it draws. */
function measuredRate(): Promise<number> {
  return new Promise((resolve) => {
    const times: number[] = [];
    const step = (at: number) => {
      times.push(at);
      if (times.length <= SAMPLES) {
        requestAnimationFrame(step);
        return;
      }
      const gaps = times.slice(1).map((time, index) => time - times[index]!).sort((a, b) => a - b);
      resolve(Math.round(1000 / gaps[gaps.length >> 1]!));
    };
    requestAnimationFrame(step);
  });
}

/** The refresh rate of the screen the window is on. */
export async function screenRate(): Promise<number> {
  return (await window.gatherShell?.getScreenRate?.()) ?? measuredRate();
}

/** Calls `listener` when the window reaches a screen with another rate. Returns the function that stops listening. */
export function watchScreenRate(listener: (rate: number) => void): () => void {
  return window.gatherShell?.onScreenRate?.(listener) ?? (() => {});
}
