import { describe } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { galleryItems } from "@grabberx/shared/testing/arbitraries";
import { DRIVE_UPLOADS_MAX, driveSettingsSchema, isDriveSyncableFile } from "./drive";
import { blockCount, SEALED_HEADER_BYTES, SEALED_TAG_BYTES, sealedSize } from "./drive-remote";
import { findDuplicates, hammingHex, informative, sameLength, sameVideo, SIMILAR_BITS, videosToCompare } from "./duplicates";
import type { Fingerprinted } from "./duplicates";
import { mediaKindOf } from "./media-types";
import { calmGlass, GLASS_STYLES, GLASS_SURFACES, glassStyleOf, parseGlassSettings, STANDARD_GLASS, tuneGlass, type GlassFrame } from "./glass-settings";
import { algorithmOf, ALGORITHM_CHOICES, DEFAULT_INTERPOLATION, engineOptions, interpolationSettingsSchema, INTERPOLATION_TARGETS, methodOf, outputFps, SIZE_LIMITS, speedFps, withAlgorithm, withMethod, workingSize } from "./interpolation";
import type { InterpolationTarget } from "./interpolation";
import { clamp, containRect, rubberBand } from "./motion-core";
import { estimateOfflineBytes, OFFLINE_QUALITIES } from "./offline";
import { phoneSmoothSchema, phoneSmoothSettings, phoneSpeedLimit, phoneTarget } from "./phone-smooth";
import { CAPTION_MAX, plainCaption, postMetadataFromJson, readPostMetadata } from "./post-metadata";
import { downloadName, SMOOTH_ID, smoothCacheSchema } from "./smooth-cache";
import { bytesOver, isPcClearable, MB, parseSizeGB, PC_CLEARABLE, PC_LIMITS, PC_STORAGE_IDS, sizeChoices, sizeIndex, sizeInGB } from "./storage";

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
const junk = fc.oneof(fc.anything(), fc.constantFrom(null, "", -1, 1e9));

