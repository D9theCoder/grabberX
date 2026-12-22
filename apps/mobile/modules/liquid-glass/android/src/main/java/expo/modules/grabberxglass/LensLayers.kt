package expo.modules.grabberxglass

import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.max

/** The frost is worked out at a quarter of the size once it is soft enough for that not to show. */
private const val DOWNSAMPLE = 4

/**
 * The layers that draw one piece of glass from what is behind it: an optional blurred copy at a quarter of the
 * size, and over it the lens. Effects are made again only when the lens changes; a scroll only records the few
 * drawing calls anew, and a frame in which neither the lens nor what is behind it changed records nothing and draws
 * the layers as they were.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class LensLayers {
  private val lensNode = RenderNode("GlassLens")
  private val blurNode = RenderNode("GlassFrost")
  private val painter = CanvasGlass()
  private val shader = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) DesktopGlassShader else null

  // What the layers were last recorded for.
  private var applied: GlassLens? = null
  private var recordedSource: RenderNode? = null
  private var recordedVersion = -1L
  private var recordedRevision = -1L
  private var recordedWidth = 0
  private var recordedHeight = 0
  private var frosted = false
  private var drawnPadX = 0
  private var drawnPadTop = 0

  /**
   * `paint` draws what is behind the glass in the glass's own coordinates. `source`, `version` and `revision` say
   * when that picture changed, so it is painted again only then.
   */
  fun draw(
    canvas: Canvas,
    lens: GlassLens,
    width: Int,
    height: Int,
    source: RenderNode?,
    version: Long,
    revision: Long,
    paint: (Canvas) -> Unit,
  ) {
    val liquid = shader != null
    val padX = if (liquid) lens.padX else 0
    val padTop = if (liquid) lens.padTop else 0
    val padBottom = if (liquid) lens.padBottom else 0
    val layerWidth = width + 2 * padX
    val layerHeight = height + padTop + padBottom
    val changed = applied != lens
    val current = !changed && recordedSource === source && recordedVersion == version &&
      recordedRevision == revision && recordedWidth == width && recordedHeight == height && held()

    if (!current) {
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

    if (!liquid) painter.shadow(canvas, lens, width, height)
    replay(canvas)
  }

  /** Android empties every layer when the app leaves the screen, and says nothing: what was recorded is gone on return. */
  private fun held() = lensNode.hasDisplayList() && (!frosted || blurNode.hasDisplayList())

  fun replay(canvas: Canvas) {
    val lens = applied ?: return
    if (!lensNode.hasDisplayList()) return
    canvas.save()
    canvas.translate(-drawnPadX.toFloat(), -drawnPadTop.toFloat())
    // Android keeps the finished picture of a layer only while the clip around it, seen from the layer, stays the same.
    // The window's own clip moves past glass that scrolls, so without this one every frame of a scroll shaded it again.
    canvas.clipRect(0, 0, lensNode.width, lensNode.height)
    canvas.drawRenderNode(lensNode)
    canvas.restore()
    if (shader == null) painter.material(canvas, lens, recordedWidth, recordedHeight, lens.cover)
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
    val sigma = if (shader != null) lens.blurSigma else max(lens.blurSigma, lens.fallbackSigma)
    frosted = sigma >= 0.5f && !(shader != null && lens.opaque)
    val scale = if (sigma >= DOWNSAMPLE) DOWNSAMPLE else 1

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
      if (changed) {
        // Skia turns a radius into a deviation of 0.57735 × radius + 0.5.
        val radius = max(0.1f, (sigma / scale - 0.5f) / 0.57735f)
        blurNode.setRenderEffect(RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP))
      }
    }

    lensNode.setPosition(0, 0, layerWidth, layerHeight)
    val into = lensNode.beginRecording(layerWidth, layerHeight)
    into.drawColor(lens.surface)
    if (frosted) {
      into.scale(scale.toFloat(), scale.toFloat())
      into.drawRenderNode(blurNode)
    } else {
      into.translate(padX.toFloat(), padTop.toFloat())
      paint(into)
    }
    lensNode.endRecording()

    if (changed) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && shader != null) {
        lensNode.setRenderEffect(shader.effect(lens, padX + width / 2f, padTop + height / 2f, layerWidth.toFloat(), layerHeight.toFloat()))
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

  /** Lets the GPU have the layers back while the glass is off screen. */
  fun release() {
    lensNode.discardDisplayList()
    blurNode.discardDisplayList()
    applied = null
    recordedSource = null
    recordedRevision = -1L
  }
}
