package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.view.InputDevice
import android.view.KeyEvent
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject

/** TV-only input bridge:
 *  - Maps gamepad / USB buzzer button presses to `uq-tv-buzzer` DOM events for Hit List.
 *  - Enumerates attached USB / Bluetooth / wired microphones for optional TV singer seats. */
object TvInputBridge {
    fun mapBuzzerKey(keyCode: Int): String? = when (keyCode) {
        KeyEvent.KEYCODE_BUTTON_A -> "A"
        KeyEvent.KEYCODE_BUTTON_B -> "B"
        KeyEvent.KEYCODE_BUTTON_X -> "X"
        KeyEvent.KEYCODE_BUTTON_Y -> "Y"
        KeyEvent.KEYCODE_BUTTON_L1 -> "L1"
        KeyEvent.KEYCODE_BUTTON_R1 -> "R1"
        KeyEvent.KEYCODE_BUTTON_SELECT -> "SELECT"
        KeyEvent.KEYCODE_BUTTON_START -> "START"
        else -> null
    }

    fun isGamepadSource(event: KeyEvent?): Boolean {
        val src = event?.source ?: return false
        return (src and InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD ||
            (src and InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
    }

    fun dispatchBuzzerIfMatched(webView: WebView?, keyCode: Int, event: KeyEvent?): Boolean {
        if (webView == null || event == null || event.repeatCount > 0) return false
        if (!isGamepadSource(event)) return false
        val button = mapBuzzerKey(keyCode) ?: return false
        val payload = JSONObject().apply {
            put("deviceId", event.deviceId)
            put("deviceName", event.device?.name ?: "Controller ${event.deviceId}")
            put("button", button)
            put("timestampMs", System.currentTimeMillis())
        }.toString()
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('uq-tv-buzzer',{detail:$payload}))",
            null,
        )
        return true
    }

    private fun micTypeLabel(type: Int): String = when {
        type == AudioDeviceInfo.TYPE_USB_DEVICE || type == AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
        android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O && type == AudioDeviceInfo.TYPE_USB_HEADSET -> "usb"
        type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "bluetooth"
        android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S && type == AudioDeviceInfo.TYPE_BLE_HEADSET -> "bluetooth"
        type == AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
        type == AudioDeviceInfo.TYPE_BUILTIN_MIC -> "builtin"
        else -> "other"
    }

    /** Return attached external/built-in microphones as a JSON array for Stage seat setup. */
    fun listInputMicsJson(context: Context): String {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return "[]"
        val out = JSONArray()
        for (dev in am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            val kind = micTypeLabel(dev.type)
            if (kind == "other") continue
            out.put(JSONObject().apply {
                put("id", dev.id)
                put("name", dev.productName?.toString()?.ifBlank { "TV Mic (${kind.uppercase()})" } ?: "TV Mic")
                put("type", kind)
            })
        }
        return out.toString()
    }
}
