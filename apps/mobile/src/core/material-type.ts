/**
 * The Material 3 look draws the app's text in Material's type roles. Screens are written against the phone's own scale
 * (display 32, title 18, body 16, label 15, small 13, and 11 for tab and badge words), so each size here is the role
 * it stands for: a large title is a headline, a sheet's title a title, a row's words body large, a hint body medium.
 * Text already set in one of the roles keeps it. Expressive's emphasized roles are for what stands out: titles, which are
 * medium where Material's plain ones are regular, and a chosen label, which is bold.
 */

export interface TypeStyle {
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: string | number;
  letterSpacing?: number;
}

type Role = Required<Omit<TypeStyle, "fontWeight">> & { fontWeight: "400" | "500" | "700" };

const role = (fontSize: number, lineHeight: number, fontWeight: Role["fontWeight"], letterSpacing: number): Role => ({ fontSize, lineHeight, fontWeight, letterSpacing });

export const ROLES = {
  headlineLargeEmphasized: role(32, 40, "500", 0),
  headlineMedium: role(28, 36, "400", 0),
  headlineSmall: role(24, 32, "400", 0),
  headlineSmallEmphasized: role(24, 32, "500", 0),
  titleLarge: role(22, 28, "400", 0),
  titleLargeEmphasized: role(22, 28, "500", 0),
  titleMedium: role(16, 24, "500", 0.15),
  bodyLarge: role(16, 24, "400", 0.5),
  labelLarge: role(14, 20, "500", 0.1),
  bodyMedium: role(14, 20, "400", 0.25),
  labelLargeEmphasized: role(14, 20, "700", 0.1),
  labelMedium: role(12, 16, "500", 0.5),
  labelMediumEmphasized: role(12, 16, "700", 0.5),
  bodySmall: role(12, 16, "400", 0.4),
  labelSmall: role(11, 16, "500", 0.5),
};

const bolder = (weight: string | number | undefined) => weight === "bold" || Number(weight) >= 700;
const strong = (weight: string | number | undefined) => weight === "bold" || Number(weight) >= 500;

/** The Material role for text styled at `style`'s size and weight; null leaves the style as it is. */
export function materialRole(style: TypeStyle): Role | null {
  const size = style.fontSize;
  if (size === undefined) return null;
  const bold = strong(style.fontWeight);
  if (size >= 30) return ROLES.headlineLargeEmphasized;
  if (size >= 26) return ROLES.headlineMedium;
  if (size >= 24) return bold ? ROLES.headlineSmallEmphasized : ROLES.headlineSmall;
  if (size >= 18) return bold ? ROLES.titleLargeEmphasized : ROLES.titleLarge;
  if (size >= 16) return bold ? ROLES.titleMedium : ROLES.bodyLarge;
  if (size >= 14 && bolder(style.fontWeight)) return ROLES.labelLargeEmphasized;
  if (size >= 14) return bold ? ROLES.labelLarge : ROLES.bodyMedium;
  if (size >= 13) return bold ? ROLES.labelMedium : ROLES.bodyMedium;
  if (size >= 12 && size < 13 && bolder(style.fontWeight)) return ROLES.labelMediumEmphasized;
  if (size >= 12) return bold ? ROLES.labelMedium : ROLES.bodySmall;
  if (size >= 11) return ROLES.labelMedium;
  return ROLES.labelSmall;
}

/** The style with its size, line height, weight and spacing taken from its Material role. Anything else stays. */
export function materialText<T extends TypeStyle>(style: T): T {
  const wanted = materialRole(style);
  if (!wanted) return style;
  return { ...style, ...wanted };
}
