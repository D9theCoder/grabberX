package expo.modules.grabberxglass

import android.graphics.Color
import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.RequiresApi

/*
 * What the shaders of both kinds of glass share (DesktopGlassShader.kt, HybridGlassShader.kt): the shape of one piece with
 * its droplet and up to two neighbours melted in, the light of a press on it, and the shading of its bevel. Each shader is
 * GLASS_HEAD, its own `float bodyRect(float2 p)`, GLASS_SHAPE and the rest.
 */

internal const val GLASS_HEAD = """
uniform shader content;
uniform float2 uSize;
uniform float2 uCenter;
uniform float uUnit;
uniform float2 uHalf;
uniform float uRadius;
uniform float uBevel;
uniform float uRefract;
uniform float uMag;
uniform float uBendCurve;
uniform float uEdgeBand;
uniform float uCssPx;
uniform float uSaturation;
uniform float3 uColor;
uniform float uFrost;
uniform float uTopRefl;
uniform float uTopBase;
uniform float uInner;
uniform float uRim;
uniform float uFresnel;
uniform float uCaustic;
uniform float4 uLight;
uniform float2 uBody;
uniform float4 uGlow;
uniform float3 uLean;
uniform float2 uTilt;
uniform float3 uDrop;
uniform float4 uNear0;
uniform float4 uNear1;
uniform float2 uNearR;
uniform float uNearCount;
uniform float uMelt;
uniform float4 uNearGlow0;
uniform float4 uNearGlow1;
uniform float2 uNearJoin;
uniform float4 uHost;
uniform float3 uNeck;

// What lies behind, at a point in design units from the middle of the glass.
float3 backdrop(float2 p) {
  float2 at = clamp(uCenter + p * uUnit, float2(0.5), uSize - 0.5);
  return float3(content.eval(at).rgb);
}
float roundRect(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
// The smooth union of two distance fields (engine.ts melt).
float melt(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(a, b, h) - k * h * (1.0 - h);
}
"""

internal const val GLASS_SHAPE = """
// This glass alone: the body, and a droplet pinching off its end.
float own(float2 p) {
  float body = bodyRect(p - uBody);
  if (uDrop.y > 0.0) {
    body = melt(length(p - float2(uDrop.x, uBody.y)) - uDrop.y, body, max(uDrop.z, 1e-3));
  }
  return body;
}
float near0(float2 p) {
  return roundRect(p - uNear0.xy, uNear0.zw, uNearR.x);
}
float near1(float2 p) {
  return roundRect(p - uNear1.xy, uNear1.zw, uNearR.y);
}
float hostRect(float2 p) {
  return roundRect(p - uHost.xy, uHost.zw, min(uHost.z, uHost.w));
}
// The neck between a menu and the control it swells out of (blobSoft in engine.ts): as its softness drops it thins into a thread.
float neck(float2 p) {
  float n = (p.x - uHost.x) / max(uNeck.x, 1e-3);
  float k = uNeck.y * exp(0.2 - sqrt(n * n + 0.04));
  float back = smoothstep(-uHost.w, 0.0, (p.y - uHost.y) * sign(uBody.y - uHost.y));
  return max(k * mix(1.0, back, uNeck.z), 1e-3);
}
// What casts the shadow: the control has one of its own.
float caster(float2 p) {
  float s = own(p);
  if (uNearCount > 0.5) s = melt(s, near0(p), uMelt);
  if (uNearCount > 1.5) s = melt(s, near1(p), uMelt);
  return s;
}
// How much of a menu's glass is seen where the control ends `host` away and the two together `dist` away: the control
// draws itself, and all round it there is nothing but where the neck leaves it.
float besideHost(float host, float dist, float px) {
  return smoothstep(-1.5 * px, -0.5 * px, host) * smoothstep(0.0, 1.5 * px, host - dist);
}
// With its neighbours melted in (COHESION): the bridge between two buttons is one surface.
float shape(float2 p) {
  float s = caster(p);
  if (uHost.z > 0.0) s = melt(s, hostRect(p), neck(p));
  return s;
}
// Positive on this glass's side of the line where it and a neighbour are as near: each draws its half of a bridge.
float side(float2 p) {
  float o = own(p);
  float m = 1e6;
  if (uNearCount > 0.5) m = min(m, near0(p) - o);
  if (uNearCount > 1.5) m = min(m, near1(p) - o);
  return m;
}
// The reference darkens linear colour; on sRGB values the same factor is k^(1/2.2).
float dim1(float k) {
  return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2);
}
float3 dim3(float3 k) {
  return pow(clamp(k, 0.0, 1.0), float3(1.0 / 2.2));
}
// The height of the bevel where the edge is `dist` away.
float bevelHeight(float dist) {
  float t = pow(clamp(-dist / uBevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(max(1.0 - (1.0 - t) * (1.0 - t), 0.0));
}

float flashAt(float4 g, float2 p) {
  float2 d = (p - g.xy) / max(g.z, 1.0);
  return g.w * exp(-dot(d, d));
}
// The flash of a press here: this glass's own, and near a melted neighbour that neighbour's too, shared out by how far
// this point has gone over to it (engine.ts).
float flashHere(float2 p) {
  float glow = uGlow.w > 0.0 ? flashAt(uGlow, p) : 0.0;
  if (uNearCount < 0.5 || (uNearGlow0.w <= 0.0 && uNearGlow1.w <= 0.0)) return glow;
  float mine = own(p);
  float total = 1.0;
  float apart = 0.0;
  float lent = 0.0;
  float joined = 0.0;
  for (int i = 0; i < 2; i++) {
    if (float(i) >= uNearCount) break;
    float d = i == 0 ? near0(p) : near1(p);
    float t = clamp(0.5 + (mine - d) / max(uMelt, 1e-3), 0.0, 1.0);
    float r = t / max(1.0 - t, 1e-4);
    total += r;
    float join = (i == 0 ? uNearJoin.x : uNearJoin.y) * exp(-max(d - mine, 0.0) / max(uHalf.y, 0.5));
    float theirs = i == 0 ? flashAt(uNearGlow0, p) : flashAt(uNearGlow1, p);
    apart += r * (1.0 - join);
    lent += r * (1.0 - join) * theirs;
    joined += join * theirs;
  }
  return glow * (1.0 - apart / total) + lent / total + joined;
}

// The light of a tilted phone lies softly on the side it comes from (TiltLight.kt), and leaves the other darker by `shade`.
float3 sheened(float3 glass, float2 p, float shade) {
  if (uTilt.x <= 0.0) return glass;
  float along = 0.5 + 0.5 * dot((p - uBody) / uHalf, uLean.xy) / max(abs(uLean.x) + abs(uLean.y), 1e-3);
  glass *= 1.0 - shade * uTilt.x * (1.0 - smoothstep(0.0, 0.65, along));
  return glass + (1.0 - glass) * uTilt.x * smoothstep(0.35, 1.0, along);
}

// Inner shading: just inside the rim, a wide band on the left, a deep ring.
float3 shadedInside(float3 glass, float dist, float up, float right, float down, float left) {
  float innerBand = smoothstep(uBevel * -0.19, uBevel * -0.024, dist);
  glass *= dim1(1.0 - innerBand * (up + left * 0.6 + right * 0.3 + down * 0.15) * uInner * 2.2);
  float deepBand = smoothstep(uBevel * -0.73, uBevel * -0.13, dist);
  glass *= dim1(1.0 - deepBand * left * uInner * 2.0);
  float hx = (dist + uBevel * 0.45) / (uBevel * 0.26);
  float ring = exp(-hx * hx);
  return glass * dim1(1.0 - ring * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * uInner * 1.5);
}
"""

