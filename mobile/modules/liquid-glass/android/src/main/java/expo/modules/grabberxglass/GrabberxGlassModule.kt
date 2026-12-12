package expo.modules.grabberxglass

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class GrabberxGlassModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GrabberxGlass")

    View(GlassBackdropView::class) {
      Prop("active") { view: GlassBackdropView, value: Boolean? -> view.active = value ?: false }
    }

    View(GlassSurfaceView::class) {
      Prop("cornerRadius") { view: GlassSurfaceView, value: Float? -> view.material.cornerRadius = value ?: 0f }
      Prop("variant") { view: GlassSurfaceView, value: String? -> view.material.variant = value ?: "regular" }
      Prop("dark") { view: GlassSurfaceView, value: Boolean? -> view.material.dark = value ?: false }
      Prop("tintColor") { view: GlassSurfaceView, value: Int? -> view.material.tintColor = value }
      Prop("tintStrength") { view: GlassSurfaceView, value: Float? -> view.material.tintStrength = value ?: 1f }
      Prop("shadow") { view: GlassSurfaceView, value: Boolean? -> view.material.shadow = value ?: true }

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
      Prop("leans") { view: GlassSurfaceView, value: Boolean? -> view.leans = value ?: false }
      Prop("lens") { view: GlassSurfaceView, value: Boolean? -> view.material.lens = value ?: false }
      Prop("flash") { view: GlassSurfaceView, value: Int? -> view.flash = value ?: 0 }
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
