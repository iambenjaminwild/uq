package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArrayList

data class DiscoveredHost(
    val name: String,
    val url: String,
    val version: String = "",
)

data class PairingTarget(
    val serverUrl: String,
    val roomCode: String = "",
)

/** TV-only LAN discovery (NsdManager for `_uq._tcp.`) and QR pairing parser. */
object TvDiscovery {
    const val SERVICE_TYPE = "_uq._tcp."
    private const val PREF_HOSTS = "known_hosts_v1"

    /** Parse `uq://pair?host=http://192.168.1.20:8484&code=ABCD` or a stage URL. */
    fun parsePairingUri(raw: String?): PairingTarget? {
        if (raw.isNullOrBlank()) return null
        val uri = try { Uri.parse(raw.trim()) } catch (_: Exception) { return null }
        if (uri.scheme == "uq" && uri.host == "pair") {
            val host = uri.getQueryParameter("host")?.trim()?.trimEnd('/') ?: return null
            if (!host.startsWith("http://") && !host.startsWith("https://")) return null
            val code = uri.getQueryParameter("code")?.trim()?.uppercase().orEmpty()
            return PairingTarget(host, code)
        }
        if ((uri.scheme == "http" || uri.scheme == "https") && !uri.host.isNullOrBlank()) {
            val base = "${uri.scheme}://${uri.authority}"
            val code = uri.getQueryParameter("code")?.trim()?.uppercase().orEmpty()
            return PairingTarget(base, code)
        }
        return null
    }

    fun extractPairingFromIntent(intent: Intent?): PairingTarget? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        return parsePairingUri(intent.dataString)
    }

    fun rememberHost(context: Context, url: String) {
        val prefs = context.getSharedPreferences("uq", Context.MODE_PRIVATE)
        val existing = prefs.getString(PREF_HOSTS, "").orEmpty()
            .split("\n").map { it.trim() }.filter { it.isNotEmpty() && it != url }
        val next = (listOf(url) + existing).take(6)
        prefs.edit().putString(PREF_HOSTS, next.joinToString("\n")).apply()
    }

    fun getRememberedHosts(context: Context): List<String> {
        val prefs = context.getSharedPreferences("uq", Context.MODE_PRIVATE)
        return prefs.getString(PREF_HOSTS, "").orEmpty()
            .split("\n").map { it.trim() }.filter { it.isNotEmpty() }
    }

    /** Discover `_uq._tcp.` servers on the LAN via NsdManager for up to `timeoutMs`. */
    fun discoverMdns(
        context: Context,
        timeoutMs: Long = 3500L,
        onDone: (List<DiscoveredHost>) -> Unit,
    ) {
        val main = Handler(Looper.getMainLooper())
        val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (nsd == null) {
            main.post { onDone(emptyList()) }
            return
        }
        val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = try {
            wifi?.createMulticastLock("uq-tv-nsd")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Exception) { null }

        val found = CopyOnWriteArrayList<DiscoveredHost>()
        val seenUrls = mutableSetOf<String>()
        var finished = false
        var listener: NsdManager.DiscoveryListener? = null

        fun finish() {
            if (finished) return
            finished = true
            try { listener?.let { nsd.stopServiceDiscovery(it) } } catch (_: Exception) {}
            try { if (lock?.isHeld == true) lock.release() } catch (_: Exception) {}
            main.post { onDone(found.toList()) }
        }

        listener = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = finish()
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                try {
                    @Suppress("DEPRECATION")
                    nsd.resolveService(serviceInfo, object : NsdManager.ResolveListener {
                        override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {}
                        override fun onServiceResolved(info: NsdServiceInfo) {
                            @Suppress("DEPRECATION")
                            val ip = info.host?.hostAddress ?: return
                            val port = info.port
                            if (port <= 0) return
                            val url = "http://$ip:$port"
                            val attrs = info.attributes
                            val label = attrs["name"]?.toString(Charsets.UTF_8) ?: info.serviceName
                            val ver = attrs["ver"]?.toString(Charsets.UTF_8).orEmpty()
                            synchronized(seenUrls) {
                                if (seenUrls.add(url)) {
                                    found.add(DiscoveredHost(name = label, url = url, version = ver))
                                }
                            }
                        }
                    })
                } catch (_: Exception) {}
            }
        }

        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
            main.postDelayed({ finish() }, timeoutMs)
        } catch (_: Exception) {
            finish()
        }
    }
}
