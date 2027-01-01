package uk.co.benjaminwild.ultraqueue

import android.app.Activity
import android.app.ActivityManager
import android.app.AlertDialog
import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

data class TvDiagSnapshot(
    val deviceIp: String,
    val appVersion: String,
    val releaseTag: String,
    val hostVersion: String,
    val latencyMs: Long,
    val fps: Int,
    val webViewVersion: String,
    val memoryClassMb: Int,
    val lowRam: Boolean,
) {
    fun toJson(realBase: String): JSONObject = JSONObject().apply {
        put("kind", "tv-diagnostics")
        put("source", "uqstage-tv")
        put("deviceIp", deviceIp)
        put("appVersion", appVersion)
        put("releaseTag", releaseTag)
        put("hostBase", realBase)
        put("hostVersion", hostVersion)
        put("latencyMs", latencyMs)
        put("fps", fps)
        put("webViewVersion", webViewVersion)
        put("memoryClassMb", memoryClassMb)
        put("lowRam", lowRam)
        put("androidSdk", Build.VERSION.SDK_INT)
        put("model", Build.MODEL)
    }

    fun formatSummary(): String = buildString {
        appendLine("Device IP: $deviceIp")
        appendLine("App: $appVersion ($releaseTag)")
        appendLine("Host version: ${hostVersion.ifEmpty { "unreachable" }}")
        appendLine("Ping latency: ${if (latencyMs >= 0) "${latencyMs} ms" else "—"}")
        appendLine("WebView FPS: ${if (fps > 0) "$fps fps" else "—"}")
        appendLine("WebView: $webViewVersion")
        appendLine("RAM class: ${memoryClassMb} MB${if (lowRam) " (low-RAM)" else ""}")
        append("Model: ${Build.MODEL} (SDK ${Build.VERSION.SDK_INT})")
    }
}

/** TV-only resilience (render-process crash recovery, reconnect backoff) and
 *  on-TV diagnostics dialog that POSTs snapshots to the existing `/api/diag`. */
object TvResilience {
    @Volatile var lastFps: Int = 0
    private var crashCount: Int = 0

    /** Exponential recovery delay (ms) capped at 15s for WebView renderer crashes. */
    fun recoveryDelayMs(attempt: Int): Long {
        val clamped = attempt.coerceIn(0, 5)
        return (1000L shl clamped).coerceAtMost(15_000L)
    }

    fun handleRenderProcessGone(
        activity: Activity,
        detail: RenderProcessGoneDetail?,
        reload: () -> Unit,
    ): Boolean {
        crashCount++
        val delay = recoveryDelayMs(crashCount - 1)
        val reason = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail?.didCrash() == true) {
            "crashed"
        } else {
            "was killed by Android"
        }
        Toast.makeText(activity, "UQ Stage display $reason — recovering…", Toast.LENGTH_SHORT).show()
        activity.window.decorView.postDelayed({ reload() }, delay)
        return true
    }

    fun resetCrashCounter() {
        crashCount = 0
    }

    fun localIpv4(context: Context): String {
        return try {
            @Suppress("DEPRECATION")
            val ip = (context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                .connectionInfo.ipAddress
            if (ip == 0) "unknown"
            else String.format(
                Locale.US, "%d.%d.%d.%d",
                ip and 0xff, ip shr 8 and 0xff, ip shr 16 and 0xff, ip shr 24 and 0xff,
            )
        } catch (_: Exception) { "unknown" }
    }

    fun webViewVersion(): String {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WebView.getCurrentWebViewPackage()?.versionName ?: "unknown"
            } else {
                "legacy"
            }
        } catch (_: Exception) { "unknown" }
    }

    fun collectAndShowDiagnostics(activity: Activity, realBase: String) {
        Toast.makeText(activity, "Measuring TV diagnostics…", Toast.LENGTH_SHORT).show()
        Thread {
            var hostVer = ""
            var pingMs = -1L
            if (realBase.isNotBlank()) {
                val t0 = System.currentTimeMillis()
                try {
                    val conn = URL("${realBase.trimEnd('/')}/api/health")
                        .openConnection() as HttpURLConnection
                    conn.connectTimeout = 3000
                    conn.readTimeout = 3000
                    if (conn.responseCode == 200) {
                        pingMs = System.currentTimeMillis() - t0
                        val json = JSONObject(conn.inputStream.bufferedReader().readText())
                        hostVer = json.optString("v", "")
                    }
                    conn.disconnect()
                } catch (_: Exception) { /* host unreachable */ }
            }
            val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val snap = TvDiagSnapshot(
                deviceIp = localIpv4(activity),
                appVersion = BuildConfig.VERSION_NAME,
                releaseTag = BuildConfig.UQ_TAG,
                hostVersion = hostVer,
                latencyMs = pingMs,
                fps = lastFps,
                webViewVersion = webViewVersion(),
                memoryClassMb = am?.memoryClass ?: 0,
                lowRam = am?.isLowRamDevice ?: false,
            )
            activity.runOnUiThread {
                AlertDialog.Builder(activity)
                    .setTitle("UQ Stage TV Diagnostics")
                    .setMessage(snap.formatSummary())
                    .setPositiveButton("Send to host (/api/diag)") { _, _ ->
                        postDiag(activity, realBase, snap)
                    }
                    .setNegativeButton("Close", null)
                    .show()
            }
        }.start()
    }

    private fun postDiag(activity: Activity, realBase: String, snap: TvDiagSnapshot) {
        if (realBase.isBlank()) {
            Toast.makeText(activity, "No server configured", Toast.LENGTH_SHORT).show()
            return
        }
        Thread {
            var ok = false
            try {
                val conn = URL("${realBase.trimEnd('/')}/api/diag")
                    .openConnection() as HttpURLConnection
                conn.requestMethod = "POST"
                conn.doOutput = true
                conn.connectTimeout = 4000
                conn.readTimeout = 4000
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(snap.toJson(realBase).toString().toByteArray(Charsets.UTF_8)) }
                ok = conn.responseCode in 200..299
                conn.disconnect()
            } catch (_: Exception) { ok = false }
            activity.runOnUiThread {
                Toast.makeText(
                    activity,
                    if (ok) "Diagnostics sent to host" else "Could not send diagnostics to host",
                    Toast.LENGTH_SHORT,
                ).show()
            }
        }.start()
    }
}
