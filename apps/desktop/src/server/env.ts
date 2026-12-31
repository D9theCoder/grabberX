// No `server-only` import and no node: imports: src/proxy.ts reaches this through hosts.ts and runs
// outside the React Server Components graph.

export const DEFAULT_PORT = 3210;
export const DEFAULT_MOBILE_PORT = 3211;

/**
 * The Electron shell sets GATHER_PACKAGED=1. Only then do missing paths fail loudly, because the
 * `process.cwd()` fallbacks that suit `npm run dev` would point into the install directory, which
 * every update replaces.
 */
export function isPackaged(): boolean {
  return process.env.GATHER_PACKAGED === "1";
}

export function appPort(): number {
  const raw = process.env.GATHER_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`GATHER_PORT must be a port number between 1 and 65535, got "${raw}".`);
  }
  return port;
}

/**
 * The per-launch key the Electron shell makes and sends on every request from its window (`x-gather-local`). With it
 * set, proxy.ts answers nothing else, so another program or Windows user on this PC can't drive the app over loopback.
 * Unset (`npm run dev`, the tests), nothing is checked.
 */
export function localKey(): string | undefined {
  const value = process.env.GATHER_LOCAL_KEY?.trim();
  return value ? value : undefined;
}

export function mobilePort(): number {
  const raw = process.env.GATHER_MOBILE_PORT?.trim();
  if (!raw) return DEFAULT_MOBILE_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === appPort()) {
    throw new Error(`GATHER_MOBILE_PORT must be a port number between 1 and 65535 other than the app port, got "${raw}".`);
  }
  return port;
}

function fromEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function requiredWhenPackaged(name: string): string | undefined {
  const value = fromEnv(name);
  if (value === undefined && isPackaged()) {
    throw new Error(`${name} must be set when grabberX runs as the packaged app.`);
  }
  return value;
}

/** Where run records, settings and logs live. Undefined means "use the dev fallback". */
export function envHome(): string | undefined {
  return requiredWhenPackaged("GATHER_HOME");
}

/** Where account folders live until the user picks one in Settings. */
export function envMediaRoot(): string | undefined {
  return requiredWhenPackaged("GATHER_MEDIA_ROOT");
}

export function envGalleryDl(): string | undefined {
  return requiredWhenPackaged("GATHER_GALLERY_DL");
}

/** Where the tests have the answers of the sites a link is asked about. */
export function envLinksBase(): string | undefined {
  return fromEnv("GATHER_LINKS_BASE");
}

/** Optional ffmpeg binary for pre-building video posters. Missing is fine: a browser captures one instead. */
export function envFfmpeg(): string | undefined {
  return fromEnv("GATHER_FFMPEG");
}

/** The folder with the smooth motion program and libraries. Missing means the player offers no smoothing. */
export function envSmooth(): string | undefined {
  return fromEnv("GATHER_SMOOTH");
}

/** The folder with the program that runs LSFG. Missing means the player offers no LSFG. */
export function envLsfg(): string | undefined {
  return fromEnv("GATHER_LSFG");
}

/** The folder with the program that runs RIFE. Missing means the player offers no RIFE. */
export function envRife(): string | undefined {
  return fromEnv("GATHER_RIFE");
}

/** The folder with the model that compares pictures. Missing means there is no "More like this". */
export function envSimilar(): string | undefined {
  return fromEnv("GATHER_SIMILAR");
}

/** The folder with grabberX's own gallery-dl extractor. Missing means only sites gallery-dl knows can be downloaded. */
export function envExtractors(): string | undefined {
  return fromEnv("GATHER_EXTRACTORS");
}

/** The install directory; a library placed inside it would be lost on update. */
export function envAppDir(): string | undefined {
  return fromEnv("GATHER_APP_DIR");
}

/** Set by the shell from the installed app's version; "dev" when running from source. */
export function appVersion(): string {
  return fromEnv("GATHER_APP_VERSION") ?? "dev";
}
