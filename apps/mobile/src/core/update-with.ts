/** Which of the two updates accounts when it is asked for on this phone (Settings → Downloads). */
export type UpdateWith = "auto" | "pc" | "phone";

export const UPDATE_WITH: { value: UpdateWith; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "pc", label: "PC" },
  { value: "phone", label: "This phone" },
];

export const parseUpdateWith = (value: unknown): UpdateWith => UPDATE_WITH.find((choice) => choice.value === value)?.value ?? "auto";

/** Whether this phone does an update itself. `able`: the app can download by itself at all. */
export const updatesHere = (choice: UpdateWith, { away, able }: { away: boolean; able: boolean }): boolean => able && (choice === "phone" || (choice === "auto" && away));

export const UPDATE_WITH_HINTS: Record<UpdateWith, string> = {
  auto: "Your PC updates them. While it can't be reached, this phone does.",
  pc: "Only your PC updates them, so Update waits until it can be reached.",
  phone: "This phone updates them, also while your PC is there, and sends it the files.",
};

/** Why an update runs here, said where it is started. */
export const whyHere = (choice: UpdateWith): string => (choice === "phone" ? "On this phone, as chosen in Settings." : "On this phone, as your PC can't be reached.");