describe("copies and lookalikes", () => {
  const hash = fc.stringMatching(/^[0-9a-f]{16}$/);
  const flip = (hex: string, bits: number[]) => bits.reduce((value, bit) => value ^ (BigInt(1) << BigInt(bit)), BigInt(`0x${hex}`)).toString(16).padStart(16, "0");
  const files = fc.array(fc.record({ from: fc.nat(3), bits: fc.uniqueArray(fc.nat(63), { maxLength: 6 }), size: fc.integer({ min: 1, max: 5 }) }), { minLength: 2, maxLength: 24 });
  const make = (bases: string[], specs: { from: number; bits: number[]; size: number }[]): Fingerprinted[] =>
    specs.map(({ from, bits, size }, at) => {
      const dhash = flip(bases[from]!, bits);
      return { id: `a/${at}`, account: "a", path: `${at}`, kind: "image", size, addedAt: at, dhash, sha1: `${dhash}${size}` };
    });

  holds("all files of a group look like each other, none is in two, and the best one is kept", [fc.tuple(hash, hash, hash, hash), files], (bases, specs) => {
    const groups = findDuplicates(make(bases, specs));
    const ids = groups.flatMap((group) => group.files.map(({ id }) => id));
    return new Set(ids).size === ids.length && groups.every(({ files: own, match, spare }) =>
      own.length > 1 && own.every((a) => own[0]!.size >= a.size && own.every((b) => a.sha1 === b.sha1 || (informative(a.dhash!) && hammingHex(a.dhash!, b.dhash!) <= SIMILAR_BITS))) &&
      (match === "exact") === own.every(({ sha1 }) => sha1 === own[0]!.sha1) && spare === own.slice(1).reduce((sum, { size }) => sum + size, 0));
  }, { runs: 300 });

  holds("the same bytes are always found together, and so are two pictures at most four bits apart", [hash.filter(informative), fc.uniqueArray(fc.nat(63), { maxLength: SIMILAR_BITS }), fc.nat(9)], (base, bits, size) => {
    const [a, b] = make([base, base], [{ from: 0, bits: [], size: size + 1 }, { from: 0, bits, size: size + 1 }]) as [Fingerprinted, Fingerprinted];
    const twin = { ...a, id: "a/twin", dhash: undefined };
    return findDuplicates([a, twin])[0]?.match === "exact" && (!informative(b.dhash!) || findDuplicates([a, b]).length === 1);
  }, { runs: 500 });

  const clip = fc.record({ from: fc.nat(2), cut: fc.option(fc.nat(3), { nil: undefined }), bits: fc.uniqueArray(fc.nat(63), { maxLength: 5 }), late: fc.nat(20), wide: fc.boolean() });
  const moments = fc.uniqueArray(hash.filter(informative), { minLength: 4, maxLength: 4 });
  const film = (bases: string[][], { from, cut, bits, late, wide }: { from: number; cut?: number; bits: number[]; late: number; wide: boolean }, at: number): Fingerprinted => ({
    id: `a/${at}`, account: "a", path: `${at}`, kind: "video", size: at + 1, addedAt: at, duration: 10 + late / 10, width: wide ? 1920 : 720, height: wide ? 1080 : 1280,
    moments: bases[from]!.map((base, index) => (index === cut ? flip(base, Array.from({ length: 64 }, (_, bit) => bit)) : flip(base, bits))).join(""),
  });
  holds("videos of a group are all as long as each other and look alike, whatever chain led there", [fc.tuple(moments, moments, moments), fc.array(clip, { minLength: 2, maxLength: 12 })], (bases, specs) =>
    findDuplicates(specs.map((spec, at) => film(bases, spec, at))).every(({ match, files: own }) => match === "similar" && own.every((a) => own.every((b) => a === b || sameVideo(a, b)))), { runs: 300 });
  const apart = moments.filter((all) => all.every((one, at) => all.every((other, index) => index === at || hammingHex(one, other) > 24)));
  holds("one video in two encodings is found, also with a cut at one of the moments, and is among those to look at", [apart, clip, fc.nat(3), fc.uniqueArray(fc.nat(63), { maxLength: 7 })], (base, spec, late, bits) => {
    const [a, b] = [film([base, base, base], { ...spec, cut: undefined, bits: [] }, 0), film([base, base, base], { ...spec, bits, late: spec.late + late }, 1)];
    return findDuplicates([a, b]).length === 1 && videosToCompare([a, b]).size === 2;
  }, { runs: 300 });
  holds("a video is looked at exactly when another is as long", [fc.array(fc.record({ duration: fc.option(fc.integer({ min: 1, max: 40 }).map((tenths) => tenths / 10), { nil: undefined }), width: fc.constantFrom(720, 1280), height: fc.constant(720) }), { maxLength: 15 })], (videos) => {
    const found = videosToCompare(videos);
    return videos.every((video) => found.has(video) === videos.some((other) => other !== video && sameLength(video, other)));
  }, { runs: 300 });
  holds("a video of one colour matches nothing, and one that stands still only what is almost its copy", [hash, fc.uniqueArray(fc.nat(63), { maxLength: 7 }), fc.nat(3)], (still, bits, late) => {
    const same = [[still, still, still, still]];
    const found = findDuplicates([film(same, { from: 0, bits: [], late: 0, wide: true }, 0), film(same, { from: 0, bits, late, wide: true }, 1)]).length === 1;
    const telling = informative(still) && informative(flip(still, bits));
    return found === (telling && bits.length <= 3 && late <= 1);
  }, { runs: 300 });
});

