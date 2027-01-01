/** What the viewer says when this phone should smooth a video and plays it as it is. */

/** `trouble` as the phone's player tells it: the engine and a word, `rife4 heavy`. Null while nothing is wrong with `engine`. */
export function smoothTroubleLine(trouble: string | null, engine: string, name: string): string | null {
  const [whose, why] = trouble?.split(" ") ?? [];
  if (whose !== engine) return null;
  if (why === "heavy") return `${name} is too much for this phone right now, so the video plays as it is. Try a lower frame rate or another method.`;
  if (why === "hot") return "This phone is too hot for smooth motion, so the video plays as it is until it cools.";
  if (why === "failed") return `${name} couldn't start on this phone, so the video plays as it is. Try another method.`;
  return null;
}
