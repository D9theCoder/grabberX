import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${here("../src")}/` },
      { find: /^@grabberx\/shared\//, replacement: `${here("../packages/shared/src")}/` },
      { find: /^zod$/, replacement: here("./node_modules/zod/index.js") },
    ],
  },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
