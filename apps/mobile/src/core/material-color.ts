/**
 * The colors of the Material 3 look (docs/DESIGN.md §8.3): Material's color roles, worked out from five tonal palettes.
 * On Android 12 and later the palettes are the phone's own, made from the wallpaper (dynamic color); elsewhere they are
 * grabberX's blue, run through Material's "tonal spot" scheme. A role is a tone of a palette, as Material's
 * `MaterialDynamicColors` gives it for the standard contrast level.
 */

/** Tone (0 black to 100 white) to `#rrggbb`. A palette may hold only some of the tones. */
export type Tones = Readonly<Partial<Record<number, string>>>;

export interface Palettes {
  primary: Tones;
  secondary: Tones;
  tertiary: Tones;
  neutral: Tones;
  neutralVariant: Tones;
}

export interface MaterialScheme {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  outline: string;
  outlineVariant: string;
  inverseSurface: string;
  inverseOnSurface: string;
  inversePrimary: string;
}

// Material's error palette (hue 25, chroma 84), the same with or without dynamic color.
const ERROR: Tones = { 20: "#690005", 30: "#93000a", 40: "#ba1a1a", 80: "#ffb4ab", 90: "#ffdad6", 100: "#ffffff" };

/**
 * grabberX's accent (#0071e3) as Material's tonal spot scheme makes it, from material-color-utilities 0.3.0. Used
 * where Android has no dynamic color to give.
 */
export const BRAND_PALETTES: Palettes = {
  primary: { 0: "#000000", 4: "#000e26", 6: "#001330", 10: "#001b3f", 12: "#001f46", 17: "#022959", 20: "#0c305f", 22: "#133464", 24: "#183969", 30: "#284677", 40: "#425e91", 50: "#5b77ab", 60: "#7591c7", 70: "#8face3", 80: "#abc7ff", 87: "#cadaff", 90: "#d7e2ff", 92: "#dfe8ff", 94: "#e8eeff", 95: "#ecf0ff", 96: "#f1f3ff", 98: "#f9f9ff", 99: "#fdfbff", 100: "#ffffff" },
  secondary: { 0: "#000000", 4: "#060e1d", 6: "#0a1323", 10: "#131c2b", 12: "#172030", 17: "#222a3b", 20: "#283041", 22: "#2c3546", 24: "#31394a", 30: "#3e4759", 40: "#565e71", 50: "#6f778b", 60: "#8891a5", 70: "#a3abc0", 80: "#bec6dc", 87: "#d2daf0", 90: "#dae2f9", 92: "#e0e8ff", 94: "#e8eeff", 95: "#ecf0ff", 96: "#f1f3ff", 98: "#f9f9ff", 99: "#fdfbff", 100: "#ffffff" },
  tertiary: { 0: "#000000", 4: "#1a0620", 6: "#200b25", 10: "#29132e", 12: "#2d1732", 17: "#38223d", 20: "#3f2844", 22: "#442c49", 24: "#49314d", 30: "#573e5c", 40: "#705574", 50: "#8a6e8e", 60: "#a587a8", 70: "#c1a1c4", 80: "#ddbce0", 87: "#f1cff4", 90: "#fad8fd", 92: "#fddfff", 94: "#ffe6ff", 95: "#ffebfe", 96: "#ffeffd", 98: "#fff7fb", 99: "#fffbff", 100: "#ffffff" },
  neutral: { 0: "#000000", 4: "#0c0e13", 6: "#111318", 10: "#1a1c20", 12: "#1e2025", 17: "#282a2f", 20: "#2e3036", 22: "#33353a", 24: "#37393e", 30: "#45474c", 40: "#5d5e64", 50: "#75777d", 60: "#8f9097", 70: "#aaabb1", 80: "#c6c6cd", 87: "#d9d9e0", 90: "#e2e2e9", 92: "#e8e8ee", 94: "#ededf4", 95: "#f0f0f7", 96: "#f3f3fa", 98: "#f9f9ff", 99: "#fdfbff", 100: "#ffffff" },
  neutralVariant: { 0: "#000000", 4: "#0b0e15", 6: "#10131a", 10: "#181c22", 12: "#1c2027", 17: "#272a31", 20: "#2d3038", 22: "#32353c", 24: "#363941", 30: "#44474e", 40: "#5b5e66", 50: "#74777f", 60: "#8e9099", 70: "#a9abb4", 80: "#c4c6d0", 87: "#d8d9e3", 90: "#e0e2ec", 92: "#e6e8f1", 94: "#ecedf7", 95: "#eff0fa", 96: "#f2f3fd", 98: "#f9f9ff", 99: "#fdfbff", 100: "#ffffff" },
};

