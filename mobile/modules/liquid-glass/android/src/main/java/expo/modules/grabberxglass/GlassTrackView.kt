package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.ViewTreeObserver
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** GlassLens in glass-lens.tsx: the lens swells while it travels or is held, and is designed 1.35 option heights tall. */
private const val TRAVEL_W = 0.12f
private const val TRAVEL_H = 0.35f
/**
 * A press on another option is held this long before glass appears under it; a quicker one sends the lens travelling.
 * The PC waits 100 ms, as long as a mouse click lasts. A finger's tap lasts longer, often 100 to 200 ms, so at 100 ms
 * many taps grew glass under the finger and never sent the lens across.
 */
private const val HOLD_MS = 220L
/** How long the pick has to arrive from JavaScript after a press that chose something lets go. */
private const val GRACE_MS = 150L
private const val PICK_MS = 500L
private const val SCROLL_DP = 8f
private const val HIGHLIGHT_FADE = 0.14f

/** SPRINGS.slide and drag in engine.ts. */
private const val SLIDE_OMEGA = 14f
private const val SLIDE_ZETA = 0.75f
private const val DRAG_OMEGA = 40f
private const val DRAG_ZETA = 0.999f

/** An option along the track, dp. */
private data class Spot(val left: Float, val width: Float) {
  val center get() = left + width / 2f
}

/**
 * A segmented control's or tab bar's sliding lens, as GlassLens on the PC: a frosted pill on the chosen option that turns
 * to clear glass as it travels or is held, bends the labels under it, can be dragged, and grows out of a press held on
 * another option. It draws nothing of its own but the fading pill: its children are the labels, two hidden copies of
 * them for the lens to look at, and the lens.
 */
class GlassTrackView(context: Context, appContext: AppContext) : ExpoView(context, appContext), LensContent {
  val onPick by EventDispatcher<Map<String, Any>>()

  private var spots: List<Spot> = emptyList()
  private var index = 0
  var optionTop = 0f
  var optionHeight = 0f
  /** dp; negative for a pill. */
  var pillRadius = -1f
  var highlight: Int? = null
  /** What the track lies on and its own fill, painted under the labels the lens looks at. */
  var under: Int? = null
  var fill: Int? = null
  var fillRadius = 0f
  var fillOutset = 0f
  var dragging = true
  var lit = true
    set(value) {
      if (field == value) return
      field = value
      lens?.animate()?.alpha(if (value) 1f else 0f)?.setDuration(120)?.start()
    }
  var still = false

  private var lens: GlassSurfaceView? = null
  private var back: GlassBackdropView? = null
  private var front: GlassBackdropView? = null
  private var capsule: GlassSurfaceView? = null

  private val x = Spring()
  private val w = Spring()
  private val press = Spring()
  private val bud = Spring(1f)
  private var placed = false
  private var active = false
  private var pressed = false
  private var finger = -1
  private var moved = false
  private var claimed = false
  private var apart = false
  private var leaving = false
  private var wasTraveling = false
  private var downX = 0f
  private var downY = 0f
  private var dragX: Float? = null
  /** The option a drag was let go on, until JavaScript says so too. */
  private var picked: Int? = null
  private var highlightAlpha = 0f
  /**
   * How far a finger goes before the press is a drag, dp: the system's touch slop. A finger wobbles further than a
   * mouse does in a click, and 4 dp turned many taps into drags that grew glass under the finger instead.
   */
  private val movedDp = ViewConfiguration.get(context).scaledTouchSlop / context.resources.displayMetrics.density

  private var ticking = false
  private var lastFrame = 0L
  private val frame = Choreographer.FrameCallback { now -> tick(now) }
  private val follow = ViewTreeObserver.OnPreDrawListener {
    find()
    apply()
    followContent()
    true
  }
  private val appear = Runnable { grow() }
  private val goOut = Runnable { leave() }
  private val forget = Runnable {
    picked = null
    wake()
  }

  private var contentRevision = 0L
  override val revision: Long
    get() = contentRevision + (back?.backdropVersion ?: 0L) + (front?.backdropVersion ?: 0L) + (capsule?.drawn ?: 0L)

  private val viewMap = ViewMap()
  private val map = Matrix()
  private val values = FloatArray(9)
  private val seen = FloatArray(27)
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val box = RectF()

  init {
    clipChildren = false
    clipToPadding = false
    setWillNotDraw(false)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(follow)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(follow)
    Choreographer.getInstance().removeFrameCallback(frame)
    ticking = false
    removeCallbacks(appear)
    removeCallbacks(goOut)
    removeCallbacks(forget)
    stop()
    release()
    super.onDetachedFromWindow()
  }

