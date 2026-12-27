package expo.modules.grabberxglass

import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.min

/**
 * Hybrid glass, as the PC's kit draws it (`faceGlass` and FRAME in src/components/liquid-glass/engine.ts): what lies behind,
 * blurred and drawn towards white or grey, bent once round a rounded rim, with light on its edge that takes the colour of
 * what is beside it. On a dark page the light is that of Liquid glass, whose rim mirrors its surroundings. A menu is the
 * same glass in a flat colour with a frame round it, and `uPanel` is how far a button has gone over into one.
 *
 * Parts of it follow github.com/unzoid/liquid-glass (MIT; its notice is in the kit's glass-surface.tsx).
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal object HybridGlassShader {
  // One of each for all glass, as in DesktopGlassShader.
  private val shader by lazy { RuntimeShader(SOURCE) }
  private val lighten by lazy { RuntimeShader(GAMMA) }

  /**
   * The colours to the power of `gamma`, put before the blur. The shader takes them back after it, which is how the PC
   * averages them: bright colours carry further on a light page, and dark ones on a dark page.
   */
  fun gamma(gamma: Float): RenderEffect {
    lighten.setFloatUniform("uGamma", gamma)
    return RenderEffect.createRuntimeShaderEffect(lighten, "content")
  }

  /** As `DesktopGlassShader.effect`. The surroundings, `lens.around`, lie under those `height` px (LensLayers.kt). */
  fun effect(lens: GlassLens, centerX: Float, centerY: Float, width: Float, height: Float): RenderEffect {
    val face = lens.face!!
    with(shader) {
      setShape(lens, centerX, centerY, width, height)
      setFloatUniform("uPanel", face.panel)
      setFloatUniform("uSquircle", face.squircle)
      setFloatUniform("uTone", face.lift, face.gain, face.curve, face.saturation)
      setFloatUniform("uPull", face.bezel, face.pull, face.split)
      setFloatUniform("uGamma", face.gamma)
      setFloatUniform("uSoft", face.frost)
      setFloatUniform("uFollow", if (face.kitLit) -1f else face.follow * min(1f, lens.leanMix))
      setFloatUniform("uFinish", face.shine, face.sheen, face.frameShine, face.frameSheen)
      setFloatUniform("uHairline", face.hairline, face.hairlineCap)
      setRgb("uTint", face.tint)
      setFloatUniform("uTinted", face.tinted)
      setFloatUniform("uCast", face.castY, face.castSoft, face.cast)
      setFloatUniform("uNearCast", face.nearCastY, face.nearCastSoft, face.nearCast)
      setFloatUniform("uOutline", face.outline, face.outlineWidth)
      setFloatUniform("uPlay", face.play)
      setRgb("uSurface", lens.surface)
      setFloatUniform("uMirror", face.mirrorLine, face.mirrorBand, face.mirrorDepth, face.mirrorColor)
      setFloatUniform("uLook", face.mirrorReach, face.mirrorSoft)
      setFloatUniform("uAround", lens.around.toFloat(), if (lens.around > 0) 1f / AROUND_SCALE else 0f)
    }
    return RenderEffect.createRuntimeShaderEffect(shader, "content")
  }

  internal const val GAMMA = """
uniform shader content;
uniform float uGamma;
half4 main(float2 at) {
  half4 seen = content.eval(at);
  return half4(half3(pow(max(float3(seen.rgb), 0.0), float3(uGamma))), seen.a);
}
"""

  private const val SQUIRCLE = """
uniform float uSquircle;
// Corners that ease into the edges (squircle in engine.ts, at its smoothing of 0.8125): rho / r and its slope at `psi`, the
// angle round the arc's middle from the edge's own axis.
float2 squircleTurn(float s, float psi) {
  float from = 1.5707963 - 0.7853982 * s;
  if (s < 1e-3 || psi <= from) return float2(1.0, 0.0);
  float span = 1.5707963 + atan(s) - from;
  float root = sqrt(1.0 + s * s);
  float m1 = s * root * span;
  float k1 = s * s * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
  float k2 = s * s * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
  float u = clamp((psi - from) / span, 0.0, 1.0);
  float v = 1.0 - u;
  float bump = u * u * v * v;
  float bumps = 2.0 * u * v * v - 2.0 * u * u * v;
  float at = 1.0 + u * u * ((3.0 - 2.0 * u) * (root - 1.0) + (u - 1.0) * m1) + k1 * bump + k2 * bump * u;
  float slope = u * (6.0 * v * (root - 1.0) + (3.0 * u - 2.0) * m1) + k1 * bumps + k2 * (bumps * u + bump);
  return float2(at, slope / span);
}
float bodyRect(float2 p) {
  if (uSquircle <= 0.0) return roundRect(p, uHalf, uRadius);
  float r = min(uRadius, min(uHalf.x, uHalf.y));
  float2 q = abs(p) - uHalf + r;
  float edge = max(q.x, q.y) - r;
  if (r < 1e-3) return edge;
  float2 s = clamp(uHalf / r - 1.0, float2(0.0), float2(0.8125 * uSquircle));
  float span = length(q);
  if (span < 1e-4 || q.y < -s.y * q.x || q.x < -s.x * q.y) return edge;
  float phi = atan(q.y, q.x);
  bool top = phi > 0.7853982;
  float2 turn = squircleTurn(top ? s.x : s.y, top ? phi : 1.5707963 - phi);
  float slope = turn.y / turn.x;
  return max((span - r * turn.x) / sqrt(1.0 + slope * slope), edge);
}
"""

  private const val HYBRID = """
uniform float uPanel;
uniform float4 uTone;
uniform float3 uPull;
uniform float uGamma;
uniform float uSoft;
uniform float uFollow;
uniform float4 uFinish;
uniform float2 uHairline;
uniform float3 uTint;
uniform float uTinted;
uniform float3 uCast;
uniform float3 uNearCast;
uniform float2 uOutline;
uniform float uPlay;
uniform float3 uSurface;
uniform float4 uMirror;
uniform float2 uLook;
uniform float2 uAround;

float luma(float3 c) {
  return dot(c, float3(0.2126, 0.7152, 0.0722));
}
float3 straight(float3 c) {
  return uGamma == 1.0 ? c : pow(max(c, 0.0), float3(1.0 / uGamma));
}
// What lies behind, blurred.
float3 frost(float2 p) {
  return straight(backdrop(p));
}
// What surrounds the glass, from the small picture under the layer. On a page there is none: it is one colour.
float3 around(float2 p) {
  if (uAround.y <= 0.0) return uSurface;
  float2 at = clamp((uCenter + p * uUnit + uAround.x) * uAround.y, float2(0.5), (uSize + 2.0 * uAround.x) * uAround.y - 0.5);
  return float3(content.eval(float2(at.x, uSize.y + at.y)).rgb);
}

// How much of the bend is left `within` from the rim: a quarter circle.
float quarter(float within, float band) {
  float t = clamp(within / max(band, 1e-4), 0.0, 1.0);
  return 1.0 - sqrt(t * (2.0 - t));
}
float covered(float d, float px) {
  return 1.0 - smoothstep(-0.8 * px, 0.8 * px, d);
}
// A thin line that fades out from the edge towards positive d.
float edgeLine(float d, float width, float px) {
  float line = 7.0 * (covered(d - width * 0.173, px) + covered(d - width * 0.827, px)) + 16.0 * covered(d - width * 0.5, px);
  return max(line / 30.0 - covered(d, px), 0.0);
}
// A gaussian edge: 0 far below x, 1 far above it.
float softEdge(float x) {
  float a = abs(x) * 0.70710678;
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  float t2 = t * t;
  return 0.5 * (1.0 + sign(x) * (1.0 - 1.0 / (t2 * t2)));
}
// The light on the glass from straight above: a faint shade inside the lit edge and along the flanks, a sheen just inside
// the top and the bottom, and a thin line on the rim. `follow`: how much of it comes from the finger's side.
float3 finished(float3 seen, float2 n, float d, float px, float2 light, float follow) {
  if (d <= -18.0 || follow < 0.0) return seen;
  float depth = max(-d, 0.0);
  float2 from = normalize(mix(float2(0.0, -1.0), uLean.xy, follow) + float2(1e-4, 0.0));
  float facing = follow > 0.0 ? dot(n, from) : -n.y;
  float flank = 1.0 - abs(facing);
  float bump = depth < 7.0 ? smoothstep(0.0, 7.0, depth) : 1.0 - smoothstep(7.0, 18.0, depth);
  seen *= 1.0 - 0.019 * (max(facing, 0.0) * bump + flank * (1.0 - smoothstep(5.0, 17.0, depth)));
  float shine = abs(facing * facing * facing);
  shine *= mix(1.0, facing > 0.0 ? 2.8 : 0.6, follow);
  seen += (1.0 - seen) * light.y * shine * max(1.0 - depth / 6.0, 0.0);
  return min(seen + light.x * shine * edgeLine(-d, 1.02, px) / max(covered(d, px), 1e-4), float3(1.0));
}
float hueOf(float3 c) {
  return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
}
// Colour brighter than what is under the rim spills onto it: `nearby` lies off the rim, `here` on it.
float3 spilled(float3 lit, float3 nearby, float3 here, float strength, float where) {
  float hue = hueOf(nearby);
  float3 more = max(nearby - here, float3(0.0));
  float peak = max(max(more.r, more.g), more.b);
  if (hue <= 0.008 || peak <= 0.0) return lit;
  return lit + (1.0 - lit) * more * (strength > 0.0 ? strength : inversesqrt(0.05 + peak)) * smoothstep(0.008, 0.075, hue) * where;
}

// A button's glass at a point `d` dp from the rim, `n` the way out there.
float3 faceOf(float2 local, float dist, float2 n, float d, float px) {
  float halfMin = min(uHalf.x, uHalf.y);
  float within = max(-d, 0.0);
  float2 at = uBody + (local - uBody) / (uMag * bevelHeight(dist) + 1.0);
  float pull = halfMin * uPull.y * quarter(max(-dist, 0.0), clamp(uPull.x, uCssPx, halfMin));
  float3 seen = frost(at - n * pull);
  float parted = uPull.z * pull / max(halfMin * uPull.y, 1e-3);
  if (parted > 0.001) {
    seen.r = frost(at - n * pull * (1.0 - parted)).r;
    seen.b = frost(at - n * pull * (1.0 + parted)).b;
  }

  // Its tone. (No lift: clear glass, which has none of its own.)
  if (uTone.x > 0.0) {
    float l = luma(seen);
    float vivid = uTone.w * (1.0 - 0.38 * smoothstep(0.12, 0.72, hueOf(seen)));
    seen = clamp(float3(uTone.x + l * (uTone.y - uTone.z * l)) + (seen - l) * vivid, 0.0, 1.0);
    // The outermost point sees both sides of the edge.
    if (within < 1.0) {
      float halfDp = halfMin / uCssPx;
      float outer = max(16.0, halfDp * 0.5) * quarter(within, max(16.0, halfDp * 0.4));
      seen = mix(seen, frost(local + n * outer * uCssPx), 0.6 * (1.0 - within));
    }
  }
  if (uTinted > 0.0) seen = mix(seen, clamp(uTint * (0.75 + 0.5 * luma(seen)), 0.0, 1.0), uTinted);
  if (uFollow < 0.0) return seen;

  float3 lit = finished(seen, n, d, px, uFinish.xy, uFollow);
  bool crisp = uSoft <= 0.0;
  float reach = min(crisp ? 5.0 : 12.0, 0.6 * halfMin / uCssPx);
  if (within >= reach || uAround.y <= 0.0) return lit;
  float wash = 1.0 - within / reach;
  float2 edge = local - n * dist;
  float2 ray = n * 60.0 * uCssPx;
  float3 nearby;
  if (crisp) {
    // Sharp glass: a narrow fan of points, so that one stroke counts for little.
    float2 side = float2(-ray.y, ray.x) * 0.1;
    nearby = 0.24 * around(edge + ray * 0.24 - side) + 0.22 * around(edge + ray * 0.4 + side) + 0.2 * around(edge + ray * 0.57)
      + 0.18 * around(edge + ray * 0.76 - side) + 0.16 * around(edge + ray * 0.98 + side);
  } else {
    float3 far = around(edge + ray);
    nearby = max(0.42 * around(edge + ray * 0.33) + 0.34 * around(edge + ray * 0.66) + 0.24 * far, 0.62 * far);
  }
  float bevel = edgeLine(-d, 1.2, px) / max(covered(d, px), 1e-4);
  float2 off = (local - n * dist - uBody) / uHalf;
  float glint = 1.0 - smoothstep(0.0, 0.75, abs(dot(off, float2(-n.y, n.x))));
  return spilled(lit, nearby, around(edge), crisp ? 0.55 : 0.0, 0.3 * wash * wash + (0.66 + 0.2 * glint) * bevel);
}

// The light of Liquid glass, laid on Hybrid on a dark page, with the rim's mirror of what lies around the glass.
float3 kitLit(float3 glass, float2 local, float dist, float2 dir, float ny, float nx, float3 normal) {
  float top = (1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase;
  glass *= dim3(1.0 - float3(1.0, 1.0, 0.72) * top);
  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  glass = shadedInside(glass, dist, up, right, down, left);

  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  float rimW = max(1.1 / uUnit, 1.0);
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
  float ly = local.y - uBody.y;
  float fall = exp(-(ly / 30.0) * (ly / 30.0));
  float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
  float lightCos = dot(dir, uLean.xy);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  float aimed = facing * facing * 0.9 + away * away * 0.55;
  float lean = uLean.z * 0.4;
  float rimDir = mix(studio, aimed, lean);
  float front = mix(right, facing, lean);
  float back = mix(left, away, lean);

  // The bevel is a curved mirror: its very edge looks far out, and the look shortens with depth. What the glass lies on is
  // gathered the same way on the inner side, and only what differs from it is mirrored.
  float into = clamp(-dist / max(uMirror.z, 1e-3), 0.0, 1.0);
  float3 seen = uSurface;
  float3 under = uSurface;
  if (into < 1.0 && uAround.y > 0.0 && uMirror.x + uMirror.y > 0.0) {
    float look = uLook.x * (1.0 - into);
    float2 rimAt = local - dir * dist;
    float2 across = float2(-dir.y, dir.x) * uLook.y * 0.7;
    float inside = min(uHalf.x, uHalf.y);
    seen = float3(0.0);
    under = float3(0.0);
    for (int i = 0; i < 3; i++) {
      float ahead = look * (0.4 + 0.3 * float(i));
      float part = 0.25 + (i == 0 ? 0.0 : i == 1 ? 0.1 : 0.15);
      float2 at = rimAt + dir * ahead;
      seen += (around(at) * 0.4 + around(at + across) * 0.3 + around(at - across) * 0.3) * part;
      float2 below = rimAt - dir * min(ahead, inside);
      under += (around(below) * 0.4 + around(below + across) * 0.3 + around(below - across) * 0.3) * part;
    }
    float3 lies = abs(under - uSurface);
    under = mix(uSurface, under, smoothstep(0.08, 0.24, max(max(lies.r, lies.g), lies.b)));
  }
  float seenMax = max(max(seen.r, seen.g), seen.b);
  float3 bounce = mix(float3(1.0), seen / max(seenMax, 1e-3), smoothstep(0.08, 0.5, seenMax) * uMirror.w);
  float3 rimCol = mix(float3(1.0), bounce, down * 0.6);
  rimCol = mix(rimCol, bounce * 0.6, back * 0.85);
  glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim));

  float3 differs = (seen - under) * 1.8;
  float much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
  float3 hue = differs / max(much, 1e-4);
  float band = (1.0 - into) * uMirror.y * smoothstep(0.0, rimW * 1.8, -dist);
  float mirror = min(max(rimLine * uMirror.x, band), 1.0) * min(much, 1.0);
  glass *= 1.0 - max(-hue, 0.0) * mirror * 0.65;
  return glass + max(clamp(under + hue, 0.0, 1.0) - glass, 0.0) * mirror;
}

half4 main(float2 fragCoord) {
  // The surroundings lie below the glass's own layer.
  if (fragCoord.y >= uSize.y) return half4(0.0);
  float2 local = (fragCoord - uCenter) / uUnit;
  float dist = shape(local);
  float px = 1.0 / (uUnit * uCssPx);
  float d = dist / uCssPx;
  float across = uNearCount > 0.5 ? side(local) : 1.0;
  float mask = covered(d, px) * (uNearCount > 0.5 ? step(-4.0 / uUnit, across) : 1.0);
  float host = uHost.z > 0.0 ? hostRect(local) : 1e6;
  float seenHere = uHost.z > 0.0 ? besideHost(host, dist, 1.0 / uUnit) : 1.0;
  mask *= seenHere;

  float2 n = float2(0.0, -1.0);
  if (d < 2.5 && -dist < uPlay) {
    float e = 0.5 * uCssPx;
    n = normalize(float2(shape(local + float2(e, 0.0)) - shape(local - float2(e, 0.0)), shape(local + float2(0.0, e)) - shape(local - float2(0.0, e))) + 1e-6);
  }

  float shade = 0.0;
  if (mask < 1.0) {
    shade = uCast.z * (1.0 - softEdge(caster(local - float2(0.0, uCast.x)) / uCast.y));
    if (uNearCast.z > 0.0) shade += (1.0 - shade) * uNearCast.z * (1.0 - softEdge(caster(local - float2(0.0, uNearCast.x)) / uNearCast.y));
    float border = min(min(fragCoord.x, fragCoord.y), min(uSize.x - fragCoord.x, uSize.y - fragCoord.y));
    shade *= smoothstep(0.0, 14.0, border);
    if (d < 2.5 && uHairline.x > 0.0) {
      // The dark line just outside the rim, over what lies there: darkest on the flanks.
      float line = edgeLine(d, 0.85, px) * min(uHairline.x * mix(uHairline.y, 1.0, 1.0 - abs(n.y)) / max(luma(frost(local)), 0.35), 0.9) * seenHere;
      shade += (1.0 - shade) * line;
    }
    shade *= step(0.0, host);
    if (uNearCount > 0.5) shade *= smoothstep(-12.0, 12.0, across);
  }
  float4 outsideCol = float4(0.0, 0.0, 0.0, shade);
  if (mask <= 0.0) return half4(outsideCol);

  float3 glass = float3(0.0);
  if (uPanel < 1.0) glass = faceOf(local, dist, n, d, px);
  if (uPanel > 0.0) {
    float bend = pow(1.0 - smoothstep(0.0, uBevel * uEdgeBand, -dist), uBendCurve);
    float3 panel = frost(uBody + (local - uBody) / (uMag * bevelHeight(dist) + 1.0) - n * uRefract * bend);
    panel = max(mix(float3(luma(panel)), panel, uSaturation), 0.0);
    panel = mix(panel, uColor, uFrost);
    glass = uPanel < 1.0 ? mix(glass, panel, uPanel) : panel;
  }

  float depth = 0.0;
  float down = 0.0;
  if (uRim > 0.0 || uInner > 0.0 || uTopRefl > 0.0) {
    float e = 1.25;
    float distX = shape(local + float2(e, 0.0));
    float distY = shape(local + float2(0.0, e));
    float h = bevelHeight(dist);
    float2 grad = float2(bevelHeight(distX) - h, bevelHeight(distY) - h) / e;
    float2 dir = normalize(float2(distX - dist, distY - dist) + 1e-6);
    depth = clamp(1.0 - h, 0.0, 1.0);
    down = clamp(dir.y, 0.0, 1.0);
    glass = kitLit(glass, local, dist, dir, (local.y - uBody.y) / uHalf.y, (local.x - uBody.x) / uHalf.x, normalize(float3(-grad * 42.0, 1.0)));
  }

  glass = sheened(glass, local, 0.45);
  float flash = flashHere(local);
  if (flash > 0.0) {
    float l = max(luma(glass), 1e-4);
    glass *= pow(l, 1.0 / (1.0 + flash)) / l;
  }
  if (uLight.w > 0.0) {
    float white = uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0);
    glass = mix(glass, float3(1.0), min(white, 1.0));
  }
  glass += float3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic;
  float aa = 0.75 / uUnit;
  if (uOutline.x > 0.0) glass = mix(glass, float3(0.0), smoothstep(-uOutline.y - aa, -uOutline.y + aa, dist) * uOutline.x);

  // The frame of a menu: the light of the glass on its rim, and the colour of what lies beside it.
  if (uPanel > 0.0 && d > -18.0) {
    float3 framed = finished(clamp(glass, 0.0, 1.0), n, d, px, uFinish.zw, uTilt.y);
    if (d > -12.0 && uAround.y > 0.0) {
      float wash = 1.0 + min(d, 0.0) / 12.0;
      float2 edge = local - n * dist;
      float2 ray = n * 24.0 * uCssPx;
      float3 nearby = 0.4 * around(edge + ray * 0.33) + 0.35 * around(edge + ray * 0.66) + 0.25 * around(edge + ray);
      float bevel = edgeLine(-d, 1.2, px) / max(covered(d, px), 1e-4);
      framed = spilled(framed, nearby, around(edge), 0.0, 0.3 * wash * wash + 0.76 * bevel);
    }
    glass = mix(glass, framed, uPanel);
  }
  return half4(mix(outsideCol, float4(clamp(glass, 0.0, 1.0), 1.0), mask));
}
"""

  private const val SOURCE = GLASS_HEAD + SQUIRCLE + GLASS_SHAPE + HYBRID
}
