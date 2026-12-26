/** Paints glass with CanvasKit, Skia built for Node: the same layers as LensLayers.kt, with the app's own shader on top. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { AROUND_SCALE, kindOf, lensOf, meltTogether, pieceOf, SHADERS_OF, uniformsOf } from "./app-glass.mjs";

const require = createRequire(import.meta.url);
const ck = await require("canvaskit-wasm")();
/** DOWNSAMPLE in LensLayers.kt: a soft frost is worked out at a quarter of the size. */
const DOWNSAMPLE = 4;
/** px beyond a band that are worked out with it. */
const SPARE = 120;

const effects = Object.fromEntries(
  Object.entries(SHADERS_OF).map(([kind, text]) => [
    kind,
    ck.RuntimeEffect.Make(text, (problem) => {
      throw new Error(`The ${kind} shader does not compile:\n${problem}`);
    }),
  ]),
);

const font = (weight) => ck.Typeface.MakeTypefaceFromData(new Uint8Array(readFileSync(require.resolve(`@expo-google-fonts/inter/${weight}/Inter_${weight}.ttf`))).buffer);
const TYPEFACES = { regular: font("400Regular"), bold: font("700Bold") };

/** Skia wants every value of every uniform in one row, in its own order. */
function inOrder(effect, told) {
  const values = [];
  const unknown = new Set(told.keys());
  for (let i = 0; i < effect.getUniformCount(); i++) {
    const name = effect.getUniformName(i);
    const { slot, columns, rows } = effect.getUniform(i);
    const value = told.get(name);
    if (!value || value.length !== columns * rows) throw new Error(`The Kotlin gives "${name}" ${value?.length ?? 0} values, and the shader takes ${columns * rows}.`);
    value.forEach((each, k) => (values[slot + k] = each));
    unknown.delete(name);
  }
  if (unknown.size > 0) throw new Error(`The Kotlin sets ${[...unknown].join(", ")}, which the shader doesn't have.`);
  return values;
}

export const color = (text, alpha = 1) => ck.multiplyByAlpha(ck.parseColorString(text), alpha);
const colorOfInt = (value) => ck.Color((value >> 16) & 255, (value >> 8) & 255, value & 255, 1);

/** A picture being painted, in dp. What is painted before a piece of glass is what the glass looks through. */
export class Sheet {
  /** Only the glass between `from` and `to` (dp from the top) is worked out: several sheets can share the work. */
  constructor(width, height, { density, dark, settings, screen, from = 0, to = height }) {
    Object.assign(this, { width, height, density, dark, settings, screen });
    this.band = [Math.round(from * density), Math.round(to * density)];
    this.surface = ck.MakeSurface(Math.round(width * density), Math.round(height * density));
    this.canvas = this.surface.getCanvas();
    this.paint = new ck.Paint();
    this.paint.setAntiAlias(true);
  }

