// Lets plain Node import the app's TypeScript, and the shared package's, whose relative imports carry no file
// extension. Node strips the types itself, so what gets timed is the code as written. Of the PC app only its certificates
// can be had this way (pcCertificates): they need nothing of its server but where to keep them, which stays out.
import { statSync } from "node:fs";
import { registerHooks } from "node:module";

const isFile = (url) => statSync(url, { throwIfNoEntry: false })?.isFile() ?? false;

const PC_CERTIFICATES = new URL("../../desktop/src/server/mobile/tls.ts", import.meta.url).href;
const NOTHING = "data:text/javascript,export const readText = null, gatherHome = null, writeAtomic = null;";

registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === PC_CERTIFICATES && !specifier.startsWith("node:")) return { url: NOTHING, format: "module", shortCircuit: true };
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

/** `generateLeafCert` and the rest of what the PC makes certificates with. */
export const pcCertificates = () => import(PC_CERTIFICATES);
