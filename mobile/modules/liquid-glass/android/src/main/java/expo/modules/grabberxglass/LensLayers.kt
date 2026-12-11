package expo.modules.grabberxglass

import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.max

/** The frost is worked out at a quarter of the size once it is soft enough for that not to show. */
private const val DOWNSAMPLE = 4

/**
 * The layers that draw one piece of glass from a backdrop's picture: an optional blurred copy at a quarter of the
 * size, and over it the lens. Effects are made again only when the lens changes; a scroll only records the few
 * drawing calls anew.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class LensLayers {
  private val lensNode = RenderNode("GlassLens")
  private val blurNode = RenderNode("GlassFrost")
  private val painter = CanvasGlass()
  private val shader = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) DesktopGlassShader() else null
  private var applied: GlassLens? = null

  /** `offsetX`/`offsetY` is where the glass is on the backdrop. */
  fun draw(canvas: Canvas, picture: RenderNode, lens: GlassLens, width: Int, height: Int, offsetX: Int, offsetY: Int) {
    val liquid = shader != null
    val padX = if (liquid) lens.padX else 0
    val padTop = if (liquid) lens.padTop else 0
    val padBottom = if (liquid) lens.padBottom else 0
    val layerWidth = width + 2 * padX
    val layerHeight = height + padTop + padBottom
    val sigma = if (liquid) lens.blurSigma else max(lens.blurSigma, lens.fallbackSigma)
    val frosted = sigma >= 0.5f
    val scale = if (sigma >= DOWNSAMPLE) DOWNSAMPLE else 1
    val changed = applied !== lens

    if (frosted) {
      val frostWidth = (layerWidth + scale - 1) / scale
      val frostHeight = (layerHeight + scale - 1) / scale
      blurNode.setPosition(0, 0, frostWidth, frostHeight)
      val into = blurNode.beginRecording(frostWidth, frostHeight)
      into.drawColor(lens.surface)
      into.scale(1f / scale, 1f / scale)
      into.translate((padX - offsetX).toFloat(), (padTop - offsetY).toFloat())
      into.drawRenderNode(picture)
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
      into.translate((padX - offsetX).toFloat(), (padTop - offsetY).toFloat())
      into.drawRenderNode(picture)
    }
    lensNode.endRecording()

    if (changed) {
      applied = lens
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && shader != null) {
        lensNode.setRenderEffect(shader.effect(lens, padX + width / 2f, padTop + height / 2f, layerWidth.toFloat(), layerHeight.toFloat()))
      } else {
        val clip = Outline().apply { setRoundRect(0, 0, width, height, lens.radius * lens.unit) }
        lensNode.setOutline(clip)
        lensNode.clipToOutline = true
      }
    }

    if (liquid) {
      canvas.save()
      canvas.translate(-padX.toFloat(), -padTop.toFloat())
      canvas.drawRenderNode(lensNode)
      canvas.restore()
    } else {
      painter.shadow(canvas, lens, width, height)
      canvas.drawRenderNode(lensNode)
      painter.material(canvas, lens, width, height, lens.cover)
    }
  }

  /** Lets the GPU have the layers back while the glass is off screen. */
  fun release() {
    lensNode.discardDisplayList()
    blurNode.discardDisplayList()
  }
}
