const MINOR_WORDS = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);

/** "Offline on phone" → "Offline on Phone". grabberX, PC and program names like gallery-dl are left as written. */
export function titleCase(text: string): string {
  const words = text.split(" ");
  return words
    .map((word, index) => {
      if (word !== word.toLowerCase() || word.includes("-")) return word;
      if (index > 0 && index < words.length - 1 && MINOR_WORDS.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}
