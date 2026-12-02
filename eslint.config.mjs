import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// `npm run lint` names the code folders itself: the repo root also holds the media library, which ESLint must not walk.
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    rules: {
      // A timer or handle declared first so a closure above its assignment can clear it.
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
      // An underscore marks a value that is destructured away on purpose.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
      // These check code for the React Compiler, which this app does not use (ADR-8 keeps Cache Components off too).
      // The patterns they flag (a ref read in render for a gesture, a setState that syncs from the DOM after mount)
      // are deliberate here, so they stay visible as warnings instead of failing the lint.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/use-memo": "warn",
    },
  },
  {
    // The Electron shell and the packaging scripts are CommonJS.
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  globalIgnores([".next/**", "out/**", "build/**", "release/**", "next-env.d.ts", "electron/node_modules/**", "electron/dist/**"]),
]);
