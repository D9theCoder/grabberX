// Lets plain Node import the app's TypeScript, and the shared package's, whose relative imports carry no file
// extension. Node strips the types itself, so what gets timed is the code as written.
import { statSync } from "node:fs";
import { registerHooks } from "node:module";

const isFile = (url) => statSync(url, { throwIfNoEntry: false })?.isFile() ?? false;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts")) {
      const base = new URL(specifier, context.parentURL);
      for (const suffix of ["", ".ts", "/index.ts"]) {
        const url = new URL(base.href + suffix);
        if (url.pathname.endsWith(".ts") && isFile(url)) return { url: url.href, format: "module-typescript", shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

/** A module of the phone app, by its path under `mobile/src`. */
export const app = (path) => import(new URL(`../src/${path}.ts`, import.meta.url).href);
