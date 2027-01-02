package expo.modules.t3nativecontrols

import android.content.Context
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Window
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class T3KeyboardCommandsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3KeyboardCommands")

    Function("pressModifiers") { PressModifiers.current() }

    View(T3KeyboardCommandsView::class) {
      Prop("enabledCommands") { view: T3KeyboardCommandsView, commands: List<String> ->
        view.enabledCommands = commands.toSet()
      }
      Events("onCommand")
    }
  }
}

class T3KeyboardCommandsView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  private val onCommand by EventDispatcher()
  var enabledCommands = emptySet<String>()
  private val jumpModifier = JumpModifierTracker { held ->
    if (held && !enabledCommands.contains("thread.jump.1")) return@JumpModifierTracker false
    onCommand(mapOf("command" to if (held) "threadJumpHold" else "threadJumpRelease"))
    true
  }

  private var keyCapture: KeyCaptureCallback? = null

  // Keys reach views only along the focus path, and often nothing is focused, so capture them
  // where the activity's window receives them.
  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    installKeyCapture()
  }

  override fun onDetachedFromWindow() {
    keyCapture?.let { capture ->
      capture.detach()
      val window = appContext.currentActivity?.window
      if (window?.callback === capture) window.callback = capture.base
    }
    keyCapture = null
    super.onDetachedFromWindow()
  }

  // The activity can still be unknown at attach, and other code may swap the window callback, so
  // this runs again whenever the window gains focus.
  private fun installKeyCapture() {
    val window = appContext.currentActivity?.window
    val current = window?.callback
    if (window == null || current == null || current === keyCapture) return
    keyCapture?.detach()
    keyCapture = KeyCaptureCallback(current, ::handleKeyEvent).also { window.callback = it }
  }

  private fun handleKeyEvent(event: KeyEvent): Boolean {
    jumpModifier.onKeyEvent(event)
    val command = commandFor(event)?.takeIf { enabledCommands.contains(it) } ?: return false
    onCommand(mapOf("command" to command))
    return true
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) installKeyCapture()
    // A release while another window has focus never arrives.
    if (!hasWindowFocus) jumpModifier.release()
  }

  private fun commandFor(event: KeyEvent): String? {
    if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0 || !event.isCtrlPressed) {
      return null
    }
    val shift = event.isShiftPressed
    val alt = event.isAltPressed
    return when {
      shift && !alt -> shiftCommandFor(event.keyCode)
      alt && !shift -> altCommandFor(event.keyCode)
      !shift && !alt -> plainCommandFor(event.keyCode)
      else -> null
    }
  }

  private fun shiftCommandFor(keyCode: Int): String? =
    when (keyCode) {
      KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "paletteSubmitBeside"
      KeyEvent.KEYCODE_C -> "copyThreadReference"
      KeyEvent.KEYCODE_H -> "cycleHost"
      KeyEvent.KEYCODE_BACKSLASH -> "splitPane"
      KeyEvent.KEYCODE_RIGHT_BRACKET -> "nextPanel"
      // Ctrl+W deletes a word in a shell.
      KeyEvent.KEYCODE_W -> "closePanel"
      else -> null
    }

  private fun altCommandFor(keyCode: Int): String? =
    when (keyCode) {
      KeyEvent.KEYCODE_O -> "arrangeThreads"
      KeyEvent.KEYCODE_RIGHT_BRACKET -> "nextPane"
      KeyEvent.KEYCODE_LEFT_BRACKET -> "previousPane"
      KeyEvent.KEYCODE_W -> "closePane"
      KeyEvent.KEYCODE_T -> "reopenPanel"
      else -> null
    }

  private fun plainCommandFor(keyCode: Int): String? =
    when (keyCode) {
      in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> "thread.jump.${keyCode - KeyEvent.KEYCODE_1 + 1}"
      KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> "paletteSubmitBackground"
      else -> null
    }
}

/**
 * Tracks Ctrl held on its own, for the thread jump hints. [report] returns whether it reported a
 * hold, so a release is only reported after one.
 */
class JumpModifierTracker(private val report: (held: Boolean) -> Boolean) {
  private var reported = false

  fun onKeyEvent(event: KeyEvent) {
    val down = event.action == KeyEvent.ACTION_DOWN
    val ctrlKey = isCtrlKey(event.keyCode)
    val ctrlAlone = isCtrlAlone(event, ctrlKey)
    when {
      down && ctrlKey && ctrlAlone -> {
        if (!reported) reported = report(true)
      }
      // A digit keeps the hints for the next jump; any other key makes this another shortcut.
      down && ctrlAlone && event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 -> {}
      down || ctrlKey -> release()
    }
  }

  private fun isCtrlKey(keyCode: Int) =
    keyCode == KeyEvent.KEYCODE_CTRL_LEFT || keyCode == KeyEvent.KEYCODE_CTRL_RIGHT

  // The Ctrl key's own press may not carry the Ctrl meta state yet.
  private fun isCtrlAlone(event: KeyEvent, ctrlKey: Boolean) =
    (event.isCtrlPressed || ctrlKey) &&
      !event.isShiftPressed &&
      !event.isAltPressed &&
      !event.isMetaPressed

  fun release() {
    if (!reported) return
    reported = false
    report(false)
  }
}

/** Hands each key to [onKey] first, then to the window callback it wraps. */
class KeyCaptureCallback(
  val base: Window.Callback,
  onKey: (KeyEvent) -> Boolean
) : Window.Callback by base {
  private var onKey: ((KeyEvent) -> Boolean)? = onKey

  // Another callback may have wrapped this one, so a detached view stops capturing in place.
  fun detach() {
    onKey = null
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    onKey?.invoke(event) == true || base.dispatchKeyEvent(event)

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    PressModifiers.record(event)
    return base.dispatchTouchEvent(event)
  }
}

/**
 * The modifiers held during the latest touch, which a press handler in JavaScript reads. Bits as in
 * client-runtime's PRESS_MODIFIER_BITS.
 */
object PressModifiers {
  // A press is handled as its touch ends; anything later, such as a TalkBack activation, has none.
  private const val LIFETIME_MS = 1000L
  @Volatile private var latest = 0 to 0L

  fun record(event: MotionEvent) {
    var bits = 0
    if (event.metaState and KeyEvent.META_META_ON != 0) bits = bits or 1
    if (event.metaState and KeyEvent.META_CTRL_ON != 0) bits = bits or 2
    if (event.metaState and KeyEvent.META_SHIFT_ON != 0) bits = bits or 4
    if (event.metaState and KeyEvent.META_ALT_ON != 0) bits = bits or 8
    latest = bits to SystemClock.uptimeMillis()
  }

  fun current(): Int {
    val (bits, recordedAt) = latest
    return if (SystemClock.uptimeMillis() - recordedAt < LIFETIME_MS) bits else 0
  }
}
