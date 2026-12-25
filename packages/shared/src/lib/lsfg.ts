/** The versions of LSFG, the frame generator in Lossless Scaling, and the files their shaders travel to a phone in. */

export const LSFG_VERSIONS = ["3.1", "4"] as const;
export type LsfgVersion = (typeof LSFG_VERSIONS)[number];

export const LSFG_LABELS: Record<LsfgVersion, string> = { "3.1": "LSFG 3.1", "4": "LSFG 4" };

export const LSFG_HINTS: Record<LsfgVersion, string> = {
  "3.1": "Lighter when it doubles the frame rate.",
  "4": "Cleaner around things that move. Heavier when it doubles the frame rate.",
};

/** Said wherever a version is chosen that the user's own Lossless.dll doesn't hold. */
export const lsfgNotInDll = (version: LsfgVersion) => `This copy of Lossless Scaling has no ${LSFG_LABELS[version]}. Update Lossless Scaling to use it.`;

/** Said on a phone whose PC is from before LSFG 4. */
export const LSFG4_OLD_PC = "Update grabberX on your PC to use LSFG 4.";

/** 3.1's file has the name it had while there was no other version, so a phone that holds it needs no new one. */
export const bundleName = (version: LsfgVersion, id: string) => (version === "3.1" ? `${id}.bin` : `${version}-${id}.bin`);

const BUNDLE = /^(?:(4)-)?[0-9a-f]{16}\.(?:bin|part)$/;

/** Whose shaders a file holds, whole or half fetched; null for any other file. */
export function bundleVersion(name: string): LsfgVersion | null {
  const match = BUNDLE.exec(name);
  return match === null ? null : match[1] === "4" ? "4" : "3.1";
}

/** The files a new bundle of `version` replaces: that version's others, never the other version's. */
export const replacedBundles = (names: readonly string[], version: LsfgVersion, id: string) =>
  names.filter((name) => bundleVersion(name) === version && name !== bundleName(version, id));
