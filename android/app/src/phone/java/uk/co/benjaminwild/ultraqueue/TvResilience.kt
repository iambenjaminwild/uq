package uk.co.benjaminwild.ultraqueue

import android.app.Activity
import android.webkit.RenderProcessGoneDetail

/** No-op resilience stub for the phone flavor. */
object TvResilience {
    @Volatile var lastFps: Int = 0
    fun handleRenderProcessGone(
        activity: Activity,
        detail: RenderProcessGoneDetail?,
        reload: () -> Unit,
    ): Boolean = false
    fun resetCrashCounter() {}
    fun collectAndShowDiagnostics(activity: Activity, realBase: String) {}
}
