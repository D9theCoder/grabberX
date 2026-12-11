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
  // Import boundaries. `src/lib` is shared with the browser, so it reaches no layer above it.
  {
    files: ["src/lib/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@/server/**", "@/components/**", "@/app/**"], message: "src/lib stays below the app, the components and the server." }] },
      ],
    },
  },
  {
    // A component may name a server type, never load server code.
    files: ["src/components/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@/server/**"], allowTypeImports: true, message: "Components get server data as props or through a Server Action." }] },
      ],
    },
  },
  {
    // Phone screens are read-only; every phone write goes through the gateway (`/m/api/*`).
    files: ["src/app/m/**/*.{ts,tsx}", "src/components/mobile/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            ...[
              "@/server/file-commands",
              "@/server/library-commands",
              "@/server/recycle",
              "@/server/run-commands",
              "@/server/settings-commands",
              "@/server/update-check",
              "@/app/actions",
              "@/app/library/actions",
              "@/app/library/gallery-actions",
              "@/app/settings/mobile-actions",
              "@/app/settings/drive-actions",
              "@/server/drive/auth",
              "@/server/drive/engine",
              "@/server/drive/settings",
            ].map((name) => ({ name, message: "This writes. A phone page must not reach it." })),
            ...Object.entries({
              "@/server/gallery-state": ["peekAccountMarks"],
              "@/server/library": ["listAccounts"],
              "@/server/store": ["getSettings", "listRuns", "isValidRunId", "readLogTail"],
              "@/server/offline/settings": ["getOfflineSettings"],
            }).map(([name, allowImportNames]) => ({ name, allowImportNames, message: "Phone pages only read from this module." })),
          ],
        },
      ],
    },
  },
  {
    // The Electron shell and the packaging scripts are CommonJS.
    files: ["**/*.cjs"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  // The Liquid Glass kit is vendored and never edited, so linting it could only ever report what we can't change.
  globalIgnores([".next/**", "out/**", "build/**", "release/**", "next-env.d.ts", "electron/node_modules/**", "electron/dist/**", "src/components/liquid-glass/**"]),
]);
