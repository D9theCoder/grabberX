package expo.modules.grabberxglass

import android.graphics.Canvas
import android.graphics.ColorMatrixColorFilter
import android.graphics.Outline
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.max

/** The tone of Hybrid glass as a matrix of colours: a straight line through where it takes black and white. */
internal fun toneMatrix(face: GlassFace): FloatArray {
  val slope = face.gain - face.curve - face.saturation
  val red = 0.2126f * slope
  val green = 0.7152f * slope
  val blue = 0.0722f * slope
  val lift = 255f * face.lift
  return floatArrayOf(
    red + face.saturation, green, blue, 0f, lift,
    red, green + face.saturation, blue, 0f, lift,
    red, green, blue + face.saturation, 0f, lift,
    0f, 0f, 0f, 1f, 0f,
  )
}

/** The frost is worked out at a quarter of the size once it is soft enough for that not to show. */
private const val DOWNSAMPLE = 4

/**
 * The layers that draw one piece of glass from what is behind it: an optional blurred copy at a quarter of the
 * size, and over it the lens. Hybrid glass also has what lies further around it below its own layer, small, for the
 * light on its rim. Effects are made again only when the lens changes; a scroll only records the few
 * drawing calls anew, and a frame in which neither the lens nor what is behind it changed records nothing and draws
 * the layers as they were.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class LensLayers {
  private val lensNode = RenderNode("GlassLens")
  private val blurNode = RenderNode("GlassFrost")
  private val aroundNode = RenderNode("GlassAround")
  private val painter = CanvasGlass()
  private val shaded = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

  // What the layers were last recorded for.
  private var applied: GlassLens? = null
  private var recordedSource: RenderNode? = null
  private var recordedVersion = -1L
  private var recordedRevision = -1L
  private var recordedWidth = 0
  private var recordedHeight = 0
  private var frosted = false
  private var surrounded = false
  private var drawnPadX = 0
  private var drawnPadTop = 0
  private var drawnHeight = 0

  /**
   * `paint` draws what is behind the glass in the glass's own coordinates. `source`, `version` and `revision` say
   * when that picture changed, so it is painted again only then. Off, `steady` says that the picture follows the glass itself, as the
   * shade under a lens that travels does.
   */
  fun draw(
    canvas: Canvas,
    lens: GlassLens,
    width: Int,
    height: Int,
    source: RenderNode?,
    version: Long,
    revision: Long,
    steady: Boolean,
    paint: (Canvas) -> Unit,
  ) {
    val padX = if (shaded) lens.padX else 0
    val padTop = if (shaded) lens.padTop else 0
    val padBottom = if (shaded) lens.padBottom else 0
    val layerWidth = width + 2 * padX
    val layerHeight = height + padTop + padBottom
    val before = applied
    val changed = before != lens
    val current = recordedSource === source && recordedVersion == version &&
      recordedRevision == revision && recordedWidth == width && recordedHeight == height && held()

    if (current && changed && steady && shaded && before != null && sameBeneath(before, lens)) {
      relight(lens, width, height, layerWidth, layerHeight)
      applied = lens
    } else if (!current || changed) {
      record(paint, lens, changed, width, height, padX, padTop, layerWidth, layerHeight)
      applied = lens
      recordedSource = source
      recordedVersion = version
      recordedRevision = revision
      recordedWidth = width
      recordedHeight = height
    }
    drawnPadX = padX
    drawnPadTop = padTop
    drawnHeight = layerHeight

    if (!shaded) painter.shadow(canvas, lens, width, height)
    replay(canvas)
  }

  /** Android empties every layer when the app leaves the screen, and says nothing: what was recorded is gone on return. */
  private fun held() = lensNode.hasDisplayList() && (!frosted || blurNode.hasDisplayList()) && (!surrounded || aroundNode.hasDisplayList())

  /**
   * Whether what lies under the shader is the same for both, so that only the light or the shape has changed, as under a finger or
   * in a hand that tilts the phone. Then nothing is painted or blurred again.
   */
  private fun sameBeneath(a: GlassLens, b: GlassLens) =
    a.padX == b.padX && a.padTop == b.padTop && a.padBottom == b.padBottom && a.surface == b.surface && a.opaque == b.opaque &&
      a.blurSigma == b.blurSigma && a.sharp == b.sharp && a.around == b.around && a.aroundSigma == b.aroundSigma &&
      a.face?.gamma == b.face?.gamma

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun relight(lens: GlassLens, width: Int, height: Int, layerWidth: Int, layerHeight: Int) {
    val centerX = lens.padX + width / 2f
    val centerY = lens.padTop + height / 2f
    val effect = if (lens.face == null) DesktopGlassShader.effect(lens, centerX, centerY, layerWidth.toFloat(), layerHeight.toFloat())
    else HybridGlassShader.effect(lens, centerX, centerY, layerWidth.toFloat(), layerHeight.toFloat())
    lensNode.setRenderEffect(effect)
  }

  fun replay(canvas: Canvas) {
    val lens = applied ?: return
    if (!lensNode.hasDisplayList()) return
    canvas.save()
    canvas.translate(-drawnPadX.toFloat(), -drawnPadTop.toFloat())
    // Android keeps the finished picture of a layer only while the clip around it, seen from the layer, stays the same.
    // The window's own clip moves past glass that scrolls, so without this one every frame of a scroll shaded it again.
    canvas.clipRect(0, 0, lensNode.width, drawnHeight)
    canvas.drawRenderNode(lensNode)
    canvas.restore()
    if (!shaded) painter.material(canvas, lens, recordedWidth, recordedHeight, lens.cover)
  }

  private fun record(
    paint: (Canvas) -> Unit,
    lens: GlassLens,
    changed: Boolean,
    width: Int,
    height: Int,
    padX: Int,
    padTop: Int,
    layerWidth: Int,
    layerHeight: Int,
  ) {
    val sigma = if (shaded) lens.blurSigma else max(lens.blurSigma, lens.fallbackSigma)
    frosted = sigma >= 0.5f && !(shaded && lens.opaque)
    val scale = if (sigma >= DOWNSAMPLE) DOWNSAMPLE else 1
    val around = if (shaded) lens.around else 0
    surrounded = around > 0

    if (frosted) {
      val frostWidth = (layerWidth + scale - 1) / scale
      val frostHeight = (layerHeight + scale - 1) / scale
      blurNode.setPosition(0, 0, frostWidth, frostHeight)
      val into = blurNode.beginRecording(frostWidth, frostHeight)
      into.drawColor(lens.surface)
      into.scale(1f / scale, 1f / scale)
      into.translate(padX.toFloat(), padTop.toFloat())
      paint(into)
      blurNode.endRecording()
      if (changed) blurNode.setRenderEffect(toned(lens, blur(sigma / scale)))
    }

    val aroundWidth = (layerWidth + 2 * around + AROUND_SCALE - 1) / AROUND_SCALE
    val belowHeight = if (surrounded) (layerHeight + 2 * around + AROUND_SCALE - 1) / AROUND_SCALE else 0
    if (surrounded) {
      aroundNode.setPosition(0, 0, aroundWidth, belowHeight)
      val into = aroundNode.beginRecording(aroundWidth, belowHeight)
      into.drawColor(lens.surface)
      into.scale(1f / AROUND_SCALE, 1f / AROUND_SCALE)
      into.translate((padX + around).toFloat(), (padTop + around).toFloat())
      paint(into)
      aroundNode.endRecording()
      if (changed) aroundNode.setRenderEffect(if (lens.aroundSigma < 1f) null else blur(lens.aroundSigma / AROUND_SCALE))
    }

    lensNode.setPosition(0, 0, layerWidth, layerHeight + belowHeight)
    val into = lensNode.beginRecording(layerWidth, layerHeight + belowHeight)
    into.drawColor(lens.surface)
    into.save()
    if (surrounded) into.clipRect(0, 0, layerWidth, layerHeight)
    if (frosted) {
      into.scale(scale.toFloat(), scale.toFloat())
      into.drawRenderNode(blurNode)
      if (lens.sharp > 0f) {
        into.scale(1f / scale, 1f / scale)
        into.saveLayerAlpha(0f, 0f, layerWidth.toFloat(), layerHeight.toFloat(), (255 * lens.sharp).toInt())
        into.translate(padX.toFloat(), padTop.toFloat())
        paint(into)
        into.restore()
      }
    } else {
      into.translate(padX.toFloat(), padTop.toFloat())
      paint(into)
    }
    into.restore()
    if (surrounded) {
      into.translate(0f, layerHeight.toFloat())
      into.drawRenderNode(aroundNode)
    }
    lensNode.endRecording()

    if (changed) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        relight(lens, width, height, layerWidth, layerHeight)
      } else {
        val body = RectF().also { lens.box(width, height, it) }
        val clip = Outline().apply {
          setRoundRect(body.left.toInt(), body.top.toInt(), body.right.toInt(), body.bottom.toInt(), lens.radius * lens.unit)
        }
        lensNode.setOutline(clip)
        lensNode.clipToOutline = true
      }
    }
  }

  /** Skia turns a radius into a deviation of 0.57735 × radius + 0.5. */
  private fun blur(sigma: Float): RenderEffect {
    val radius = max(0.1f, (sigma - 0.5f) / 0.57735f)
    return RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
  }

  /**
   * What Hybrid glass does to its frost besides blurring: it averages colours as the PC does, and where there is no shader to
   * give it its tone afterwards, takes that here.
   */
  private fun toned(lens: GlassLens, blur: RenderEffect): RenderEffect {
    val face = lens.face ?: return blur
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      return if (face.gamma == 1f) blur else RenderEffect.createChainEffect(blur, HybridGlassShader.gamma(face.gamma))
    }
    if (face.panel >= 1f) return blur
    return RenderEffect.createChainEffect(RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(toneMatrix(face))), blur)
  }

  /** Lets the GPU have the layers back while the glass is off screen. */
  fun release() {
    lensNode.discardDisplayList()
    blurNode.discardDisplayList()
    aroundNode.discardDisplayList()
    applied = null
    recordedSource = null
    recordedRevision = -1L
  }
}