describe("a post's own words", () => {
  const caption = fc.array(fc.oneof(fc.string({ unit: "grapheme", maxLength: 20 }), fc.constantFrom("<br>", "<p>", "</p>", "&lt;", "&amp;", "&amp;lt;b&amp;gt;", "&#x1F600;", "\r\n", "\n\n\n", "<", ">", "a".repeat(CAPTION_MAX))), { maxLength: 12 }).map((parts) => parts.join(""));
  holds("a phone shows the caption exactly as the PC read it", [caption], (raw) => {
    const read = postMetadataFromJson(JSON.stringify({ category: "pixiv", caption: raw, id: 12345 }));
    const sent = readPostMetadata(JSON.parse(JSON.stringify(read)));
    return JSON.stringify(sent) === JSON.stringify(read) && (read?.caption ?? "").length <= CAPTION_MAX + 1 && !/\n{3}|\r/.test(read?.caption ?? "");
  }, { runs: 500 });
  holds("a caption is one text, never empty", [caption], (raw) => plainCaption(raw) === null || plainCaption(raw)!.trim() !== "");
  holds("a post's link always goes to its own site, over https", [fc.constantFrom("twitter", "reddit", "bluesky", "tiktok", "instagram"), fc.oneof(fc.webUrl(), fc.constantFrom("javascript:alert(1)", "https://x.com.evil.example/a", "https://user:pw@x.com/a", "http://x.com/a")), fc.string(), fc.bigInt({ min: BigInt(1), max: BigInt(2) ** BigInt(63) })], (category, post_url, name, id) => {
    const url = postMetadataFromJson(`{"category":"${category}","date":1700000000,"post_url":${JSON.stringify(post_url)},"tweet_id":${id},"author":${JSON.stringify({ name })},"permalink":${JSON.stringify(name)}}`)?.url;
    return url == null || (/^https:\/\/([a-z0-9-]+\.)*(x\.com|twitter\.com|reddit\.com|bsky\.app|tiktok\.com|instagram\.com)\//.test(url) && (category !== "twitter" || url.endsWith(`/${id}`)));
  }, { runs: 300 });
});

describe("glass", () => {
  const surface = fc.constantFrom(...GLASS_SURFACES.map(({ value }) => value));
  const settings = fc.record({ surface, transparency: fc.integer({ min: 0, max: 100 }), frost: fc.nat(200), edge: fc.nat(200), blur: fc.nat(20), bend: fc.nat(200), bendStyle: fc.constantFrom("rim" as const, "bezel" as const, "radial" as const), fringe: fc.nat(100), magnify: fc.nat(100), saturation: fc.nat(200), shine: fc.nat(200), shadow: fc.nat(200), tint: fc.option(fc.stringMatching(/^#[0-9a-f]{6}$/)), pointerLight: fc.boolean(), stretch: fc.boolean(), merge: fc.boolean(), tempo: fc.constantFrom("default" as const, "quick" as const), limitFrames: fc.boolean(), followSystem: fc.boolean(), version: fc.constant(2 as const) });
  const frame = fc.record({ frost: fc.double({ min: 0, max: 1, noNaN: true }), hx: fc.integer({ min: 8, max: 900 }), hy: fc.integer({ min: 8, max: 400 }), blur: fc.nat(8) }).map(({ frost, hx, hy, blur }) => ({ hx, hy, shadow: 0.4, cursorLight: true, pointerLight: true, tune: { rim: 1, fresnel: 1, reflection: 1, caustic: 1, saturation: 1 }, frame: { shine: 0.2, sheen: 0.1, hairline: 0.4 }, refraction: { refract: 40, magnify: 0.1, dispersion: 0.05, frost, blur, radial: undefined, bezel: undefined } }));

  holds("less transparency, asked of Windows, makes glass more solid and never less blurred, unless it is told not to follow", [settings, fc.boolean()], (own, reduced) => {
    const calm = calmGlass(own, reduced);
    if (!reduced || !own.followSystem) return calm === own;
    const { transparency, frost, blur, ...rest } = calm;
    return transparency <= Math.min(own.transparency, 10) && frost >= own.frost && blur >= own.blur && JSON.stringify({ ...own, transparency, frost, blur }) === JSON.stringify({ ...own, ...rest, transparency, frost, blur });
  });

  holds("glass follows Windows' transparency only as chosen since that starts off", [settings], (own) => {
    const before: Record<string, unknown> = { ...own };
    delete before.version;
    return !STANDARD_GLASS.followSystem && !parseGlassSettings(JSON.stringify(before)).followSystem && parseGlassSettings(JSON.stringify(own)).followSystem === own.followSystem;
  });

  const part = fc.double({ min: 0, max: 1, noNaN: true });
  const faced = fc.tuple(frame, fc.record({ dark: fc.boolean(), lift: part, gain: part, curve: part, saturation: fc.constantFrom<number>(1.2, 1.3), bezel: fc.integer({ min: 2, max: 20 }), pull: part, share: fc.constantFrom(undefined, 0.4, 1), frost: fc.constantFrom(undefined, 10), kitLight: fc.constantFrom(undefined, 0.6), split: fc.constantFrom(undefined, 0) })).map(([piece, face]) => ({
    ...piece,
    color: [0, 0, 0] as readonly number[],
    face: { gamma: 1.4, shine: 0.3, sheen: 0.1, follow: 1, shadow: { y: 7, sigma: 2, alpha: 0.05 }, tint: undefined as { color: [number, number, number]; alpha: number } | undefined, ...face },
    refraction: { ...piece.refraction, frost: 0, blur: 10 },
  }));

  holds("the standard settings leave every piece as the kit made it", [fc.oneof(frame, faced), surface], (piece, surface) => {
    const same = tuneGlass(piece, { ...STANDARD_GLASS, surface });
    const face = "face" in piece ? piece.face : undefined;
    const drawn = "face" in same ? { ...same, face: { ...same.face, frost: face?.frost === undefined && same.face.frost === 10 ? undefined : same.face.frost } } : same;
    const sorted = (value: unknown): unknown => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, own]) => [key, sorted(own)])) : value);
    return JSON.stringify(sorted(drawn)) === JSON.stringify(sorted(piece)) && same !== piece;
  });
  const lit = fc.tuple(part, part, part).map((rgb) => rgb as [number, number, number]);
  holds("light liquid glass isn't shaded grey at any setting, and dark glass, the other types and what lies in a lens keep the kit's shading", [frame, settings, lit, fc.boolean()], (piece, own, color, front) => {
    const drawn = tuneGlass({ ...piece, color, refraction: { ...piece.refraction, front } }, own);
    const light = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] > 0.5;
    const cleaned = own.surface === "liquid" && light && !front;
    const tune = drawn.tune as { reflection: number; inner?: number };
    return cleaned ? tune.reflection === 0 && tune.inner! <= 0.2 && (drawn as GlassFrame).outline!.alpha > 0 : near(tune.reflection, own.shine / 100) && tune.inner === undefined && (drawn as GlassFrame).outline === undefined;
  });
  holds("a button with a list in it is never darker than dark liquid glass, and no other glass is changed for it", [frame, settings, lit, fc.boolean()], (piece, own, color, lists) => {
    const drawn = tuneGlass({ ...piece, frame: undefined, color, ...(lists && { blob: undefined }) } as GlassFrame, { ...own, tint: null }).color!;
    const floored = lists && own.surface === "liquid" && 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2] <= 0.5;
    return color.every((part, at) => (floored ? drawn[at]! >= 0x2c / 255 && drawn[at]! >= part : drawn[at] === part));
  });
  holds("every setting reaches hybrid and frosted glass too, and the milky panels of liquid: one tone at 0, no tone at 100, and the rest in proportion", [faced, settings, surface], (given, own, kind) => {
    // Only a control that turns into its list has a part of a face, and in Liquid no control has one.
    const piece = kind === "liquid" ? { ...given, face: { ...given.face, share: undefined } } : given;
    const hybrid = { ...own, surface: kind };
    const tint = own.tint === null ? undefined : ([1, 3, 5].map((at) => parseInt(own.tint!.slice(at, at + 2), 16) / 255) as [number, number, number]);
    const at = (transparency: number) => tuneGlass(piece, { ...hybrid, transparency });
    const [solid, clear, drawn] = [at(0).face!, at(100).face!, at(own.transparency).face!] as const;
    const { face } = piece;
    const frost = own.frost / 10 + (kind === "liquid" ? own.blur : 0);
    return near(solid.gain, 0) && near(solid.curve, 0) && near(solid.lift, face.dark ? 0.2 : 1) && near(clear.lift, 0) && near(clear.gain, 1) && near(clear.curve, 0) &&
      (tint ? solid.tint!.alpha <= 0.5 && solid.tint!.alpha >= drawn.tint!.alpha && near(clear.tint!.alpha, 0) && JSON.stringify(drawn.tint!.color) === JSON.stringify(tint) : drawn.tint === undefined) &&
      near(drawn.frost!, frost) && near(at(own.transparency).refraction!.blur!, frost) && near(drawn.bezel, (face.bezel * own.edge) / 100) && near(drawn.pull, (face.pull * own.bend) / 100) &&
      near(drawn.split ?? 0, own.fringe / 200) && near(at(own.transparency).refraction!.magnify, 0.1 + own.magnify / 250) && near(drawn.shine, (0.3 * own.shine) / 100) && near(drawn.sheen, (0.1 * own.shine) / 100) &&
      near(drawn.shadow.alpha, (0.05 * own.shadow) / 100) && drawn.follow === (own.pointerLight ? 1 : 0) && (own.saturation > 0 || drawn.saturation === 0);
  });
  holds("glass saved before there was a choice is hybrid, in the same style", [fc.constantFrom(...GLASS_STYLES)], ({ value, transparency, blur }) => {
    const read = parseGlassSettings(JSON.stringify({ transparency, blur }));
    return read.surface === "hybrid" && glassStyleOf(read) === value;
  });
  holds("a style is the same style in every type of glass", [fc.constantFrom(...GLASS_STYLES), settings, surface], ({ value, transparency, blur, frost }, own, surface) => glassStyleOf({ ...own, transparency, blur, frost, surface }) === value);
  holds("saved choices are read back, and a broken one falls back alone", [settings, fc.constantFrom("surface", "transparency", "blur", "bendStyle", "tint", "merge", "tempo", "limitFrames"), fc.jsonValue()], (own, key, value) => {
    const saved = parseGlassSettings(encodeURIComponent(JSON.stringify(own)));
    const broken = parseGlassSettings(JSON.stringify({ ...own, [key]: { value } }));
    const rest = ({ [key as "blur"]: _, ...others }: typeof STANDARD_GLASS) => JSON.stringify(others);
    return JSON.stringify(saved) === JSON.stringify(own) && rest(broken) === rest(own) && JSON.stringify(broken[key as "blur"]) === JSON.stringify(STANDARD_GLASS[key as "blur"]);
  });
  holds("settings saved before the frame limit had its own name don't hold the glass back, and keep the rest", [settings, fc.boolean()], ({ limitFrames: _, tempo: __, ...own }, highRefresh) => {
    const read = parseGlassSettings(JSON.stringify({ ...own, highRefresh }));
    return !read.limitFrames && read.tempo === "default" && !("highRefresh" in read) && Object.entries(own).every(([key, value]) => read[key as "blur"] === value);
  });
  holds("every setting reaches every piece of liquid glass: solid at 0, clear at 100, and never more see-through when turned down", [frame, settings, fc.nat(100)], (piece, chosen, less) => {
    const own = { ...chosen, surface: "liquid" as const };
    const at = (transparency: number) => tuneGlass(piece, { ...own, transparency }).refraction!;
    const [lower, higher] = [Math.min(less, own.transparency), Math.max(less, own.transparency)];
    const drawn = tuneGlass(piece, own);
    return near(at(0).frost, 1) && near(at(100).frost, 0) && at(lower).frost >= at(higher).frost - 1e-9 && at(own.transparency).blur === piece.refraction.blur + own.blur &&
      near(drawn.shadow, (0.4 * own.shadow) / 100) && near(drawn.tune.rim, own.shine / 100) && near(drawn.frame.shine, (0.2 * own.shine) / 100) && near(drawn.frame.sheen, (0.1 * own.shine) / 100) && drawn.frame.hairline === 0.4 && (own.pointerLight || !drawn.cursorLight) && (own.bend > 0 || drawn.refraction!.refract === 0);
  });
});