  #filled(fill, draw) {
    this.paint.setColor(typeof fill === "string" ? color(fill) : fill);
    this.canvas.save();
    this.canvas.scale(this.density, this.density);
    draw(this.canvas, this.paint);
    this.canvas.restore();
  }
  rect(x, y, width, height, fill, radius = 0) {
    this.#filled(fill, (canvas, paint) => canvas.drawRRect(ck.RRectXY(ck.XYWHRect(x, y, width, height), radius, radius), paint));
  }
  circle(x, y, radius, fill) {
    this.#filled(fill, (canvas, paint) => canvas.drawCircle(x, y, radius, paint));
  }
  gradient(x, y, width, height, from, to) {
    const shader = ck.Shader.MakeLinearGradient([x, y], [x + width, y + height], [color(from), color(to)], null, ck.TileMode.Clamp);
    this.paint.setShader(shader);
    this.#filled("#ffffff", (canvas, paint) => canvas.drawRect(ck.XYWHRect(x, y, width, height), paint));
    this.paint.setShader(null);
    shader.delete();
  }
  /** `x` is the middle of the text, or its start with `start`. `y` is its baseline. */
  text(x, y, words, { size = 11, fill = this.dark ? "#f5f5f7" : "#1d1d1f", bold = false, start = false } = {}) {
    const face = new ck.Font(TYPEFACES[bold ? "bold" : "regular"], size);
    face.setSubpixel(true);
    face.setHinting(ck.FontHinting.None);
    const wide = start ? 0 : face.getGlyphWidths(face.getGlyphIDs(words)).reduce((sum, each) => sum + each, 0);
    this.#filled(fill, (canvas, paint) => canvas.drawText(words, x - wide / 2, y, paint, face));
    face.delete();
  }
  image(bytes) {
    const image = ck.MakeImageFromEncoded(bytes);
    if (!image) throw new Error("That picture can't be read.");
    this.canvas.drawImageRect(image, ck.XYWHRect(0, 0, image.width(), image.height()), ck.XYWHRect(0, 0, this.width * this.density, this.height * this.density), this.paint);
    image.delete();
  }

  /**
   * Glass over what has been painted so far, each with its middle at (x, y) dp. Pieces given together don't see each other,
   * as in the app, and with `melt` they run into each other where they are close.
   */
  glass(pieces, { melt = false, settings = this.settings } = {}) {
    const made = pieces.map((piece) => {
      const one = pieceOf(piece, { settings, dark: this.dark, density: this.density, screen: this.screen });
      return { ...one, at: { x: piece.x * this.density, y: piece.y * this.density } };
    });
    if (melt && settings.merge) meltTogether(made);
    const behind = this.surface.makeImageSnapshot();
    for (const one of made) this.#draw(one, behind);
    behind.delete();
  }

  /** `record` and `replay` of LensLayers.kt. */
  #draw(one, behind) {
    const { width, height, at, scale: swell, piece } = one;
    const lens = lensOf(one);
    const { padX, padTop, padBottom, around, aroundSigma, face } = lens;
    const reach = (part) => (height / 2 + part) * swell;
    if (at.y + reach(padBottom) < this.band[0] || at.y - reach(padTop) > this.band[1]) return;
    const layerWidth = width + 2 * padX;
    const layerHeight = height + padTop + padBottom;
    // A button on a page has one colour behind it and nothing else, and so has a lens that covers all it lies on.
    const blank = lens.opaque || (piece.ground && !piece.lens);
    /** What is behind the glass, in the glass's own px, whatever scales it. */
    const paintBehind = (canvas) => {
      if (blank) return;
      canvas.translate(width / 2, height / 2);
      canvas.scale(1 / swell, 1 / swell);
      canvas.drawImage(behind, -at.x, -at.y, null);
    };
    const layer = (w, h, draw) => {
      const surface = ck.MakeSurface(w, h);
      const canvas = surface.getCanvas();
      canvas.clear(colorOfInt(lens.surface));
      draw(canvas);
      const image = surface.makeImageSnapshot();
      surface.delete();
      return image;
    };

    const below = around > 0 ? Math.ceil((layerHeight + 2 * around) / AROUND_SCALE) : 0;
    const blurred = (image, size, deviation) => {
      const filter = ck.ImageFilter.MakeBlur(deviation, deviation, ck.TileMode.Clamp, null);
      const paint = new ck.Paint();
      paint.setImageFilter(filter);
      const soft = layer(...size, (canvas) => canvas.drawImage(image, 0, 0, paint));
      for (const each of [paint, filter]) each.delete();
      return soft;
    };
    /** What lies further around it, small, for the light on the rim of Hybrid glass. */
    const surroundings = () => {
      const size = [Math.ceil((layerWidth + 2 * around) / AROUND_SCALE), below];
      const sharp = layer(...size, (canvas) => {
        canvas.scale(1 / AROUND_SCALE, 1 / AROUND_SCALE);
        canvas.translate(padX + around, padTop + around);
        paintBehind(canvas);
      });
      if (aroundSigma < 1) return sharp;
      const soft = blurred(sharp, size, aroundSigma / AROUND_SCALE);
      sharp.delete();
      return soft;
    };
    const main = (canvas, draw) => {
      canvas.save();
      if (around > 0) canvas.clipRect(ck.LTRBRect(0, 0, layerWidth, layerHeight), ck.ClipOp.Intersect, false);
      draw();
      canvas.restore();
      if (around === 0) return;
      const image = surroundings();
      canvas.drawImage(image, 0, layerHeight, null);
      image.delete();
    };
    const sigma = lens.opaque ? 0 : lens.blurSigma;
    let content;
    if (sigma >= 0.5) {
      const scale = sigma >= DOWNSAMPLE ? DOWNSAMPLE : 1;
      const small = [Math.ceil(layerWidth / scale), Math.ceil(layerHeight / scale)];
      let sharp = layer(...small, (canvas) => {
        canvas.scale(1 / scale, 1 / scale);
        canvas.translate(padX, padTop);
        paintBehind(canvas);
      });
      if (face && face.gamma !== 1) {
        const plain = sharp;
        const child = plain.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Nearest, ck.MipmapMode.None);
        const shader = effects.gamma.makeShaderWithChildren([face.gamma], [child]);
        sharp = layer(...small, (canvas) => {
          const paint = new ck.Paint();
          paint.setShader(shader);
          canvas.drawPaint(paint);
          paint.delete();
        });
        for (const each of [plain, child, shader]) each.delete();
      }
      const frost = blurred(sharp, small, sigma / scale);
      content = layer(layerWidth, layerHeight + below, (canvas) => {
        main(canvas, () => {
          canvas.scale(scale, scale);
          canvas.drawImageOptions(frost, 0, 0, ck.FilterMode.Linear, ck.MipmapMode.None, null);
          if (lens.sharp <= 0) return;
          canvas.scale(1 / scale, 1 / scale);
          const share = new ck.Paint();
          share.setAlphaf(lens.sharp);
          canvas.saveLayer(share);
          canvas.translate(padX, padTop);
          paintBehind(canvas);
          canvas.restore();
          share.delete();
        });
      });
      for (const each of [sharp, frost]) each.delete();
    } else {
      content = layer(layerWidth, layerHeight + below, (canvas) => {
        main(canvas, () => {
          canvas.translate(padX, padTop);
          paintBehind(canvas);
        });
      });
    }

    const effect = effects[kindOf(lens)];
    const uniforms = inOrder(effect, uniformsOf(lens, padX + width / 2, padTop + height / 2, layerWidth, layerHeight));
    const child = content.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None);
    const shader = effect.makeShaderWithChildren(uniforms, [child]);
    const paint = new ck.Paint();
    paint.setShader(shader);
    this.canvas.save();
    // Glass over glass looks a little past the band, where it finds what the bend may bring in.
    this.canvas.clipRect(ck.LTRBRect(0, this.band[0] - SPARE, this.width * this.density, this.band[1] + SPARE), ck.ClipOp.Intersect, false);
    this.canvas.translate(at.x, at.y);
    this.canvas.scale(swell, swell);
    this.canvas.translate(-width / 2 - padX, -height / 2 - padTop);
    this.canvas.drawRect(ck.LTRBRect(0, 0, layerWidth, layerHeight), paint);
    this.canvas.restore();
    for (const each of [paint, shader, child, content]) each.delete();
  }

  /** Its band, as the bytes of a PNG. */
  toPng() {
    return Buffer.from(this.surface.makeImageSnapshot([0, this.band[0], this.surface.width(), this.band[1]]).encodeToBytes());
  }
}

/** Sheets side by side, each given as its bands from the top, as the bytes of one PNG. */
export function sideBySide(sheets, gap = 24) {
  const images = sheets.map((bands) => bands.map((bytes) => ck.MakeImageFromEncoded(bytes)));
  const width = images.reduce((sum, [first]) => sum + first.width(), 0) + gap * (images.length - 1);
  const surface = ck.MakeSurface(width, images[0].reduce((sum, band) => sum + band.height(), 0));
  surface.getCanvas().clear(color("#808080"));
  let x = 0;
  for (const bands of images) {
    let y = 0;
    for (const band of bands) {
      surface.getCanvas().drawImage(band, x, y, null);
      y += band.height();
    }
    x += bands[0].width() + gap;
  }
  return Buffer.from(surface.makeImageSnapshot().encodeToBytes());
}
