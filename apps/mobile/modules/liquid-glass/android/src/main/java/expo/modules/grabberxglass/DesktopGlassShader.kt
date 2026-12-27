package expo.modules.grabberxglass

import android.graphics.Color
import android.graphics.RenderEffect
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * The optics of the PC's glass (FRAGMENT in src/components/liquid-glass/engine.ts), for one rounded box with an
 * optional droplet and up to two neighbours melted in, the light of a press running over the bridge to each. Left out: the rim's mirror of its neighbours, and the mip-level
 * softening, which AGSL has no mips for.
 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal object DesktopGlassShader {
  // One for every piece of glass, on the UI thread only: compiling this much AGSL again for each menu, sheet and
  // switch held up their first frame. Each effect takes its own copy of the uniforms, so they cannot mix.
  private val shader by lazy { RuntimeShader(SOURCE) }

  /** `centerX`/`centerY` is the middle of the glass in the layer the effect is laid on, which is `width`×`height`. */
  fun effect(lens: GlassLens, centerX: Float, centerY: Float, width: Float, height: Float): RenderEffect {
    with(shader) {
      setShape(lens, centerX, centerY, width, height)
      setFloatUniform("uFieldRadius", lens.fieldRadius)
      setFloatUniform("uBand", lens.band)
      setFloatUniform("uMode", lens.mode.toFloat())
      setFloatUniform("uDisp", lens.dispersion)
      setFloatUniform("uBezel", lens.bezelDepth, lens.bezelPull, lens.bezelSplit)
      setFloatUniform("uBezelShine", lens.bezelShine)
      setFloatUniform("uRadial", lens.radialX, lens.radialY)
      setFloatUniform("uShadow", lens.shadow)
      setFloatUniform("uShadowSoft", lens.shadowSoft)
      setFloatUniform("uShadowOffset", lens.shadowOffset)
      setFloatUniform("uLine", Color.red(lens.lineColor) / 255f, Color.green(lens.lineColor) / 255f, Color.blue(lens.lineColor) / 255f, lens.lineAlpha)
      setFloatUniform("uLineWidth", lens.lineWidth)
      setFloatUniform("uPlain", if (lens.plain) 1f else 0f)
    }
    // The effect keeps its own copy of the uniforms, so it is made again whenever they change.
    return RenderEffect.createRuntimeShaderEffect(shader, "content")
  }

  private const val LIQUID = """
uniform float uFieldRadius;
uniform float uBand;
uniform float uMode;
uniform float uDisp;
uniform float3 uBezel;
uniform float uBezelShine;
uniform float2 uRadial;
uniform float uShadow;
uniform float uShadowSoft;
uniform float uShadowOffset;
uniform float4 uLine;
uniform float uLineWidth;
uniform float uPlain;

// The sharp bend: pushed by bend, the colours split slightly.
float3 bent(float2 p, float2 bend, float split) {
  return float3(
    backdrop(p + bend * (1.0 + split)).r,
    backdrop(p + bend).g,
    backdrop(p + bend * (1.0 - split)).b);
}
// The same box with corners at least as round as the bend is deep: on square corners the bend's direction would
// break along the diagonals.
float field(float2 p) {
  return roundRect(p - uBody, uHalf, uFieldRadius);
}

half4 main(float2 fragCoord) {
  float2 local = (fragCoord - uCenter) / uUnit;
  float dist = shape(local);
  float ny = (local.y - uBody.y) / uHalf.y;
  float nx = (local.x - uBody.x) / uHalf.x;
  float aa = 0.75 / uUnit;
  // Each of a pair draws up to the line between them, a little past it, or two half-covered edges would let the page
  // through as a hairline.
  float across = uNearCount > 0.5 ? side(local) : 1.0;
  float mask = (1.0 - smoothstep(-aa, aa, dist)) * (uNearCount > 0.5 ? step(-4.0 * aa, across) : 1.0);
  float host = uHost.z > 0.0 ? hostRect(local) : 1e6;
  if (uHost.z > 0.0) mask *= besideHost(host, dist, 1.0 / uUnit);

  // Drop shadow: tight + ambient, kept near the glass, faded before the layer's edge.
  float shadowAlpha = 0.0;
  if (mask < 1.0 && uShadow > 0.0) {
    float vFade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
    float outside = smoothstep(-4.0, 14.0, caster(local));
    float near = 1.0 - smoothstep(-6.0, uShadowSoft, caster(local - float2(0.0, uShadowOffset)));
    float far = 1.0 - smoothstep(-10.0, uShadowSoft * 1.5, caster(local - float2(0.0, uShadowOffset * 1.6)));
    float border = min(min(fragCoord.x, fragCoord.y), min(uSize.x - fragCoord.x, uSize.y - fragCoord.y));
    float sh = clamp((near + far) * uShadow * vFade * outside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
    // The two of a pair cast differently while one is pressed, so their shadows cross over gradually.
    float shadowSide = uNearCount > 0.5 ? smoothstep(-12.0, 12.0, across) : 1.0;
    shadowAlpha = (1.0 - dim1(1.0 - sh)) * shadowSide * step(0.0, host);
  }
  float4 outsideCol = float4(0.0, 0.0, 0.0, shadowAlpha);
  if (mask <= 0.0) {
    return half4(outsideCol);
  }

  float3 glass;
  float2 dir = float2(0.0);
  float down = 0.0;
  float depth = 0.0;
  // A menu or sheet has no optics (PANEL in GlassLens.kt), and is large: it is only its frost under its colour.
  if (uPlain > 0.5) {
    glass = backdrop(local);
    glass = max(mix(float3(dot(glass, float3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
    glass = mix(glass, uColor, uFrost);
  } else {
    // Surface normal from the bevel height field. The same two steps aside give the way to the edge.
    float e = 1.25;
    float distX = shape(local + float2(e, 0.0));
    float distY = shape(local + float2(0.0, e));
    float h = bevelHeight(dist);
    float2 grad = float2(bevelHeight(distX) - h, bevelHeight(distY) - h) / e;
    float3 normal = normalize(float3(-grad * 42.0, 1.0));
    depth = clamp(1.0 - h, 0.0, 1.0);
    float edge = 1.0 - smoothstep(0.0, uBevel * uEdgeBand, -dist);
    dir = normalize(float2(distX - dist, distY - dist) + 1e-6);

    if (uMode > 1.5) {
      // Radial: towards the middle, strongest at the rim.
      float ratio = clamp(1.0 - abs(dist) / (min(uHalf.x, uHalf.y) * uEdgeBand / 0.35), 0.0, 1.0);
      float k = pow(ratio, uBendCurve) * (1.0 - smoothstep(-0.5 * uCssPx, 1.5 * uCssPx, dist));
      float2 c = local - uBody;
      float2 bend = -c / max(length(c), 1e-4) * k * uRadial;
      glass = bent(local, bend, uDisp * 0.35);
    } else if (uMode > 0.5) {
      // Bezel: straight in from the rim, as light bends through a rounded bezel.
      float fd = field(local);
      float2 way = normalize(float2(field(local + float2(e, 0.0)) - fd, field(local + float2(0.0, e)) - fd) + 1e-6);
      float x = clamp(-dist / max(uBezel.x, 1e-3), 0.0, 1.0);
      float pull = uBezel.y * (1.0 - sqrt(max((2.0 - x) * x, 0.0)));
      float2 base = local - way * pull;
      float2 spread = way * pull * uBezel.z;
      if (dot(spread, spread) * uUnit * uUnit >= 0.04) {
        // Seven readings along the bend: red weighted to the far end, blue to the near, green between.
        float3 a = backdrop(base + spread);
        float3 b = backdrop(base + spread * 0.6667);
        float3 c = backdrop(base + spread * 0.3333);
        float3 d = backdrop(base);
        float3 f = backdrop(base - spread * 0.3333);
        float3 g = backdrop(base - spread * 0.6667);
        float3 k = backdrop(base - spread);
        glass = float3(
          (a.r + b.r * 0.6667 + c.r * 0.3333) * 0.5,
          (b.g * 0.3333 + c.g * 0.6667 + d.g + f.g * 0.6667 + g.g * 0.3333) / 3.0,
          (f.b * 0.3333 + g.b * 0.6667 + k.b) * 0.5);
      } else {
        glass = backdrop(base);
      }
    } else {
      // Rim: magnify the middle, bend inwards at the edge, split colours slightly.
      float bendEdge = edge;
      float2 bendDir = dir;
      if (uBand > 0.0) {
        float fd = field(local);
        bendDir = normalize(float2(field(local + float2(e, 0.0)) - fd, field(local + float2(0.0, e)) - fd) + 1e-6);
        bendEdge = 1.0 - smoothstep(0.0, uBand, -fd);
      }
      float2 magnified = uBody + (local - uBody) / (uMag * h + 1.0);
      float2 bend = -bendDir * uRefract * pow(bendEdge, uBendCurve);
      glass = bent(magnified, bend, uDisp * 0.35);
    }

    // Vibrancy.
    glass = max(mix(float3(dot(glass, float3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);

    // Top reflection.
    float top = (1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase;
    glass *= dim3(1.0 - float3(1.0, 1.0, 0.72) * top);

    // The tint cover.
    glass = mix(glass, uColor, uFrost);

    float up = clamp(-dir.y, 0.0, 1.0);
    float right = clamp(dir.x, 0.0, 1.0);
    float left = clamp(-dir.x, 0.0, 1.0);
    down = clamp(dir.y, 0.0, 1.0);
    glass = shadedInside(glass, dist, up, right, down, left);

    // Rim light + fresnel, under a studio light; the far side takes the light that bounces back. While a finger is
    // down it leans towards it (CURSOR_LIGHT).
    float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
    float rimW = max(1.1 / uUnit, 1.0);
    float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
    float fall = exp(-((local.y - uBody.y) / 30.0) * ((local.y - uBody.y) / 30.0));
    float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
    float lightCos = dot(dir, uLean.xy);
    float facing = clamp(lightCos, 0.0, 1.0);
    float away = clamp(-lightCos, 0.0, 1.0);
    float aimed = facing * facing * 0.9 + away * away * 0.55;
    float lean = uLean.z * 0.4;
    float rimDir = mix(studio, aimed, lean);
    float front = mix(right, facing, lean);
    float back = mix(left, away, lean);
    float3 rimCol = mix(float3(1.0), float3(0.6), back * 0.85);
    glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim));
  }

  // The line is black on light glass, where a shade is only dirt.
  glass = sheened(glass, local, 0.45 * uLine.r);

  // The flash of a press (GLOW): light let in at one point, lifting the glass's own luminance as L^(1/(1+glow)).
  float flash = flashHere(local);
  if (flash > 0.0) {
    float lum = max(dot(glass, float3(0.2126, 0.7152, 0.0722)), 1e-4);
    glass *= pow(lum, 1.0 / (1.0 + flash)) / lum;
  }

  // The light of a press: white, strongest under the finger.
  if (uLight.w > 0.0) {
    float white = uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0);
    glass = mix(glass, float3(1.0), min(white, 1.0));
  }

  // Caustic: warm light gathering inside the bottom edge.
  glass += float3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic;

  // A hairline just inside the edge (frosted surfaces).
  glass = mix(glass, uLine.rgb, smoothstep(-uLineWidth - aa, -uLineWidth + aa, dist) * uLine.a);

  // The light on a bezel's rim, from the upper left, and its echo at the lower right.
  if (uBezelShine > 0.0) {
    float toLight = abs(dir.x + dir.y);
    float along = max(-dist, 0.0) / (1.22 * uCssPx * sqrt(max(1.0, toLight)));
    if (along < 1.0) {
      glass = mix(glass, float3(1.0), uBezelShine * pow(min(1.0, toLight), 1.5) * (1.0 - pow(along, 1.5)));
    }
  }

  return half4(mix(outsideCol, float4(clamp(glass, 0.0, 1.0), 1.0), mask));
}
"""

  private const val SOURCE = GLASS_HEAD + "float bodyRect(float2 p) { return roundRect(p, uHalf, uRadius); }" + GLASS_SHAPE + LIQUID
}
