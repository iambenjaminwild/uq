package uk.co.benjaminwild.ultraqueue

import android.app.Activity
import android.content.Intent

/** TV flavor hooks wiring NsdManager discovery, remembered hosts, and QR pairing. */
object TvFlavorHooks {
    fun handlePairingIntent(activity: Activity, intent: Intent?): String? {
        val target = TvDiscovery.extractPairingFromIntent(intent) ?: return null
        TvDiscovery.rememberHost(activity, target.serverUrl)
        return if (target.roomCode.isNotEmpty()) {
            "${target.serverUrl}/#stage?code=${target.roomCode}"
        } else {
            target.serverUrl
        }
    }

    fun rememberServer(activity: Activity, url: String) {
        TvDiscovery.rememberHost(activity, url)
    }

    fun discoverHosts(activity: Activity, onDone: (List<String>) -> Unit) {
        TvDiscovery.discoverMdns(activity) { hosts ->
            val merged = (hosts.map { it.url } + TvDiscovery.getRememberedHosts(activity)).distinct()
            onDone(merged)
        }
    }
}
