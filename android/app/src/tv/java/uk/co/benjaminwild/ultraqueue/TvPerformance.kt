package uk.co.benjaminwild.ultraqueue

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.view.WindowManager
import android.webkit.WebSettings
import android.webkit.WebView

/** Optional native chart-video player contract for future Media3/ExoPlayer
 *  integration when WebView hardware decode drops frames on low-end TVs. */
interface TvVideoPlayer {
    fun load(url: String, startMs: Long)
    fun play()
    fun pause()
    fun seekTo(ms: Long)
    fun release()
}

/** TV-only performance tuning: 1080p logical cap on 4K displays, auto `?lite=1`
 *  mode on low-RAM devices, and conservative WebView cache/render settings. */
object TvPerformance {
    const val LOW_RAM_THRESHOLD_MB = 192
    const val TARGET_LOGICAL_WIDTH = 1920
    const val TARGET_LOGICAL_HEIGHT = 1080

    fun isLowRamDevice(context: Context): Boolean {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return false
        return am.isLowRamDevice || am.memoryClass <= LOW_RAM_THRESHOLD_MB
    }

    /** Compute WebView initial scale (%) so 4K panels render Stage at 1080p logical pixels. */
    fun computeInitialScalePercent(widthPx: Int, heightPx: Int): Int {
        if (widthPx <= TARGET_LOGICAL_WIDTH || heightPx <= TARGET_LOGICAL_HEIGHT) return 0
        val scale = (widthPx.toFloat() / TARGET_LOGICAL_WIDTH.toFloat()) * 100f
        return scale.toInt().coerceIn(100, 300)
    }

    /** Append `lite=1` query flag to the Stage URL on low-RAM Android TV devices. */
    fun decorateStageUrl(context: Context, url: String): String {
        if (!isLowRamDevice(context)) return url
        if (url.contains("lite=")) return url
        return if (url.contains("#")) {
            val base = url.substringBefore("#")
            val hash = url.substringAfter("#")
            val sep = if (base.contains("?")) "&" else "?"
            "${base}${sep}lite=1#$hash"
        } else {
            val sep = if (url.contains("?")) "&" else "?"
            "${url}${sep}lite=1"
        }
    }

    fun applyWebViewTuning(context: Context, webView: WebView) {
        val dm = context.resources.displayMetrics
        val scale = computeInitialScalePercent(dm.widthPixels, dm.heightPixels)
        if (scale > 0) webView.setInitialScale(scale)
        webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
        if (isLowRamDevice(context) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
        // Prefer hardware compositing for smooth 60fps pitch ribbons
        webView.setLayerType(WebView.LAYER_TYPE_HARDWARE, null)
    }

    fun preferredRefreshRateHz(context: Context): Float {
        return try {
            val wm = context.getSystemService(Context.WINDOW_SERVICE) as? WindowManager
            @Suppress("DEPRECATION")
            wm?.defaultDisplay?.refreshRate ?: 60f
        } catch (_: Exception) { 60f }
    }
}
