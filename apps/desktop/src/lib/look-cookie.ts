/** The saved look, mirrored from localStorage so the server renders the same controls the browser will. */
export const LOOK_COOKIE = "gather-look";

export type Look = "classic" | "glass" | "shadcn";

/** A saved look, or Classic for anything else. */
export function parseLook(value: string | null | undefined): Look {
  return value === "glass" || value === "shadcn" ? value : "classic";
}
