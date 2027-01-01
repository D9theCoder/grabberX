/**
 * RIFE, a small neural network that draws the frames in between. Its weights come with both apps (ADR-57). It is not the
 * RIFE that was retired in December 2026: that one made a whole video before it played, this one draws while it plays.
 */

/** What the frames were made with. Part of the name of every saved copy, so another network never passes for this one. */
export const RIFE_MODEL = "4.22-lite";

/** The largest picture motion is looked for in, by its shorter side. The frames themselves keep their full size. */
export const RIFE_DETAILS = [1080, 720, 540, 360] as const;
export type RifeDetail = (typeof RIFE_DETAILS)[number];

export const isRifeDetail = (value: unknown): value is RifeDetail => (RIFE_DETAILS as readonly unknown[]).includes(value);

/** The choices as a menu takes them, where "auto" stands for null. */
export const RIFE_DETAIL_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "auto", label: "Auto" },
  ...RIFE_DETAILS.map((detail) => ({ value: String(detail), label: `Up to ${detail}p` })),
];

export const rifeDetailOf = (value: string): RifeDetail | null => {
  const detail = Number(value);
  return isRifeDetail(detail) ? detail : null;
};

export const RIFE_DETAIL_HINT = "How large a picture motion is looked for in. Goes lower by itself when a video can't keep up. Frames keep their full size.";

/** The phone never changes the size by itself. */
export const RIFE_PHONE_DETAIL_HINT = "How large a picture motion is looked for in. Auto is 224p, the least work. Frames keep their full size.";

export const RIFE_PHONE_HINT = "A neural network. The most work for a phone: needs a fast one, and uses more battery.";

/** Said on a phone whose PC is from before RIFE came back. */
export const RIFE_OLD_PC = "Update grabberX on your PC to use RIFE.";