  private fun release() {
    lens?.let {
      it.content = null
      back?.unwatch(it)
      front?.unwatch(it)
    }
    lens = null
    back = null
    front = null
    capsule = null
  }

  /** The lens and the two hidden label layers among the children, and the glass of a capsule around the track. */
  private fun find() {
    if (lens?.isAttachedToWindow == true && back?.isAttachedToWindow == true && front?.isAttachedToWindow == true) return
    release()
    fun look(group: ViewGroup) {
      for (i in 0 until group.childCount) {
        val child = group.getChildAt(i)
        when {
          child is GlassSurfaceView -> lens = child
          child is GlassBackdropView && child.ghost == "back" -> back = child
          child is GlassBackdropView && child.ghost == "front" -> front = child
          child is ViewGroup -> look(child)
        }
      }
    }
    look(this)
    var parent = parent as? ViewGroup
    var steps = 0
    while (parent != null && capsule == null && steps++ < 5) {
      for (i in 0 until parent.childCount) {
        val child = parent.getChildAt(i)
        if (child is GlassSurfaceView && child !== lens) capsule = child
      }
      parent = parent.parent as? ViewGroup
    }
    // Only a capsule is painted under the lens; a track with a fill of its own has none.
    if (fill != null) capsule = null
    val found = lens ?: return
    found.content = this
    found.alpha = if (lit) 1f else 0f
    back?.watch(found)
    front?.watch(found)
  }

  /** Bumps the lens's picture when the things it paints have moved against it. */
  private fun followContent() {
    val target = lens ?: return
    var changed = false
    listOf<View?>(back, front, capsule).forEachIndexed { i, view ->
      if (view == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@forEachIndexed
      viewMap.between(view, target, map)
      map.getValues(values)
      for (j in 0 until 9) {
        if (abs(values[j] - seen[i * 9 + j]) > 0.01f) changed = true
        seen[i * 9 + j] = values[j]
      }
    }
    if (!changed) return
    contentRevision++
    target.invalidate()
  }

  override fun paintBehind(canvas: Canvas) {
    val target = lens ?: return
    val density = resources.displayMetrics.density
    under?.let { canvas.drawColor(it) }
    fill?.let {
      val out = fillOutset * density
      box.set(-out, -out, target.width + out, target.height + out)
      paint.color = it
      canvas.drawRoundRect(box, fillRadius * density, fillRadius * density, paint)
    }
    capsule?.let { through(canvas, it, target) { into -> it.replay(into) } }
    back?.let { through(canvas, it, target) { into -> it.paint(into) } }
  }

  override fun paintFront(canvas: Canvas) {
    val target = lens ?: return
    front?.let { through(canvas, it, target) { into -> it.paint(into) } }
  }

  private fun through(canvas: Canvas, from: View, to: View, draw: (Canvas) -> Unit) {
    val saved = canvas.save()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      viewMap.between(from, to, map)
      canvas.concat(map)
    }
    draw(canvas)
    canvas.restoreToCount(saved)
  }

  /** The options as left and width pairs, dp. */
  var spotList: List<Float> = emptyList()
  var chosen = 0

  /** Called once after React has set the props of one update. */
  fun commit() {
    if (!placed) {
      index = chosen
      setSpots(spotList)
    } else {
      setSpots(spotList)
      moveTo(chosen)
    }
    contentRevision++
    lens?.invalidate()
    apply()
    invalidate()
  }

  private fun setSpots(list: List<Float>) {
    val next = list.chunked(2).filter { it.size == 2 }.map { Spot(it[0], it[1]) }
    if (next == spots) return
    spots = next
    val spot = spots.getOrNull(picked ?: index) ?: return
    if (!active) {
      x.snap(spot.center)
      w.snap(spot.width)
      placed = true
      apply()
    } else {
      wake()
    }
  }

  private fun moveTo(next: Int) {
    if (next == index && placed) return
    removeCallbacks(forget)
    picked = null
    val from = spots.getOrNull(index)
    index = next
    val spot = spots.getOrNull(next) ?: return
    // Glass that appeared under the press is the choice's lens from here on: it settles.
    if (apart) {
      apart = false
      leaving = false
      removeCallbacks(goOut)
    }
    if (!placed || still || !isAttachedToWindow || from == null) {
      x.snap(spot.center)
      w.snap(spot.width)
      placed = true
      if (active && !pressed) stop()
      apply()
      return
    }
    start(from)
    wake()
  }

