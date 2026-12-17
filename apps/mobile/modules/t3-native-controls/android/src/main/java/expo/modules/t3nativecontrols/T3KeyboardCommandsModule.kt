package expo.modules.t3nativecontrols

import android.content.Context
import android.view.KeyEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class T3KeyboardCommandsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("T3KeyboardCommands")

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

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val command = commandFor(event)?.takeIf { enabledCommands.contains(it) }
    if (command != null) onCommand(mapOf("command" to command))
    return command != null || super.dispatchKeyEvent(event)
  }

  private fun commandFor(event: KeyEvent): String? {
    if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0 || event.isAltPressed) {
      return null
    }
    if (!event.isCtrlPressed && !event.isMetaPressed) {
      return when (event.keyCode) {
        KeyEvent.KEYCODE_DPAD_DOWN -> "paletteNext"
        KeyEvent.KEYCODE_DPAD_UP -> "palettePrevious"
        KeyEvent.KEYCODE_ESCAPE -> "paletteDismiss"
        else -> null
      }
    }
    if (event.isShiftPressed) {
      return when (event.keyCode) {
        KeyEvent.KEYCODE_C -> "copyThreadReference"
        KeyEvent.KEYCODE_B -> "brief"
        KeyEvent.KEYCODE_G -> "stage"
        KeyEvent.KEYCODE_ENTER -> "reply"
        KeyEvent.KEYCODE_D -> "settle"
        KeyEvent.KEYCODE_L -> "later"
        KeyEvent.KEYCODE_J -> "skip"
        KeyEvent.KEYCODE_K -> "ask"
        KeyEvent.KEYCODE_H -> "cycleHost"
        KeyEvent.KEYCODE_F -> "files"
        KeyEvent.KEYCODE_T -> "terminal"
        KeyEvent.KEYCODE_R -> "review"
        KeyEvent.KEYCODE_A -> "agents"
        else -> null
      }
    }
    return when (event.keyCode) {
      KeyEvent.KEYCODE_K -> "commandPalette"
      KeyEvent.KEYCODE_N -> "newTask"
      KeyEvent.KEYCODE_F -> "focusSearch"
      KeyEvent.KEYCODE_LEFT_BRACKET -> "back"
      KeyEvent.KEYCODE_BACKSLASH -> "toggleSidebar"
      in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 ->
        "thread.jump.${event.keyCode - KeyEvent.KEYCODE_1 + 1}"
      else -> null
    }
  }
}
