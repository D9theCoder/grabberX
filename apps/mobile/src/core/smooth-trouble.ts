/** What the viewer says when this phone should smooth a video and plays it as it is. */

/** `trouble` as the phone's player tells it: the engine and a word, `rife4 failed`. Null while nothing is wrong with `engine`. */
export function smoothTroubleLine(trouble: string | null, engine: string, name: string): string | null {
  const [whose, why] = trouble?.split(" ") ?? [];
  if (whose !== engine) return null;
  if (why === "failed") return `${name} couldn't start on this phone, so the video plays as it is. Try another method.`;
  return null;
}
