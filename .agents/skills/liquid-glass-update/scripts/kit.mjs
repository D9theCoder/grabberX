// Compares the desktop's Liquid Glass kit with upstream and, with `apply`, takes upstream's files and puts our changes
// back. Run it from anywhere in the repo: `node .agents/skills/liquid-glass-update/scripts/kit.mjs [check|apply]`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://liquidglass.onemorethink.dev";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const KIT = "apps/desktop/src/components/liquid-glass";
const kitPath = (file) => join(ROOT, KIT, file);

const frameCap = (next) => `    if (tooSoon(now, last)) {
      raf = requestAnimationFrame(${next})
      return
    }
`;
const TOO_SOON = "  const tooSoon = createFrameCap()\n";
const FRAME = "  const frame = (now: number) => {\n    raf = 0\n    if (dead) return\n";
/** How the kit opens WebGL. */
const CONTEXT = "glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false })";

const TICK = "  function tick(now: number) {\n    raf = 0\n";

/**
 * Everything in the kit's files that is ours: `find` is upstream's text, which must be there exactly once, and `add`
 * goes right after it (or `replace` in its place). A new change to a kit file has to be added here too.
 */
const CUSTOM = [
  {
    name: "frame cap (createFrameCap)",
    file: "engine.ts",
    edits: [
      {
        find: "// Liquid Glass engine — one shared WebGL2 context",
        replace: "import { createFrameCap } from '@/lib/frame-cap'\nimport { onGraphicsCard } from '@/lib/software-gl'\n\n// Liquid Glass engine — one shared WebGL2 context",
      },
      { find: FRAME, replace: TOO_SOON + FRAME + frameCap("frame") },
    ],
  },
  {
    name: "frame cap (createFrameCap)",
    file: "controls/glass/runtime.ts",
    edits: [
      { find: "import { HANDED_ON, LIGHT, stepSpring", replace: "import { createFrameCap } from '@/lib/frame-cap'\nimport { onGraphicsCard } from '@/lib/software-gl'\nimport { HANDED_ON, LIGHT, stepSpring" },
      { find: TICK, replace: TOO_SOON + TICK + frameCap("tick") },
    ],
  },
  {
    name: "a face can magnify (Settings → Glass → Magnify on Hybrid)",
    file: "engine.ts",
    edits: [
      {
        find: "      vec2 at = uCenter + local;\n",
        replace: "      vec2 at = uCenter + (uMag > 0.0 ? local / (uMag * height(local, bevel) + 1.0) : local);\n",
      },
    ],
  },
  {
    name: "guard faceFrost at sigma=0 (no NaN jagged rim when Hybrid Frost is 0)",
    file: "engine.ts",
    edits: [
      {
        find: "`vec3 faceFrost(vec2 p, float sigma) {\n  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);",
        replace: "`vec3 faceFrost(vec2 p, float sigma) {\n  if (sigma <= 1e-4) return backdrop(toUv(p), 0.0);\n  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);",
      },
    ],
  },
  {
    name: "no program with every part, and none for what opens later on the first draw (Direct3D compiles them for seconds)",
    file: "engine.ts",
    edits: [
      { find: "  const LAST = [EVERY, EVERY & ~FACED]\n", replace: "  // (Ours: none. Direct3D takes over half a minute for the one with a face, and the next page waits for it.)\n  const LAST: number[] = []\n" },
      { find: "        const alike = needs.filter((need) => (need & PARTS.face) === face)\n", replace: "        // (Ours: what only opens later has a program of its own, or the page's glass waits seconds for it.)\n        const alike = needs.filter((need) => (need & PARTS.face) === face && !(need & PARTS.frame))\n" },
    ],
  },
  {
    name: "the engine says whether a program is there (compiled), so a list never opens before its own",
    file: "engine.ts",
    edits: [
      {
        find: "  prepare: (parts?: readonly GlassPart[], later?: boolean) => void\n",
        add: "  /** (Ours.) Whether glass that needs these parts can be drawn at once, without the page standing still for its program. */\n  compiled: (parts: readonly GlassPart[]) => boolean\n",
      },
      {
        find: "  return {\n    prepare,\n",
        add: "    compiled: (parts) => !beside || !!lightest(needOfParts(parts), (p) => !!p.ready || (p.ready === undefined && compiled(p.started))),\n",
      },
    ],
  },
  {
    name: "the plain CSS look without a graphics card (onGraphicsCard)",
    file: "engine.ts",
    edits: [{ find: `const gl = ${CONTEXT}`, replace: `const gl = onGraphicsCard(${CONTEXT})` }],
  },
  {
    name: "the plain CSS look without a graphics card (onGraphicsCard)",
    file: "controls/glass/runtime.ts",
    edits: [{ find: `const context = ${CONTEXT}`, replace: `const context = onGraphicsCard(${CONTEXT})` }],
  },
  {
    name: "glass={false} on GlassButtonGroup",
    file: "glass-button-group.tsx",
    edits: [
      {
        find: "  className?: string\n} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>\n\nexport type GlassButtonGroupItemProps",
        replace:
          "  className?: string\n  /** `false`: no glass is drawn and the group keeps its CSS look. */\n  glass?: boolean\n} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>\n\nexport type GlassButtonGroupItemProps",
      },
      {
        find: "  tempo,\n  className = '',\n  ...rest\n}: GlassButtonGroupProps)",
        replace: "  tempo,\n  className = '',\n  glass: drawn = true,\n  ...rest\n}: GlassButtonGroupProps)",
      },
      { find: "optics={vertical ? STACKED : undefined} />}", replace: "optics={vertical ? STACKED : undefined} disabled={!drawn} />}" },
    ],
  },
  {
    name: "small stand-in pictures (data-glass-src, ADR-33)",
    file: "dom-snapshot.ts",
    edits: [
      {
        find: "      if (!src) return\n      // The element itself when the canvas stays readable",
        replace: `      if (!src) return
      // A stand-in the page names: decoding a full-size photo for every glass over it would stop the page each time.
      if (element.dataset.glassSrc) {
        const small = imageCopy(element.dataset.glassSrc)
        const loaded = isLoaded(small, onStale)
        if (loaded && isClean(small)) return void drawFitted(ctx, small, small.naturalWidth, small.naturalHeight, box, rounded(), style)
        if (!small.complete) return
      }
      // The element itself when the canvas stays readable`,
      },
    ],
  },
];

