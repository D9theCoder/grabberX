package expo.modules.grabberxglass

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.PowerManager
import android.view.Choreographer
import android.view.Surface
import android.view.View
import kotlin.math.hypot
import kotlin.math.min

/** Leaning by this share of gravity (about 13 degrees) brings the light all the way round to that side. */
private const val TILT_FULL = 0.22f
/** Less light than this is none, so that glass at rest is the PC's to the last bit. */
private const val TILT_NONE = 0.02f
/** A hand is never still: the light stays where it is until the phone has leaned this much further. */
private const val TILT_DEAD = 0.06f
/** The least change that is worth drawing the glass again for. */
private const val TILT_STEP = 0.02f
/** Seconds in which however the phone is held becomes its rest, in bed as at a table. */
private const val TILT_REST = 8f
/** Seconds that take the shake out of what the sensor says. */
private const val TILT_CALM = 0.06f
private const val TILT_FOLLOW = 9f
/** A pause shorter than this, as when one screen makes way for another, keeps the rest that was found. */
private const val TILT_PAUSE_NS = 1_000_000_000L

/** Something that is drawn anew as the phone is tilted. */
internal interface TiltLit {
  val view: View

  fun tiltChanged()
}

/** How much of the light comes from the side of a lean this big, as a share of gravity. */
internal fun tiltShare(lean: Float): Float {
  val share = smoothstep(0f, TILT_FULL, lean)
  return if (share < TILT_NONE) 0f else share
}

/**
 * The light on the glass as the phone is tilted, as the PC's follows the pointer: it stays where it is in the room, so it comes
 * from the side that is now the higher one. Android's gravity sensor, which joins the gyroscope and the accelerometer, says
 * how the phone is held. It is listened to only while glass that asks for it is on the screen, and not in Battery Saver.
 * UI thread only.
 */
internal object TiltLight : SensorEventListener, Choreographer.FrameCallback {
  /** The way the light comes from, y down, and as long as how much of it does: 0 is the light the glass has by itself. */
  var x = 0f
    private set
  var y = 0f
    private set

  private val watchers = LinkedHashSet<TiltLit>()
  private val goingX = Spring()
  private val goingY = Spring()
  private var towardX = 0f
  private var towardY = 0f
  private var sensors: SensorManager? = null
  private var power: PowerManager? = null
  private var listening = false
  private var ticking = false
  private var framed = 0L
  private var sensed = 0L
  private var turn = Surface.ROTATION_0
  private var rested = false
  private var calmX = 0f
  private var calmY = 0f
  private var restX = 0f
  private var restY = 0f

  private val powerChanged = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = listen()
  }

  fun watch(lit: TiltLit) {
    if (!watchers.add(lit) || watchers.size > 1) return
    val app = lit.view.context.applicationContext
    if (sensors == null) {
      sensors = app.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      power = app.getSystemService(Context.POWER_SERVICE) as? PowerManager
    }
    app.registerReceiver(powerChanged, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
    listen()
  }

  fun unwatch(lit: TiltLit) {
    if (!watchers.remove(lit) || watchers.isNotEmpty()) return
    lit.view.context.applicationContext.unregisterReceiver(powerChanged)
    listen()
    Choreographer.getInstance().removeFrameCallback(this)
    ticking = false
  }

  private fun listen() {
    val wanted = watchers.isNotEmpty() && power?.isPowerSaveMode != true
    if (wanted == listening) return
    val manager = sensors ?: return
    if (wanted) {
      val sensor = manager.getDefaultSensor(Sensor.TYPE_GRAVITY) ?: manager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: return
      listening = manager.registerListener(this, sensor, SensorManager.SENSOR_DELAY_GAME)
    } else {
      manager.unregisterListener(this)
      listening = false
      // Battery Saver: the light goes back to where the glass has it.
      if (watchers.isNotEmpty()) head(0f, 0f)
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

  override fun onSensorChanged(event: SensorEvent) {
    val display = watchers.firstOrNull()?.view?.display ?: return
    val (sideways, upward) = event.values.let {
      when (display.rotation) {
        Surface.ROTATION_90 -> Pair(-it[1], it[0])
        Surface.ROTATION_180 -> Pair(-it[0], -it[1])
        Surface.ROTATION_270 -> Pair(it[1], -it[0])
        else -> Pair(it[0], it[1])
      }
    }
    val upX = sideways / SensorManager.GRAVITY_EARTH
    val upY = upward / SensorManager.GRAVITY_EARTH
    val since = event.timestamp - sensed
    sensed = event.timestamp
    if (!rested || display.rotation != turn || since > TILT_PAUSE_NS) {
      rested = true
      turn = display.rotation
      calmX = upX
      calmY = upY
      restX = upX
      restY = upY
    }
    val dt = since / 1e9f
    calmX += (upX - calmX) * min(1f, dt / TILT_CALM)
    calmY += (upY - calmY) * min(1f, dt / TILT_CALM)
    restX += (calmX - restX) * min(1f, dt / TILT_REST)
    restY += (calmY - restY) * min(1f, dt / TILT_REST)

    val leanX = calmX - restX
    val leanY = restY - calmY
    val lean = hypot(leanX, leanY)
    val share = tiltShare(lean)
    if (share == 0f) {
      if (towardX != 0f || towardY != 0f) head(0f, 0f)
      return
    }
    val nextX = leanX / lean * share
    val nextY = leanY / lean * share
    if (hypot(nextX - towardX, nextY - towardY) >= TILT_DEAD) head(nextX, nextY)
  }

  private fun head(x: Float, y: Float) {
    towardX = x
    towardY = y
    if (ticking) return
    ticking = true
    framed = 0L
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(now: Long) {
    val dt = if (framed == 0L) 1f / 60f else ((now - framed) / 1e9f).coerceIn(1f / 1000f, 1f / 30f)
    framed = now
    val across = goingX.step(towardX, TILT_FOLLOW, 1f, dt)
    val along = goingY.step(towardY, TILT_FOLLOW, 1f, dt)
    val moving = across || along
    if (hypot(goingX.x - x, goingY.x - y) >= TILT_STEP || !moving) {
      x = goingX.x
      y = goingY.x
      for (lit in watchers) lit.tiltChanged()
    }
    ticking = moving
    if (moving) Choreographer.getInstance().postFrameCallback(this)
  }
}
