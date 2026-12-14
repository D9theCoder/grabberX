// Lets plain Node import the app's TypeScript: "@/..." is the PC app's src, "@grabberx/shared/..." the shared
// package's, and imports carry no file extension.
// Node strips the types itself, so what gets timed is the code as written.
import { statSync } from "node:fs";
import { registerHooks } from "node:module";

const shared = new URL("../../src/", import.meta.url);
const sharedPackage = new URL("../../packages/shared/src/", import.meta.url);
const PACKAGE_PREFIX = "@grabberx/shared/";
const isFile = (url) => statSync(url, { throwIfNoEntry: false })?.isFile() ?? false;

registerHooks({
  resolve(specifier, context, next) {
    const base = specifier.startsWith("@/")
      ? new URL(specifier.slice(2), shared)
      : specifier.startsWith(PACKAGE_PREFIX)
        ? new URL(specifier.slice(PACKAGE_PREFIX.length), sharedPackage)
        : specifier.startsWith(".") && context.parentURL?.endsWith(".ts")
          ? new URL(specifier, context.parentURL)
          : null;
    if (base) {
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
