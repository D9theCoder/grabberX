package expo.modules.grabberxglass

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GrabberxGlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GrabberxGlass")

    View(GlassBackdropView::class) {
      Prop("active") { view: GlassBackdropView, value: Boolean? -> view.active = value ?: false }
      Prop("local") { view: GlassBackdropView, value: Boolean? -> view.local = value ?: false }
      Prop("ghost") { view: GlassBackdropView, value: String? -> view.ghost = value }
    }

    View(GlassEdgeView::class) {
      Prop("blur") { view: GlassEdgeView, value: Float? -> view.blur = value ?: 0f }
    }

    View(GlassSheenView::class) {
      Prop("cornerRadius") { view: GlassSheenView, value: Float? -> view.cornerRadius = value ?: 0f }
      Prop("dark") { view: GlassSheenView, value: Boolean? -> view.dark = value ?: false }
      Prop("sheen") { view: GlassSheenView, value: Float? -> view.sheen = value ?: 0f }

      OnViewDidUpdateProps { view: GlassSheenView -> view.commit() }
    }

    View(GlassPressView::class) {
      Prop("stretch") { view: GlassPressView, value: Boolean? -> view.stretch = value ?: true }
      Prop("pull") { view: GlassPressView, value: Boolean? -> view.pull = value ?: true }
      Prop("still") { view: GlassPressView, value: Boolean? -> view.still = value ?: false }
      Prop("nods") { view: GlassPressView, value: Int? -> view.nods = value ?: 0 }
    }

    View(GlassTrackView::class) {
      Events("onPick")
      Prop("spots") { view: GlassTrackView, value: List<Float>? -> view.spotList = value ?: emptyList() }
      Prop("index") { view: GlassTrackView, value: Int? -> view.chosen = value ?: 0 }
      Prop("optionTop") { view: GlassTrackView, value: Float? -> view.optionTop = value ?: 0f }
      Prop("optionHeight") { view: GlassTrackView, value: Float? -> view.optionHeight = value ?: 0f }
      Prop("pillRadius") { view: GlassTrackView, value: Float? -> view.pillRadius = value ?: -1f }
      Prop("highlight") { view: GlassTrackView, value: Int? -> view.highlight = value }
      Prop("under") { view: GlassTrackView, value: Int? -> view.under = value }
      Prop("fill") { view: GlassTrackView, value: Int? -> view.fill = value }
      Prop("fillRadius") { view: GlassTrackView, value: Float? -> view.fillRadius = value ?: 0f }
      Prop("fillOutset") { view: GlassTrackView, value: Float? -> view.fillOutset = value ?: 0f }
      Prop("dragging") { view: GlassTrackView, value: Boolean? -> view.dragging = value ?: true }
      Prop("lit") { view: GlassTrackView, value: Boolean? -> view.lit = value ?: true }
      Prop("overGlass") { view: GlassTrackView, value: Boolean? -> view.overGlass = value ?: false }
      Prop("still") { view: GlassTrackView, value: Boolean? -> view.still = value ?: false }

      OnViewDidUpdateProps { view: GlassTrackView -> view.commit() }
    }

    View(GlassSurfaceView::class) {
      Prop("cornerRadius") { view: GlassSurfaceView, value: Float? -> view.material.cornerRadius = value ?: 0f }
      Prop("variant") { view: GlassSurfaceView, value: String? -> view.material.variant = value ?: "regular" }
      Prop("dark") { view: GlassSurfaceView, value: Boolean? -> view.material.dark = value ?: false }
      Prop("tintColor") { view: GlassSurfaceView, value: Int? -> view.material.tintColor = value }
      Prop("ground") { view: GlassSurfaceView, value: Int? -> view.material.ground = value }
      Prop("tintStrength") { view: GlassSurfaceView, value: Float? -> view.material.tintStrength = value ?: 1f }
      Prop("shadow") { view: GlassSurfaceView, value: Boolean? -> view.material.shadow = value ?: true }

      Prop("hybrid") { view: GlassSurfaceView, value: Boolean? -> view.material.hybrid = value ?: false }
      Prop("frosted") { view: GlassSurfaceView, value: Boolean? -> view.material.frosted = value ?: false }
      Prop("grown") { view: GlassSurfaceView, value: Float? -> view.material.grown = value ?: 1f }
      Prop("shapeX") { view: GlassSurfaceView, value: Float? -> view.swelling.x = value ?: 0f }
      Prop("shapeY") { view: GlassSurfaceView, value: Float? -> view.swelling.y = value ?: 0f }
      Prop("shapeWidth") { view: GlassSurfaceView, value: Float? -> view.swelling.width = value ?: 0f }
      Prop("shapeHeight") { view: GlassSurfaceView, value: Float? -> view.swelling.height = value ?: 0f }
      Prop("emerged") { view: GlassSurfaceView, value: Float? -> view.material.emerged = value ?: 1f }
      Prop("hostX") { view: GlassSurfaceView, value: Float? -> view.swelling.hostX = value ?: 0f }
      Prop("hostY") { view: GlassSurfaceView, value: Float? -> view.swelling.hostY = value ?: 0f }
      Prop("hostWidth") { view: GlassSurfaceView, value: Float? -> view.swelling.hostWidth = value ?: 0f }
      Prop("hostHeight") { view: GlassSurfaceView, value: Float? -> view.swelling.hostHeight = value ?: 0f }
      Prop("neckWidth") { view: GlassSurfaceView, value: Float? -> view.swelling.neckWidth = value ?: 0f }
      Prop("neckSoft") { view: GlassSurfaceView, value: Float? -> view.swelling.neckSoft = value ?: 0f }
      Prop("neckFade") { view: GlassSurfaceView, value: Float? -> view.swelling.neckFade = value ?: 0f }
      Prop("floating") { view: GlassSurfaceView, value: Boolean? -> view.material.floating = value ?: false }
      Prop("frost") { view: GlassSurfaceView, value: Float? -> view.material.frost = value ?: 100f }
      Prop("edge") { view: GlassSurfaceView, value: Float? -> view.material.edge = value ?: 100f }
      Prop("transparency") { view: GlassSurfaceView, value: Float? -> view.material.transparency = value ?: 50f }
      Prop("blur") { view: GlassSurfaceView, value: Float? -> view.material.blur = value ?: 0f }
      Prop("bend") { view: GlassSurfaceView, value: Float? -> view.material.bend = value ?: 100f }
      Prop("bendStyle") { view: GlassSurfaceView, value: String? -> view.material.bendStyle = value ?: "rim" }
      Prop("fringe") { view: GlassSurfaceView, value: Float? -> view.material.fringe = value ?: 0f }
      Prop("magnify") { view: GlassSurfaceView, value: Float? -> view.material.magnify = value ?: 0f }
      Prop("saturation") { view: GlassSurfaceView, value: Float? -> view.material.saturation = value ?: 100f }
      Prop("shine") { view: GlassSurfaceView, value: Float? -> view.material.shine = value ?: 100f }
      Prop("shadowStrength") { view: GlassSurfaceView, value: Float? -> view.material.shadowStrength = value ?: 100f }

      Prop("interactive") { view: GlassSurfaceView, value: Boolean? -> view.interactive = value ?: false }
      Prop("pressed") { view: GlassSurfaceView, value: Boolean? -> view.held = value ?: false }
      Prop("touchX") { view: GlassSurfaceView, value: Float? -> view.touchX = value ?: 0f }
      Prop("touchY") { view: GlassSurfaceView, value: Float? -> view.touchY = value ?: 0f }
      Prop("glows") { view: GlassSurfaceView, value: Boolean? -> view.glows = value ?: false }
      Prop("tilts") { view: GlassSurfaceView, value: Boolean? -> view.tilts = value ?: false }
      Prop("sheen") { view: GlassSurfaceView, value: Float? -> view.material.sheen = value ?: 0f }
      Prop("leans") { view: GlassSurfaceView, value: Boolean? -> view.leans = value ?: false }
      Prop("lens") { view: GlassSurfaceView, value: Boolean? -> view.material.lens = value ?: false }
      Prop("overGlass") { view: GlassSurfaceView, value: Boolean? -> view.material.overGlass = value ?: false }
      Prop("restWidth") { view: GlassSurfaceView, value: Float? -> view.material.restWidth = value ?: 0f }
      Prop("restHeight") { view: GlassSurfaceView, value: Float? -> view.material.restHeight = value ?: 0f }
      Prop("choice") { view: GlassSurfaceView, value: Int? -> view.choice = value ?: 0 }
      Prop("choiceHeight") { view: GlassSurfaceView, value: Float? -> view.choiceHeight = value ?: 0f }
      Prop("drop") { view: GlassSurfaceView, value: Float? -> view.drop = value ?: 0f }
      Prop("dropSize") { view: GlassSurfaceView, value: Float? -> view.dropSize = value ?: 0f }
      Prop("bodyInset") { view: GlassSurfaceView, value: Float? -> view.material.bodyInset = value ?: 0f }
      Prop("still") { view: GlassSurfaceView, value: Boolean? -> view.still = value ?: false }
      Prop("group") { view: GlassSurfaceView, value: String? -> view.group = value }
      Prop("merge") { view: GlassSurfaceView, value: Boolean? -> view.merge = value ?: true }

      OnViewDidUpdateProps { view: GlassSurfaceView -> view.commit() }
    }
  }
}
