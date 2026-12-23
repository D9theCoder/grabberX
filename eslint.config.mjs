import { builtinModules } from "node:module";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// `npm run lint` names the code folders itself: the repo root also holds the media library, which ESLint must not walk.
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  { settings: { next: { rootDir: "apps/desktop" } } },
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
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='toLocaleString'][arguments.length=0]",
          message: "Server and browser can speak different languages, and the page then differs from what was sent. Use formatCount.",
        },
      ],
    },
  },
  // Import boundaries. `src/lib` is shared with the browser, so it reaches no layer above it.
  {
    files: ["apps/desktop/src/lib/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [{ group: ["@/server/**", "@/components/**", "@/app/**"], message: "src/lib stays below the app, the components and the server." }] },
      ],
    },
  },
  {
    // Both apps compile the shared package, so it can use nothing that only one of them has. Its tsconfig.json rejects
    // browser and Node globals; this rejects the imports.
    files: ["packages/shared/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: builtinModules,
          patterns: [
            { group: ["node:*", "server-only", "next", "next/*", "react", "react/*", "react-dom", "react-dom/*"], message: "packages/shared runs on the PC, in the browser and on the phone." },
            { group: ["@/*", "@/**", "../../**"], message: "packages/shared imports nothing from an app." },
          ],
        },
      ],
    },
  },
  {
    // A component may name a server type, never load server code.
    files: ["apps/desktop/src/components/**/*.{ts,tsx}"],
    ignores: ["**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/components/liquid-glass/glass-dialog",
              importNames: ["GlassDialogContent"],
              message: "Dialogs are plain in Liquid Glass. Use PlainDialog from @/components/ui/glass.",
            },
          ],
          patterns: [{ group: ["@/server/**"], allowTypeImports: true, message: "Components get server data as props or through a Server Action." }],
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
  globalIgnores(["**/.next/**", "out/**", "build/**", "release/**", "**/next-env.d.ts", "electron/node_modules/**", "electron/dist/**", "apps/mobile/**", "apps/desktop/src/components/liquid-glass/**"]),
]);
