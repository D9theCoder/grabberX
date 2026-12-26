package expo.modules.grabberxglass

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Glass painted with a plain Canvas, for phones without runtime shaders: tint, top reflection, inner shading, rim
 * light and caustic, with no bending. Over a blurred backdrop on Android 12; nearly solid where there is none.
 */
internal class CanvasGlass {
  private val box = RectF()
  private val outline = Path()
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val shade = Paint(Paint.ANTI_ALIAS_FLAG)

  fun shadow(canvas: Canvas, lens: GlassLens, width: Int, height: Int) {
    val face = lens.face
    val dark = if (face != null) face.cast else lens.shadow * 2f
    if (dark <= 0f) return
    lens.outline(width, height, box, outline)
    val radius = lens.radius * lens.unit
    shade.color = Color.BLACK
    // Android's radius is about 1.7 deviations, which is what the kit's face counts in.
    val soft = if (face != null) 1.7f * face.castSoft else lens.shadowSoft
    val drop = if (face != null) face.castY else lens.shadowOffset
    shade.setShadowLayer(soft * lens.unit, 0f, drop * lens.unit, alpha(Color.BLACK, dark))
    canvas.save()
    // Only what falls outside: the glass itself is see-through.
    canvas.clipOutPath(outline)
    canvas.drawRoundRect(box, radius, radius, shade)
    canvas.restore()
  }

  /**
   * `cover` is how much of the glass colour is laid over what is already there. Hybrid glass says that itself: a tint over
   * its toned frost, or, with nothing behind it (`alone`), the one colour it would have.
   */
  fun material(canvas: Canvas, lens: GlassLens, width: Int, height: Int, cover: Float, alone: Boolean = false) {
    lens.box(width, height, box)
    val radius = lens.radius * lens.unit
    val w = box.width()
    val h = box.height()
    val saved = canvas.save()
    canvas.translate(box.left, box.top)
    box.offsetTo(0f, 0f)
    fill.shader = null
    val face = lens.face
    fill.color = when {
      face == null -> alpha(lens.color, cover)
      alone -> face.flat
      face.panel >= 1f -> alpha(lens.color, lens.cover)
      else -> alpha(face.tint, face.tinted)
    }
    canvas.drawRoundRect(box, radius, radius, fill)

    // Top reflection: the upper part a shade darker.
    fill.color = Color.BLACK
    fill.shader = LinearGradient(0f, 0f, 0f, h * 0.75f, alpha(Color.BLACK, lens.topReflection * 0.2f), Color.TRANSPARENT, Shader.TileMode.CLAMP)
    canvas.drawRoundRect(box, radius, radius, fill)

    // Caustic: warm light inside the bottom edge.
    fill.shader = LinearGradient(0f, h * 0.65f, 0f, h, Color.TRANSPARENT, alpha(Color.rgb(255, 235, 219), lens.caustic * 1.5f), Shader.TileMode.CLAMP)
    canvas.drawRoundRect(box, radius, radius, fill)

    if (lens.light > 0f) {
      fill.shader = RadialGradient(
        w / 2 + lens.lightX * lens.unit,
        h / 2 + lens.lightY * lens.unit,
        max(1f, lens.lightRadius * lens.unit),
        alpha(Color.WHITE, lens.light),
        Color.TRANSPARENT,
        Shader.TileMode.CLAMP,
      )
      canvas.drawRoundRect(box, radius, radius, fill)
    }
    fill.shader = null

    // Inner shading, then the rim light: bright at both ends, as under the studio light of the shader.
    val line = max(1f, 1.1f * lens.cssPx * lens.unit)
    inset(line * 1.5f, w, h)
    stroke.shader = null
    stroke.strokeWidth = line * 2f
    stroke.color = alpha(Color.BLACK, lens.inner * 0.6f)
    canvas.drawRoundRect(box, radius, radius, stroke)

    inset(line / 2f, w, h)
    stroke.strokeWidth = line
    stroke.color = Color.WHITE
    stroke.shader = LinearGradient(
      0f, 0f, w, 0f,
      intArrayOf(alpha(Color.WHITE, lens.rim * 0.7f), alpha(Color.WHITE, lens.rim * 0.15f), alpha(Color.WHITE, lens.rim * 0.15f), alpha(Color.WHITE, lens.rim)),
      floatArrayOf(0f, 0.3f, 0.7f, 1f),
      Shader.TileMode.CLAMP,
    )
    canvas.drawRoundRect(box, radius, radius, stroke)
    stroke.shader = null
    if (face != null && (!face.kitLit || face.panel > 0f)) {
      // The light of Hybrid glass comes from straight above: the top and the bottom of the rim.
      val bright = alpha(Color.WHITE, 2f * if (face.kitLit) face.frameShine else face.shine)
      stroke.shader = LinearGradient(0f, 0f, 0f, h, intArrayOf(bright, Color.TRANSPARENT, Color.TRANSPARENT, bright), floatArrayOf(0f, 0.4f, 0.6f, 1f), Shader.TileMode.CLAMP)
      canvas.drawRoundRect(box, radius, radius, stroke)
      stroke.shader = null
    }
    if (lens.lineAlpha > 0f) {
      stroke.color = alpha(lens.lineColor, lens.lineAlpha)
      canvas.drawRoundRect(box, radius, radius, stroke)
    }
    canvas.restoreToCount(saved)
  }

  private fun inset(by: Float, width: Float, height: Float) {
    box.set(by, by, width - by, height - by)
  }

  private fun alpha(color: Int, amount: Float): Int =
    Color.argb((amount.coerceIn(0f, 1f) * 255).roundToInt(), Color.red(color), Color.green(color), Color.blue(color))
}
