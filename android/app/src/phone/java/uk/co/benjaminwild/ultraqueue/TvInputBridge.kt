package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.view.KeyEvent
import android.webkit.WebView

/** No-op input bridge stub for the phone flavor. */
object TvInputBridge {
    fun dispatchBuzzerIfMatched(webView: WebView?, keyCode: Int, event: KeyEvent?): Boolean = false
    fun listInputMicsJson(context: Context): String = "[]"
}