/** Tells either shader what GLASS_HEAD declares. `centerX`/`centerY` is the middle of the glass in its layer, `width`×`height` px. */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal fun RuntimeShader.setShape(lens: GlassLens, centerX: Float, centerY: Float, width: Float, height: Float) {
  setFloatUniform("uSize", width, height)
  setFloatUniform("uCenter", centerX, centerY)
  setFloatUniform("uUnit", lens.unit)
  setFloatUniform("uHalf", lens.halfX, lens.halfY)
  setFloatUniform("uRadius", lens.radius)
  setFloatUniform("uBevel", lens.bevel)
  setFloatUniform("uRefract", lens.refract)
  setFloatUniform("uMag", lens.magnify)
  setFloatUniform("uBendCurve", lens.bendCurve)
  setFloatUniform("uEdgeBand", lens.edgeBand)
  setFloatUniform("uCssPx", lens.cssPx)
  setFloatUniform("uSaturation", lens.saturation)
  setRgb("uColor", lens.color)
  setFloatUniform("uFrost", lens.cover)
  setFloatUniform("uTopRefl", lens.topReflection)
  setFloatUniform("uTopBase", lens.topBase)
  setFloatUniform("uInner", lens.inner)
  setFloatUniform("uRim", lens.rim)
  setFloatUniform("uFresnel", lens.fresnel)
  setFloatUniform("uCaustic", lens.caustic)
  setFloatUniform("uLight", lens.lightX, lens.lightY, lens.lightRadius, lens.light)
  setFloatUniform("uBody", lens.bodyX, lens.bodyY)
  setFloatUniform("uGlow", lens.glowX, lens.glowY, lens.glowReach, lens.glow)
  setFloatUniform("uLean", lens.leanX, lens.leanY, lens.leanMix)
  setFloatUniform("uTilt", lens.sheen, lens.tilt)
  setFloatUniform("uDrop", lens.dropX, lens.dropR, lens.dropK)
  val n = lens.near
  setFloatUniform("uNear0", n[0], n[1], n[2], n[3])
  setFloatUniform("uNear1", n[5], n[6], n[7], n[8])
  setFloatUniform("uNearR", n[4], n[9])
  setFloatUniform("uNearCount", lens.nearCount.toFloat())
  val g = lens.nearGlow
  setFloatUniform("uNearGlow0", g[0], g[1], g[2], g[3])
  setFloatUniform("uNearGlow1", g[4], g[5], g[6], g[7])
  setFloatUniform("uNearJoin", g[8], g[9])
  setFloatUniform("uMelt", lens.melt)
  val h = lens.host
  setFloatUniform("uHost", h[0], h[1], h[2], h[3])
  setFloatUniform("uNeck", h[4], h[5], h[6])
}

// Not setColorUniform: that converts into the layer's colour space, and the PC works on the sRGB values as they are.
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
internal fun RuntimeShader.setRgb(name: String, color: Int) =
  setFloatUniform(name, Color.red(color) / 255f, Color.green(color) / 255f, Color.blue(color) / 255f)