describe("smooth motion", () => {
  const target = fc.constantFrom<InterpolationTarget>(...INTERPOLATION_TARGETS);
  const fps = fc.constantFrom(23.976, 24, 25, 29.97, 30, 50, 59.94, 60, 120);
  const screen = fc.constantFrom(60, 75, 90, 120, 144, 165, 240);

  holds("whatever was saved gives settings that work, and one bad field never loses the rest", [fc.oneof(junk, fc.record({ engine: junk, target: junk, matchSpeed: junk, values: junk, extra: junk, preset: fc.constant("best") })), target], (saved, wanted) => {
    const read = interpolationSettingsSchema.catch(DEFAULT_INTERPOLATION).parse(saved);
    const kept = interpolationSettingsSchema.parse({ engine: "rife", target: wanted, motion: 7 });
    return ["svpflow", "lsfg", "rife4"].includes(read.engine) && JSON.parse(engineOptions(read, 24).smooth).rate !== undefined && kept.engine === "svpflow" && kept.target === wanted && kept.motion === "search";
  }, { runs: 300 });

  holds("a video never loses frames, and gets the rate that was asked for", [target, fps, screen], (wanted: InterpolationTarget, own: number, hz: number) => {
    const out = outputFps({ target: wanted }, own, hz);
    const aim = wanted === "x2" ? own * 2 : wanted === "screen" ? hz : Number(wanted);
    return out >= own && (own >= aim - 0.5 ? out === own : near(out, aim));
  });

  holds("in slow motion the screen gets as many frames a second as at full speed, within the limit", [target, fps, screen, fc.constantFrom(0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3), fc.constantFrom(240, 480, 600)], (wanted: InterpolationTarget, own: number, hz: number, speed: number, limit: number) => {
    const rate = speedFps({ target: wanted }, own, hz, speed, limit);
    const aim = wanted === "x2" ? own * 2 : wanted === "screen" ? hz : Number(wanted);
    return rate === null ? Math.min(limit, aim / speed) <= own + 0.5 : rate <= limit && rate > own && (rate === limit || near(rate * speed, aim));
  }, { runs: 300, examples: [["x2", 60, 60, 0.1, 240]] });

  holds("the size worked on is even, not larger than the video, within the limit, and of its shape", [fc.constantFrom(...SIZE_LIMITS), fc.integer({ min: 64, max: 7680 }), fc.integer({ min: 64, max: 7680 })], (limit, width, height) => {
    const size = workingSize(limit, width, height);
    const short = limit === "full" ? Infinity : Number(limit);
    return size.width % 2 === 0 && size.height % 2 === 0 && size.width <= width + 1 && size.height <= height + 1 && Math.min(size.width, size.height) <= short + 1 && Math.max(size.width, size.height) <= (short * 16) / 9 + 2 && Math.abs(size.width - (size.height * width) / height) <= 2 * Math.max(1, width / height) + 2;
  }, { runs: 300 });

  holds("choosing an algorithm or a method is choosing that one", [fc.constantFrom(...ALGORITHM_CHOICES.map(({ id }) => id)), fc.constantFrom(1, 2, 11, 13, 21, 22, 23)], (id, method) => algorithmOf(withAlgorithm(DEFAULT_INTERPOLATION, id)) === id && methodOf(withMethod(DEFAULT_INTERPOLATION, method)) === method);

  holds("a phone picks its own algorithm, rate and matching; the rest stays the PC's, and gone algorithms get the block search", [fc.constantFrom("search", "nvof", "lsfg", "lsfg4", "rife4", "rife", "ema"), target, fc.constantFrom("0", "1"), fc.option(fc.constantFrom("240", "480", "600", "999"), { nil: undefined }), screen, fc.constantFrom("3.1", "4")], (method, wanted, match, limit, hz, lsfgVersion) => {
    const ask = phoneSmoothSchema.parse({ account: "a", path: "b.mp4", method, target: wanted, match, screen: "120", ...(limit ? { limit } : {}) });
    const own = phoneSmoothSettings({ ...DEFAULT_INTERPOLATION, lsfgVersion, preset: "best", size: "full" }, ask);
    const shown = phoneTarget(wanted, hz);
    return algorithmOf(own) === (method === "rife" || method === "ema" ? "search" : method) && own.preset === "best" && own.size === "full" && own.matchSpeed === (match === "1") && phoneSpeedLimit(ask) <= 600 && (["x2", "screen"].includes(shown) || Number(shown) <= hz);
  });
});