  private fun start(at: Spot) {
    if (active) return
    x.snap(at.center)
    w.snap(at.width)
    active = true
  }

  private fun stop() {
    active = false
    press.snap(0f)
    apart = false
    leaving = false
    bud.snap(1f)
    highlightAlpha = 0f
    wasTraveling = false
    spots.getOrNull(picked ?: index)?.let {
      x.snap(it.center)
      w.snap(it.width)
    }
    apply()
    invalidate()
  }

  private fun nearest(at: Float): Int = spots.indices.minByOrNull { abs(spots[it].center - at) } ?: 0

  private fun within(at: Float): Int? = spots.indices.firstOrNull { at >= spots[it].left && at < spots[it].left + spots[it].width }

  /** Glass grows out of a press held on another option, already clear, while the chosen one's pill fades. */
  private fun grow() {
    if (!pressed || active || spots.isEmpty()) return
    val at = dragX ?: downX
    val near = spots[nearest(at)]
    x.snap(at.coerceIn(spots.first().center, spots.last().center))
    w.snap(near.width)
    bud.snap(0f)
    press.snap(1f)
    apart = true
    active = true
    dragX = at
    highlightAlpha = 1f
    wake()
  }

  /** The press chose nothing: the glass goes back into the point it grew from and the pill returns. */
  private fun leave() {
    if (!apart || pressed) return
    leaving = true
    wake()
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> down(event)
      MotionEvent.ACTION_MOVE -> move(event)
      MotionEvent.ACTION_UP -> up(event, cancelled = false)
      MotionEvent.ACTION_CANCEL -> up(event, cancelled = true)
    }
    val handled = super.dispatchTouchEvent(event)
    return handled || (event.actionMasked == MotionEvent.ACTION_DOWN && finger != -1)
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean = claimed

  override fun onTouchEvent(event: MotionEvent): Boolean = finger != -1 || claimed

  private fun down(event: MotionEvent) {
    claimed = false
    finger = -1
    if (!dragging || still || !lit) return
    val density = resources.displayMetrics.density
    val at = event.x / density
    val option = within(at) ?: return
    removeCallbacks(appear)
    removeCallbacks(goOut)
    if (leaving) stop()
    pressed = true
    finger = event.getPointerId(0)
    moved = false
    downX = at
    downY = event.y / density
    dragX = null
    // On the chosen option the lens opens in place at once; on another a quick tap sends it travelling.
    val other = !active && option != index
    if (other) {
      postDelayed(appear, HOLD_MS)
    } else {
      spots.getOrNull(index)?.let { start(it) }
    }
    wake()
  }

  private fun move(event: MotionEvent) {
    if (finger == -1) return
    val density = resources.displayMetrics.density
    val at = event.x / density
    val dx = abs(at - downX)
    val dy = abs(event.y / density - downY)
    if (!moved) {
      // Going up or down first, it is the page's scroll.
      if (dy > SCROLL_DP && dy > dx) {
        up(event, cancelled = true)
        return
      }
      if (dx < movedDp) return
      moved = true
    }
    if (!claimed && dx >= dy) {
      claimed = true
      parent?.requestDisallowInterceptTouchEvent(true)
      NativeGestureUtil.notifyNativeGestureStarted(this, event)
    }
    dragX = at
    // Dragged before it was held long enough: the glass appears now.
    if (!active) {
      removeCallbacks(appear)
      grow()
    }
    wake()
  }

  private fun up(event: MotionEvent, cancelled: Boolean) {
    if (finger == -1) return
    finger = -1
    removeCallbacks(appear)
    pressed = false
    val at = dragX
    if (moved && at != null && !cancelled && spots.isNotEmpty()) {
      val near = nearest(at)
      if (near != index) {
        picked = near
        postDelayed(forget, PICK_MS)
        onPick(mapOf("index" to near))
      }
      apart = false
    }
    if (apart) {
      if (cancelled) leave() else postDelayed(goOut, GRACE_MS)
    }
    dragX = null
    if (claimed) {
      NativeGestureUtil.notifyNativeGestureEnded(this, event)
      parent?.requestDisallowInterceptTouchEvent(false)
      claimed = false
    }
    wake()
  }

  private fun wake() {
    if (ticking || !isAttachedToWindow) return
    ticking = true
    lastFrame = 0L
    Choreographer.getInstance().postFrameCallback(frame)
  }

  private fun tick(now: Long) {
    val dt = if (lastFrame == 0L) 1f / 60f else ((now - lastFrame) / 1e9f).coerceIn(1f / 1000f, 1f / 30f)
    lastFrame = now
    val moving = step(dt)
    apply()
    invalidate()
    if (moving && isAttachedToWindow) {
      Choreographer.getInstance().postFrameCallback(frame)
    } else {
      ticking = false
    }
  }

