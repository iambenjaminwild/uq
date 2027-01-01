package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.webkit.WebView

/** No-op performance stub for the phone flavor. */
object TvPerformance {
    fun isLowRamDevice(context: Context): Boolean = false
    fun decorateStageUrl(context: Context, url: String): String = url
    fun applyWebViewTuning(context: Context, webView: WebView) {}
}