describe("what is stored", () => {
  holds("a limit of any size is read, and the slider shows the one that is set", [fc.constantFrom(...Object.values(PC_LIMITS)), fc.integer({ min: 1, max: 4_000_000 }), fc.option(fc.integer({ min: 0, max: 2e12 }))], (range, mb, room) => {
    const own = Math.min(range.maxMB, Math.max(range.minMB, mb));
    const choices = sizeChoices(range, own, room);
    const typed = parseSizeGB(sizeInGB(own), range);
    return choices.includes(own) && choices[sizeIndex(choices, own)] === own && choices.every((choice, at) => choice >= range.minMB && choice <= range.maxMB && (at === 0 || choice > choices[at - 1]!)) && !("error" in typed) && Math.abs(typed.mb - own) <= 6;
  }, { runs: 300 });
  holds("only what is over a limit has to go", [fc.nat(9e9), fc.integer({ min: 1, max: 9000 })], (used, limit) => bytesOver(used, limit) === Math.max(0, used - limit * MB));
  holds("the library, its archives, the keys and the records can never be cleared", [fc.constantFrom(...PC_STORAGE_IDS)], (id) => isPcClearable(id) === (PC_CLEARABLE as readonly string[]).includes(id) && !(isPcClearable(id) && ["appData", "driveKept"].includes(id)));
  holds("one processed-video setting that can't be read never loses the others", [fc.jsonValue(), fc.integer({ min: 1, max: 100 }), fc.nat(60)], (bad, limitGB, days) => {
    const read = smoothCacheSchema.parse({ keep: { bad }, limitGB, days });
    return read.limitGB === limitGB && read.days === days && typeof read.keep === "boolean";
  });
  holds("a saved copy's name suits any file system", [fc.string({ unit: "grapheme", maxLength: 40 }), fc.string({ unit: "grapheme", maxLength: 20 })], (path, made) => /^[\w.()-]+\.mp4$/.test(downloadName(path, made)) && !SMOOTH_ID.test(path));
  holds("a smaller copy is guessed smaller, and the original is the original", [fc.constantFrom("image" as const, "video" as const), fc.integer({ min: 0, max: 9e8 }), fc.option(fc.tuple(fc.integer({ min: 1, max: 9000 }), fc.integer({ min: 1, max: 9000 })), { nil: undefined }), fc.option(fc.integer({ min: 0, max: 4000 }), { nil: undefined }), fc.constantFrom(...OFFLINE_QUALITIES)], (kind, size, shape, duration, quality) => {
    const guess = estimateOfflineBytes({ kind, size, width: shape?.[0], height: shape?.[1], duration }, quality);
    return guess <= size && (size === 0 || guess > 0) && (quality !== "original" || guess === size);
  }, { runs: 300 });
  holds("only finished photos and videos go to Drive: never the archive, a part file or a note", [galleryItems(5), fc.constantFrom("archive.sqlite3", "archive.sqlite3-journal", "a.jpg.part", ".hidden.jpg", "a.jpg.json", "notes.txt")], (items, other) => items.every(({ name }) => isDriveSyncableFile(name) && mediaKindOf(name) !== null) && !isDriveSyncableFile(other));
  holds("an encrypted file is its blocks, each with its seal, after one header", [fc.nat(1e10), fc.nat(60_000), fc.constantFrom(65_536, 1 << 20)], (size, thumbBytes, blockBytes) => {
    const blocks = blockCount({ size, thumbBytes, blockBytes });
    return blocks >= 1 && (blocks - 1) * blockBytes < Math.max(1, size) && blocks * blockBytes >= size && sealedSize({ size, thumbBytes, blockBytes }) === SEALED_HEADER_BYTES + thumbBytes + size + blocks * SEALED_TAG_BYTES;
  });
  holds("Drive's settings hold whatever was saved, and never more uploads at once than Google takes", [junk, fc.integer({ min: -4, max: 500 })], (saved, uploads) => {
    const read = driveSettingsSchema.safeParse({ enabled: saved, uploadConcurrency: uploads });
    return !read.success || (read.data.uploadConcurrency <= DRIVE_UPLOADS_MAX && read.data.uploadConcurrency >= 1);
  });
});

describe("motion", () => {
  holds("a picture is shown whole, centred and in its own shape", [fc.integer({ min: 1, max: 3000 }), fc.integer({ min: 1, max: 3000 }), fc.double({ min: 0.1, max: 10, noNaN: true })], (width, height, aspect) => {
    const rect = containRect({ left: 5, top: 7, width, height }, aspect);
    return rect.width <= width + 1e-6 && rect.height <= height + 1e-6 && near(rect.width / rect.height, aspect) && (near(rect.width, width) || near(rect.height, height)) && near(rect.left - 5, width - rect.width - (rect.left - 5));
  });
  holds("a drag past the edge resists: always less than the finger, never past the window, the same both ways", [fc.double({ min: 0, max: 5000, noNaN: true }), fc.integer({ min: 1, max: 3000 })], (offset, dimension) => {
    const shown = rubberBand(offset, dimension);
    return shown >= 0 && shown <= offset * 0.55 + 1e-6 && shown < dimension && near(rubberBand(-offset, dimension), -shown) && clamp(offset, 0, dimension) <= dimension;
  });
});