/** Android's palette colors (`system_accent1_600` and so on), by the part of the name after `system_`. */
const ANDROID_PALETTES: Record<keyof Palettes, string> = {
  primary: "accent1",
  secondary: "accent2",
  tertiary: "accent3",
  neutral: "neutral1",
  neutralVariant: "neutral2",
};

/** Android names a palette's shades 0 (lightest) to 1000 (darkest); these are their tones. */
const ANDROID_SHADES: Record<number, number> = { 0: 100, 10: 99, 50: 95, 100: 90, 200: 80, 300: 70, 400: 60, 500: 50, 600: 40, 700: 30, 800: 20, 900: 10, 1000: 0 };

const HEX = /^#[0-9a-f]{6}$/i;

/**
 * The phone's own palettes from the colors Android names `system_<palette>_<shade>`, keyed `<palette>_<shade>`. Null
 * unless every palette has a color to start from, so a phone that answers in part draws grabberX's blue instead.
 */
export function palettesFromAndroid(colors: Readonly<Record<string, string>> | null | undefined): Palettes | null {
  if (!colors) return null;
  const read = (name: string): Tones => {
    const tones: Record<number, string> = {};
    for (const [shade, tone] of Object.entries(ANDROID_SHADES)) {
      const color = colors[`${name}_${shade}`];
      if (color && HEX.test(color)) tones[tone] = color.toLowerCase();
    }
    return tones;
  };
  const palettes = Object.fromEntries(Object.entries(ANDROID_PALETTES).map(([key, name]) => [key, read(name)])) as unknown as Palettes;
  return Object.values(palettes).every((tones: Tones) => Object.keys(tones).length >= 3) ? palettes : null;
}

/** The roles Android 14 names itself (`system_<role>_light` and `_dark`); the inverse ones it doesn't. */
type AndroidRole = Exclude<keyof MaterialScheme, "inverseSurface" | "inverseOnSurface" | "inversePrimary">;
const ANDROID_ROLES: readonly AndroidRole[] = [
  "primary",
  "onPrimary",
  "primaryContainer",
  "onPrimaryContainer",
  "secondary",
  "onSecondary",
  "secondaryContainer",
  "onSecondaryContainer",
  "tertiary",
  "tertiaryContainer",
  "onTertiaryContainer",
  "error",
  "onError",
  "errorContainer",
  "onErrorContainer",
  "surface",
  "onSurface",
  "surfaceVariant",
  "onSurfaceVariant",
  "surfaceContainerLowest",
  "surfaceContainerLow",
  "surfaceContainer",
  "surfaceContainerHigh",
  "surfaceContainerHighest",
  "outline",
  "outlineVariant",
];

const snake = (role: string) => role.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/**
 * The roles Android 14 and later gives for one theme, keyed `role_<role>_<light|dark>`. They are exact where the
 * palettes are not: the surface containers' tones (98, 96, 94, 92, 17, 12…) aren't among Android's shades.
 */
export function rolesFromAndroid(colors: Readonly<Record<string, string>> | null | undefined, dark: boolean): Partial<MaterialScheme> {
  const roles: Partial<MaterialScheme> = {};
  if (!colors) return roles;
  for (const role of ANDROID_ROLES) {
    const color = colors[`role_${snake(role)}_${dark ? "dark" : "light"}`];
    if (color && HEX.test(color)) roles[role] = color.toLowerCase();
  }
  return roles;
}