async function get(path) {
  const answer = await fetch(SITE + path);
  if (!answer.ok) throw new Error(`${SITE}${path} answered ${answer.status}`);
  return answer.text();
}

const lf = (text) => text.replaceAll("\r\n", "\n");
const parts = (version) => version.split(".").map(Number);
const isNewer = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
};
const shaderOf = (engine) => /const FRAGMENT\b[^`]*`([^`]*)`/.exec(engine)?.[1];

function customize(file, text, problems) {
  for (const change of CUSTOM.filter((c) => c.file === file)) {
    for (const { find, add, replace } of change.edits) {
      const found = text.split(find).length - 1;
      if (found !== 1) {
        problems.push(`${file}: "${change.name}" has no place to go. Its anchor is there ${found} times: ${JSON.stringify(find.slice(0, 90))}`);
        continue;
      }
      text = text.replace(find, () => replace ?? find + add);
    }
  }
  return text;
}

const mode = process.argv[2] ?? "check";
if (!["check", "apply"].includes(mode)) throw new Error("Use check or apply.");

const [registry, changelog] = await Promise.all([get("/r/liquid-glass.json").then(JSON.parse), get("/changelog.md")]);
const upstream = new Map(
  registry.files.map((f) => [f.path.replace(/^.*components\/liquid-glass\//, ""), lf(f.content)]),
);
const ours = readdirSync(kitPath(""), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(kitPath("").length).replaceAll("\\", "/").replace(/^\//, ""))
  .sort();

const problems = [];
const changed = [];
for (const file of ours) {
  if (!upstream.has(file)) {
    problems.push(`${file}: upstream has no such file any more.`);
    continue;
  }
  const next = customize(file, upstream.get(file), problems);
  const now = readFileSync(kitPath(file), "utf8");
  if (lf(now) !== next) changed.push({ file, next: now.includes("\r\n") ? next.replaceAll("\n", "\r\n") : next });
  for (const [, from] of next.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
    const target = posix.join(posix.dirname(file), from);
    if (!["", ".ts", ".tsx", "/index.ts"].some((end) => ours.includes(target + end)))
      problems.push(`${file} now imports ${from}, which is not in our folder. Add that file from upstream.`);
  }
}
for (const { name, file } of CUSTOM) if (!ours.includes(file)) problems.push(`${file} is gone, and with it "${name}".`);

const releases = [...changelog.matchAll(/^### v(\d+\.\d+\.\d+)[^\n]*\n([\s\S]*?)(?=^##|(?![\s\S]))/gm)];
const latest = releases[0]?.[1];
const recorded = /liquid-glass` \(upstream's files, version (\d+\.\d+\.\d+)/.exec(readFileSync(join(ROOT, "AGENTS.md"), "utf8"))?.[1];
if (!latest) problems.push("The changelog has no version in the form this script reads.");
if (!recorded) problems.push("AGENTS.md no longer names the kit's version in the form this script reads.");

console.log(`Ours: ${recorded ?? "unknown"}. Upstream: ${latest ?? "unknown"}.`);
if (latest && recorded)
  for (const [entry, version] of releases) if (isNewer(version, recorded)) console.log(`\n${entry.trim()}`);
console.log(changed.length ? `\nFiles that differ from upstream plus our changes:\n${changed.map((c) => `  ${c.file}`).join("\n")}` : "\nEvery file is upstream's plus our changes.");

const engine = changed.find((c) => c.file === "engine.ts");
if (engine && shaderOf(lf(engine.next)) !== shaderOf(lf(readFileSync(kitPath("engine.ts"), "utf8"))))
  console.log("\nThe shader (FRAGMENT in engine.ts) changed. The phone has its own port of it: see step 5 of the skill.");

const installed = (name) => {
  const file = join(ROOT, "node_modules", name, "package.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).version : "not installed";
};
console.log(`\nPackages upstream asks for:\n${(registry.dependencies ?? []).map((d) => `  ${d} (here: ${installed(d.replace(/(?!^)@.*$/, ""))})`).join("\n")}`);
const unused = [...upstream.keys()].filter((file) => !ours.includes(file));
console.log(`\nUpstream files we leave out because nothing uses them: ${unused.join(", ")}`);

if (problems.length) {
  console.error(`\nNeeds a person or an agent to look:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exitCode = 1;
}
if (mode === "apply" && changed.length) {
  if (problems.length) console.error("\nNothing was written.");
  else if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no", "--", KIT], { cwd: ROOT, encoding: "utf8" }).trim()) {
    console.error(`\nNothing was written: ${KIT} has uncommitted changes.`);
    process.exitCode = 1;
  } else {
    for (const { file, next } of changed) writeFileSync(kitPath(file), next);
    console.log(`\nWrote ${changed.length} files. Go on with step 3 of the skill.`);
  }
}
