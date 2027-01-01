package uk.co.benjaminwild.ultraqueue

import android.app.Activity
import android.content.Intent

/** No-op flavor hooks for the phone APK so TV-only code stays in src/tv/. */
object TvFlavorHooks {
    fun handlePairingIntent(activity: Activity, intent: Intent?): String? = null
    fun rememberServer(activity: Activity, url: String) {}
    fun discoverHosts(activity: Activity, onDone: (List<String>) -> Unit) = onDone(emptyList())
}