// sRGB and CIELAB (D65). A tone is L*, so a tone a palette lacks is the nearest one it has, at the lightness wanted.
const WHITE = [0.95047, 1, 1.08883];

const toLinear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => {
  const v = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
};
const labF = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const labInverse = (f: number) => (f ** 3 > 216 / 24389 ? f ** 3 : (116 * f - 16) / (24389 / 27));

export function hexToLab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(toLinear) as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / WHITE[0]!;
  const y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / WHITE[1]!;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / WHITE[2]!;
  const [fx, fy, fz] = [labF(x), labF(y), labF(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToHex([l, a, b]: readonly [number, number, number]): string {
  const fy = (l + 16) / 116;
  const x = labInverse(fy + a / 500) * WHITE[0]!;
  const y = labInverse(fy) * WHITE[1]!;
  const z = labInverse(fy - b / 200) * WHITE[2]!;
  const r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const g = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return `#${[r, g, bl].map((c) => fromLinear(c).toString(16).padStart(2, "0")).join("")}`;
}

/** The palette's color at `tone`: its own where it has one, else the nearest one it has, made that light. */
export function tone(palette: Tones, wanted: number): string {
  const own = palette[wanted];
  if (own) return own;
  let nearest: number | null = null;
  for (const key of Object.keys(palette)) {
    const at = Number(key);
    // Black and white carry no hue, so a dark or light tone is never made from them.
    if (at === 0 || at === 100) continue;
    if (nearest === null || Math.abs(at - wanted) < Math.abs(nearest - wanted)) nearest = at;
  }
  if (nearest === null) return wanted >= 50 ? "#ffffff" : "#000000";
  const [, a, b] = hexToLab(palette[nearest]!);
  return labToHex([wanted, a, b]);
}

/** Material's roles, light or dark, from the five palettes and the fixed error palette. */
export function materialScheme(palettes: Palettes, dark: boolean): MaterialScheme {
  const { primary: p, secondary: s, tertiary: t, neutral: n, neutralVariant: nv } = palettes;
  const pick = (light: number, darkTone: number) => (dark ? darkTone : light);
  return {
    primary: tone(p, pick(40, 80)),
    onPrimary: tone(p, pick(100, 20)),
    primaryContainer: tone(p, pick(90, 30)),
    onPrimaryContainer: tone(p, pick(30, 90)),
    secondary: tone(s, pick(40, 80)),
    onSecondary: tone(s, pick(100, 20)),
    secondaryContainer: tone(s, pick(90, 30)),
    onSecondaryContainer: tone(s, pick(30, 90)),
    tertiary: tone(t, pick(40, 80)),
    tertiaryContainer: tone(t, pick(90, 30)),
    onTertiaryContainer: tone(t, pick(30, 90)),
    error: tone(ERROR, pick(40, 80)),
    onError: tone(ERROR, pick(100, 20)),
    errorContainer: tone(ERROR, pick(90, 30)),
    onErrorContainer: tone(ERROR, pick(30, 90)),
    surface: tone(n, pick(98, 6)),
    onSurface: tone(n, pick(10, 90)),
    surfaceVariant: tone(nv, pick(90, 30)),
    onSurfaceVariant: tone(nv, pick(30, 80)),
    surfaceContainerLowest: tone(n, pick(100, 4)),
    surfaceContainerLow: tone(n, pick(96, 10)),
    surfaceContainer: tone(n, pick(94, 12)),
    surfaceContainerHigh: tone(n, pick(92, 17)),
    surfaceContainerHighest: tone(n, pick(90, 22)),
    outline: tone(nv, pick(50, 60)),
    outlineVariant: tone(nv, pick(80, 30)),
    inverseSurface: tone(n, pick(20, 90)),
    inverseOnSurface: tone(n, pick(95, 20)),
    inversePrimary: tone(p, pick(80, 40)),
  };
}

/** `#rrggbb` at `alpha` (0 to 1), as `#rrggbbaa`: a state layer, or a disabled control's 38 %. */
export function withAlpha(hex: string, alpha: number): string {
  return `${hex.slice(0, 7)}${Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0")}`;
}