  private fun step(dt: Float): Boolean {
    if (!active) return false
    val target = spots.getOrNull(picked ?: index) ?: return false
    if (still) {
      stop()
      return false
    }
    val at = dragX
    var goalX = target.center
    var goalW = target.width
    if (at != null) {
      goalX = at.coerceIn(spots.first().center, spots.last().center)
      goalW = spots[nearest(at)].width
    } else if (apart) {
      // Let go, it stays where it appeared.
      goalX = x.x
      goalW = w.x
    }
    val omega = if (at != null) DRAG_OMEGA else SLIDE_OMEGA
    val zeta = if (at != null) DRAG_ZETA else SLIDE_ZETA
    var moving = x.step(goalX, omega, zeta, dt)
    moving = w.step(goalW, omega, zeta, dt) || moving
    // It stays clear until it is within 6 % of an option's width of where it is going.
    val traveling = at == null && abs(x.x - goalX) > target.width * 0.06f
    // A lens that arrives by itself is lit softly as it lands.
    if (wasTraveling && !traveling && !pressed && !apart && !leaving) lens?.flashNow()
    wasTraveling = traveling
    val open = pressed || traveling || apart
    moving = press.step(if (open) 1f else 0f, PRESS_OMEGA, PRESS_ZETA, dt) || moving
    moving = bud.step(if (leaving) 0f else 1f, PRESS_OMEGA, PRESS_ZETA, dt) || moving
    val pill = if (apart && !leaving) 0f else if (apart) 1f else highlightAlpha
    val faded = highlightAlpha + (pill - highlightAlpha).coerceIn(-dt / HIGHLIGHT_FADE, dt / HIGHLIGHT_FADE)
    moving = faded != highlightAlpha || moving
    highlightAlpha = if (apart) faded else 0f
    if (leaving && bud.x < 0.02f) {
      stop()
      return false
    }
    if (!moving && !pressed && !apart && lens?.glowing != true) {
      stop()
      return false
    }
    return moving || lens?.glowing == true
  }

  /** Puts the lens where the springs have it. */
  private fun apply() {
    val target = lens ?: return
    if (!placed || target.width == 0 || optionHeight <= 0f) return
    val density = resources.displayMetrics.density
    val s = bud.x.coerceIn(0f, 1.15f)
    val p = press.x.coerceIn(-0.12f, 1.15f)
    val halfX = w.x / 2f * (1f + TRAVEL_W * p) * s * density
    val halfY = optionHeight / 2f * (1f + TRAVEL_H * p) * s * density
    val unit = max(0.01f, optionHeight * (1f + TRAVEL_H) / DESIGN_HEIGHT * s * density)
    val radius = if (pillRadius < 0f) -1f else min(pillRadius * (1f + TRAVEL_H * p) * s * density, min(halfX, halfY))
    target.followPress(press.x)
    target.place(
      GlassShape(
        x.x * density - target.width / 2f,
        (optionTop + optionHeight / 2f) * density - target.height / 2f,
        halfX,
        halfY,
        radius,
        unit,
      ),
    )
  }

  override fun drawChild(canvas: Canvas, child: View, drawingTime: Long): Boolean {
    if (highlightAlpha > 0.01f && holdsLens(child)) drawHighlight(canvas)
    return super.drawChild(canvas, child, drawingTime)
  }

  private fun holdsLens(child: View): Boolean {
    var current: View? = lens
    while (current != null && current !== this) {
      if (current === child) return true
      current = current.parent as? View
    }
    return false
  }

  /** The chosen option's flat pill, with its label in the chosen colour, while the glass is away from it. */
  private fun drawHighlight(canvas: Canvas) {
    val spot = spots.getOrNull(index) ?: return
    val color = highlight ?: return
    val density = resources.displayMetrics.density
    box.set(spot.left * density, optionTop * density, (spot.left + spot.width) * density, (optionTop + optionHeight) * density)
    val radius = if (pillRadius < 0f) box.height() / 2f else pillRadius * density
    val saved = canvas.saveLayerAlpha(box.left, box.top, box.right, box.bottom, (highlightAlpha * 255).roundToInt())
    paint.color = color
    canvas.drawRoundRect(box, radius, radius, paint)
    canvas.clipRect(box)
    front?.let { through(canvas, it, this) { into -> it.paint(into) } }
    canvas.restoreToCount(saved)
  }
}
