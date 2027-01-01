package uk.co.benjaminwild.ultraqueue

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Thin WebView shell around an UltraQueue server on the LAN or Tailscale.
 *
 * - Keeps the screen awake (FLAG_KEEP_SCREEN_ON) so UQ / UQ Stage never dims during play.
 * - Grants WebView mic + camera access for UQ Stage phone-as-mic and avatar photos.
 * - Exposes window.UQAndroid so Settings can update the server URL anytime.
 *
 * Plain http:// LAN servers aren't a "secure context" in WebView — that kills
 * getUserMedia (no mic) and service workers (no offline cache). So http://
 * servers are browsed through a virtual https://uqapp.local origin: page GETs
 * are proxied to the real server, while a bootstrap script redirects
 * fetch/XHR/sendBeacon/socket.io (which need request bodies or ws://) at the
 * real origin directly — allowed via MIXED_CONTENT_ALWAYS_ALLOW + the
 * server's permissive CORS. https:// servers (e.g. Tailscale) load directly.
 */
class MainActivity : Activity() {

    private var webView: WebView? = null
    private var pendingMediaRequest: PermissionRequest? = null
    private var updateReceiver: BroadcastReceiver? = null
    private var apkDownloadId = -1L
    private var lastBackPressMs = 0L
    private var setupCanCancel = false

    /** Real server base, e.g. "http://192.168.1.20:8484" — proxy target when in proxy mode. */
    @Volatile private var realBase = ""
    /** True while pages are served from the virtual https://uqapp.local origin. */
    @Volatile private var proxyMode = false

    private val prefs get() = getSharedPreferences("uq", MODE_PRIVATE)
    private var serverUrl: String?
        get() = prefs.getString("server_url", null)
        set(v) { prefs.edit().putString("server_url", v).apply() }

    companion object {
        private const val REQ_MEDIA = 4101
        private const val PROXY_HOST = "uqapp.local"
        private const val PROXY_ORIGIN = "https://uqapp.local"
        private const val UQ_PORT = 8484
        private const val REPO = "iambenjaminwild/uq"
        private const val APK_ASSET = BuildConfig.APK_ASSET

        /** JS bootstrap injected into proxied HTML — redirects stateful calls
         *  (fetch/XHR/sendBeacon/socket.io) at the real server origin so
         *  request bodies and ws:// work. __UQ_ORIGIN__ is replaced per server. */
        private const val BOOT_JS = """
(function(){
var O="__UQ_ORIGIN__";
try{
var _f=window.fetch;
if(_f){window.fetch=function(u,o){try{var x=new URL(u,location.href);if(x.origin===location.origin){u=O+x.pathname+x.search;}}catch(e){}
return _f.call(this,u,o);};}
var XO=window.XMLHttpRequest.prototype.open;
window.XMLHttpRequest.prototype.open=function(m,u){try{var x=new URL(u,location.href);if(x.origin===location.origin){u=O+x.pathname+x.search;}}catch(e){}
var a=[m,u];for(var i=2;i<arguments.length;i++){a.push(arguments[i]);}
return XO.apply(this,a);};
if(navigator.sendBeacon){var _sb=navigator.sendBeacon.bind(navigator);
navigator.sendBeacon=function(u,d){try{var x=new URL(u,location.href);if(x.origin===location.origin){u=O+x.pathname+x.search;}}catch(e){}
return _sb(u,d);};}
var _io;
Object.defineProperty(window,"io",{configurable:true,
get:function(){return _io;},
set:function(v){_io=function(u,o){if(u===undefined||u===null||u===''||u==='/'){u=O+'/';}
else{try{var x=new URL(u,location.href);if(x.origin===location.origin){u=O+x.pathname+x.search;}}catch(e){}}
return v.call(this,u,o);};}});
}catch(e){}
})();
"""
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Prevent screen sleep/dim while UltraQueue or UQ Stage is open
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val paired = TvFlavorHooks.handlePairingIntent(this, intent)
        if (paired != null) {
            serverUrl = paired.substringBefore("/#")
            showWeb(paired)
            return
        }
        val url = serverUrl
        if (url.isNullOrBlank()) showSetup(canCancel = false) else showWeb(url)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        val paired = TvFlavorHooks.handlePairingIntent(this, intent)
        if (paired != null) {
            serverUrl = paired.substringBefore("/#")
            showWeb(paired)
        }
    }

    /** Normalise whatever the user typed into an absolute http(s) base URL. */
    private fun normUrl(raw: String): String? {
        var url = raw.trim().trimEnd('/')
        if (url.isEmpty()) return null
        if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://$url"
        return url
    }

    // ---------- first-launch / server setup UI ----------

    /** Server address setup screen — UQ wordmark, manual entry, Wi-Fi scan. */
    private fun showSetup(canCancel: Boolean = false, errorNote: String? = null) {
        proxyMode = false
        setupCanCancel = canCancel
        webView?.destroy()
        webView = null
        val d = resources.displayMetrics.density
        val pad = (28 * d).toInt()
        val tv = isTvDevice()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#0e0b14"))
        }
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                if (tv) (520 * d).toInt() else ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        root.addView(layout)

        fun focusRingBg(fillColor: Int, strokeColor: Int, focusedFill: Int = fillColor): StateListDrawable {
            val normal = GradientDrawable().apply {
                setColor(fillColor)
                cornerRadius = 12 * d
                setStroke((1 * d).toInt(), strokeColor)
            }
            val focused = GradientDrawable().apply {
                setColor(focusedFill)
                cornerRadius = 12 * d
                setStroke((3 * d).toInt(), Color.parseColor("#f472b6"))
            }
            return StateListDrawable().apply {
                addState(intArrayOf(android.R.attr.state_focused), focused)
                addState(intArrayOf(android.R.attr.state_pressed), focused)
                addState(intArrayOf(), normal)
            }
        }

        // UQ wordmark — gradient text matching the landing page brand
        val mark = TextView(this).apply {
            textSize = 64f
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            val s = SpannableString("UQ")
            s.setSpan(ForegroundColorSpan(Color.parseColor("#ed29b5")), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            s.setSpan(ForegroundColorSpan(Color.parseColor("#8f1ff0")), 1, 2, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            text = s
            post {
                paint.shader = LinearGradient(
                    0f, 0f, width.toFloat(), 0f,
                    Color.parseColor("#ed29b5"), Color.parseColor("#7100e8"),
                    Shader.TileMode.CLAMP,
                )
            }
        }
        val caption = TextView(this).apply {
            text = if (tv) "U Q   S T A G E   ·   T V" else "U L T R A Q U E U E"
            textSize = 13f
            setTextColor(Color.parseColor("#a99ecb"))
            gravity = Gravity.CENTER
            setPadding(0, (2 * d).toInt(), 0, (22 * d).toInt())
        }

        val hint = TextView(this).apply {
            text = errorNote ?: if (tv) {
                "Find your UltraQueue server on Wi-Fi or enter its address with the remote"
            } else {
                "Enter your UltraQueue server address"
            }
            textSize = 14f
            setTextColor(Color.parseColor(if (errorNote != null) "#ff8fa3" else "#a99ecb"))
            gravity = Gravity.CENTER
            setPadding(0, (8 * d).toInt(), 0, (16 * d).toInt())
        }

        val input = EditText(this).apply {
            setHint(R.string.server_hint)
            setText(serverUrl ?: "")
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setTextColor(Color.parseColor("#f2edfa"))
            setHintTextColor(Color.parseColor("#7b7198"))
            background = focusRingBg(Color.parseColor("#1a1526"), Color.parseColor("#352c4a"))
            setPadding((16 * d).toInt(), (14 * d).toInt(), (16 * d).toInt(), (14 * d).toInt())
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = (12 * d).toInt() }
        }

        val go = Button(this).apply {
            text = if (tv) "Launch UQ Stage" else "Connect"
            background = focusRingBg(Color.parseColor("#c7226b"), Color.TRANSPARENT, Color.parseColor("#db2777"))
            setTextColor(Color.WHITE)
            isAllCaps = false
            isFocusable = true
            textSize = 16f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (48 * d).toInt(),
            )
        }
        val scan = Button(this).apply {
            text = "Find my server on Wi-Fi"
            background = focusRingBg(Color.TRANSPARENT, Color.parseColor("#4a3d68"), Color.parseColor("#241b35"))
            setTextColor(Color.parseColor("#c9bce8"))
            isAllCaps = false
            isFocusable = true
            textSize = 15f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (48 * d).toInt(),
            ).apply { topMargin = (10 * d).toInt() }
        }

        val connect = {
            normUrl(input.text.toString())?.let {
                serverUrl = it
                TvFlavorHooks.rememberServer(this, it)
                showWeb(it)
            }
        }
        go.setOnClickListener { connect() }
        input.setOnEditorActionListener { _, _, _ -> connect(); true }

        val hostList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = (10 * d).toInt() }
        }

        fun renderHosts(urls: List<String>) {
            hostList.removeAllViews()
            if (urls.size <= 1) return
            for (u in urls) {
                val btn = Button(this).apply {
                    text = u
                    background = focusRingBg(Color.parseColor("#1a1526"), Color.parseColor("#4a3d68"), Color.parseColor("#241b35"))
                    setTextColor(Color.parseColor("#e5ddf8"))
                    isAllCaps = false
                    isFocusable = true
                    textSize = 14f
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        (44 * d).toInt(),
                    ).apply { topMargin = (6 * d).toInt() }
                    setOnClickListener {
                        input.setText(u)
                        serverUrl = u
                        TvFlavorHooks.rememberServer(this@MainActivity, u)
                        showWeb(u)
                    }
                }
                hostList.addView(btn)
            }
        }

        var scanning = false
        scan.setOnClickListener {
            if (scanning) return@setOnClickListener
            scanning = true
            scan.isEnabled = false
            scan.text = "Scanning Wi-Fi…"
            TvFlavorHooks.discoverHosts(this) { mdnsUrls ->
                if (mdnsUrls.isNotEmpty()) {
                    scanning = false
                    scan.isEnabled = true
                    scan.text = "Find my server on Wi-Fi"
                    renderHosts(mdnsUrls)
                    if (mdnsUrls.size == 1) {
                        val found = mdnsUrls.first()
                        input.setText(found)
                        serverUrl = found
                        TvFlavorHooks.rememberServer(this, found)
                        showWeb(found)
                    } else {
                        hint.text = "Select your UltraQueue server below:"
                        hint.setTextColor(Color.parseColor("#a99ecb"))
                    }
                    return@discoverHosts
                }
                scanForServer { found ->
                    scanning = false
                    scan.isEnabled = true
                    scan.text = "Find my server on Wi-Fi"
                    if (found != null) {
                        input.setText(found)
                        serverUrl = found
                        TvFlavorHooks.rememberServer(this, found)
                        showWeb(found)
                    } else {
                        hint.text = "No UltraQueue server found on this Wi-Fi — check it's running and enter its address above"
                        hint.setTextColor(Color.parseColor("#ff8fa3"))
                    }
                }
            }
        }

        val foot = TextView(this).apply {
            text = if (tv) {
                "Tip: Press Menu on the remote anytime to switch servers · Double-press Back to exit"
            } else {
                "LAN: http://192.168.x.x:8484 · Tailscale: https://host.tailnet.ts.net:8443"
            }
            textSize = 12f
            setTextColor(Color.parseColor("#6a5f8a"))
            gravity = Gravity.CENTER
            setPadding(0, (22 * d).toInt(), 0, 0)
        }

        layout.addView(mark)
        layout.addView(caption)
        layout.addView(hint)
        if (errorNote != null && !serverUrl.isNullOrBlank()) {
            val retry = Button(this).apply {
                text = "Retry last server"
                background = focusRingBg(Color.parseColor("#7c3aed"), Color.TRANSPARENT, Color.parseColor("#8b5cf6"))
                setTextColor(Color.WHITE)
                isAllCaps = false
                isFocusable = true
                textSize = 15f
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    (46 * d).toInt(),
                ).apply { bottomMargin = (10 * d).toInt() }
                setOnClickListener { serverUrl?.let { showWeb(it) } }
            }
            layout.addView(retry)
        }
        layout.addView(input)
        layout.addView(go)
        layout.addView(scan)
        layout.addView(hostList)
        layout.addView(foot)

        if (canCancel && !serverUrl.isNullOrBlank()) {
            val cancel = Button(this).apply {
                text = "Cancel"
                background = focusRingBg(Color.TRANSPARENT, Color.TRANSPARENT, Color.parseColor("#241b35"))
                setTextColor(Color.parseColor("#a99ecb"))
                isAllCaps = false
                isFocusable = true
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ).apply { topMargin = (10 * d).toInt() }
                setOnClickListener { serverUrl?.let { showWeb(it) } }
            }
            layout.addView(cancel)
        }

        setContentView(root)
        if (tv) {
            if (serverUrl.isNullOrBlank()) scan.requestFocus() else go.requestFocus()
        }
    }

    /** Scan the local /24 subnet for a UQ server on port 8484 (~300ms per host, parallel). */
    private fun scanForServer(onDone: (String?) -> Unit) {
        Thread {
            var prefix: String? = null
            try {
                @Suppress("DEPRECATION")
                val ip = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
                    .connectionInfo.ipAddress
                if (ip != 0) {
                    prefix = "${ip and 0xff}.${ip shr 8 and 0xff}.${ip shr 16 and 0xff}."
                }
            } catch (_: Exception) { /* no wifi info */ }
            if (prefix == null) { runOnUiThread { onDone(null) }; return@Thread }
            val pre = prefix
            val found = AtomicReference<String>()
            val pool = Executors.newFixedThreadPool(48)
            for (i in 1..254) {
                pool.execute {
                    if (found.get() != null) return@execute
                    try {
                        val c = URL("http://$pre$i:$UQ_PORT/api/health")
                            .openConnection() as HttpURLConnection
                        c.connectTimeout = 400
                        c.readTimeout = 400
                        if (c.responseCode == 200) {
                            found.compareAndSet(null, "http://$pre$i:$UQ_PORT")
                        }
                        c.disconnect()
                    } catch (_: Exception) { /* host silent */ }
                }
            }
            pool.shutdown()
            pool.awaitTermination(20, TimeUnit.SECONDS)
            runOnUiThread { onDone(found.get()) }
        }.start()
    }

    inner class UqAndroidBridge {
        @JavascriptInterface
        fun openServerSettings() {
            runOnUiThread { showSetup(canCancel = true) }
        }

        @JavascriptInterface
        fun getServerUrl(): String = serverUrl ?: ""

        @JavascriptInterface
        fun getAppVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun getReleaseTag(): String = BuildConfig.UQ_TAG

        @JavascriptInterface
        fun checkForUpdate() {
            runOnUiThread { checkAppUpdate() }
        }

        @JavascriptInterface
        fun isTv(): Boolean = isTvDevice()

        @JavascriptInterface
        fun getApkAsset(): String = APK_ASSET

        @JavascriptInterface
        fun getInputMics(): String = TvInputBridge.listInputMicsJson(this@MainActivity)

        @JavascriptInterface
        fun getAudioLatencyMs(): Int = TvAudioLatency.getOutputLatencyMs(this@MainActivity)

        @JavascriptInterface
        fun isLowRam(): Boolean = TvPerformance.isLowRamDevice(this@MainActivity)

        @JavascriptInterface
        fun openDiagnostics() {
            runOnUiThread { TvResilience.collectAndShowDiagnostics(this@MainActivity, realBase) }
        }

        @JavascriptInterface
        fun reportFps(fps: Int) {
            TvResilience.lastFps = fps.coerceIn(0, 240)
        }

        @JavascriptInterface
        fun setKeepScreenOn(on: Boolean) {
            runOnUiThread {
                if (on) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    webView?.keepScreenOn = true
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    webView?.keepScreenOn = false
                }
            }
        }
    }

    /** Hide system bars on Android TV / Google TV for a true edge-to-edge living-room canvas. */
    @Suppress("DEPRECATION")
    private fun applyTvFullscreen() {
        if (!isTvDevice()) return
        window.decorView.systemUiVisibility = (
            android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                or android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                or android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            )
    }

    override fun onResume() {
        super.onResume()
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        webView?.keepScreenOn = true
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) applyTvFullscreen()
    }

    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent?): Boolean {
        if (isTvDevice()) {
            when (keyCode) {
                android.view.KeyEvent.KEYCODE_MENU,
                android.view.KeyEvent.KEYCODE_SETTINGS -> {
                    AlertDialog.Builder(this)
                        .setTitle("UQ Stage TV")
                        .setItems(arrayOf("Server setup", "Diagnostics")) { _, which ->
                            if (which == 0) showSetup(canCancel = true)
                            else TvResilience.collectAndShowDiagnostics(this, realBase)
                        }
                        .show()
                    return true
                }
                android.view.KeyEvent.KEYCODE_INFO,
                android.view.KeyEvent.KEYCODE_GUIDE,
                android.view.KeyEvent.KEYCODE_HELP -> {
                    webView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('uq-tv-help'))",
                        null,
                    )
                    return true
                }
                android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                    webView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('uq-tv-media',{detail:'toggle'}))",
                        null,
                    )
                    return true
                }
                android.view.KeyEvent.KEYCODE_MEDIA_NEXT -> {
                    webView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('uq-tv-media',{detail:'next'}))",
                        null,
                    )
                    return true
                }
                android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS -> {
                    webView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('uq-tv-media',{detail:'prev'}))",
                        null,
                    )
                    return true
                }
            }
            if (TvInputBridge.dispatchBuzzerIfMatched(webView, keyCode, event)) {
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    // ---------- WebView + virtual-origin proxy ----------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(url: String) {
        webView?.destroy()
        proxyMode = url.startsWith("http://")
        realBase = url.trimEnd('/')
        val wv = WebView(this).apply {
            keepScreenOn = true
            isFocusable = true
            isFocusableInTouchMode = true
            setBackgroundColor(Color.parseColor("#0e0b14"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = true
            settings.allowFileAccess = false
            // proxied page (https://uqapp.local) talks to the http:// server —
            // mixed content must be allowed for fetch/XHR/ws to reach it
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            addJavascriptInterface(UqAndroidBridge(), "UQAndroid")

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val wants = request.resources
                    val needsAudio = wants.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    val needsVideo = wants.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                    if (!needsAudio && !needsVideo) { request.deny(); return }
                    val missing = mutableListOf<String>()
                    if (needsAudio && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        missing += Manifest.permission.RECORD_AUDIO
                    }
                    if (needsVideo && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        missing += Manifest.permission.CAMERA
                    }
                    if (missing.isEmpty()) {
                        runOnUiThread { request.grant(wants) }
                    } else {
                        pendingMediaRequest = request
                        requestPermissions(missing.toTypedArray(), REQ_MEDIA)
                    }
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val allowed = Uri.parse(realBase).host
                    val h = request.url.host
                    return if (h == allowed || (proxyMode && h == PROXY_HOST)) false else {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                        true
                    }
                }

                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    if (!proxyMode || request.url.host != PROXY_HOST) return null
                    if (request.method != "GET" && request.method != "HEAD") {
                        // POST/PUT bodies can't be read here — the injected bootstrap
                        // sends them to the real origin instead; a straggler = a bug
                        return WebResourceResponse(
                            "text/plain", "utf-8", 405, "Method Not Allowed",
                            emptyMap(), "non-GET via proxy".byteInputStream(),
                        )
                    }
                    val uri = request.url
                    val target = realBase + (uri.encodedPath ?: "/") +
                        (uri.encodedQuery?.let { "?$it" } ?: "")
                    return try {
                        proxyGet(target, request.requestHeaders ?: emptyMap())
                    } catch (e: Exception) {
                        if (request.isForMainFrame) {
                            // let the load fail naturally → onReceivedError → setup screen
                            return null
                        }
                        WebResourceResponse(
                            "text/plain", "utf-8", 502, "Bad Gateway",
                            emptyMap(), ("UQ proxy: ${e.message}").byteInputStream(),
                        )
                    }
                }

                override fun onPageFinished(view: WebView, url: String) {
                    super.onPageFinished(view, url)
                    TvResilience.resetCrashCounter()
                }

                override fun onRenderProcessGone(
                    view: WebView,
                    detail: android.webkit.RenderProcessGoneDetail,
                ): Boolean {
                    val handled = TvResilience.handleRenderProcessGone(this@MainActivity, detail) {
                        val target = serverUrl ?: realBase
                        if (target.isNotBlank()) showWeb(target)
                    }
                    return if (handled) true else super.onRenderProcessGone(view, detail)
                }

                override fun onReceivedError(
                    view: WebView,
                    request: WebResourceRequest,
                    error: WebResourceError,
                ) {
                    if (request.isForMainFrame) {
                        runOnUiThread {
                            showSetup(
                                canCancel = false,
                                errorNote = "Couldn't reach $realBase (${error.description}). Check or update your server address.",
                            )
                        }
                    }
                }
            }
        }
        webView = wv
        TvPerformance.applyWebViewTuning(this, wv)
        setContentView(wv)
        val startUrl = if (proxyMode) "$PROXY_ORIGIN/" else url
        val baseTarget = if (isTvDevice() && !startUrl.contains("#")) {
            startUrl.trimEnd('/') + "/#stage"
        } else startUrl
        val targetUrl = TvPerformance.decorateStageUrl(this, baseTarget)
        wv.loadUrl(targetUrl)
    }

    /** True only on the dedicated UQ Stage Android TV build (uqstage-tv.apk). */
    private fun isTvDevice(): Boolean = BuildConfig.UQ_STAGE_ONLY

    /** Forward a GET/HEAD from the virtual origin to the real server. */
    private fun proxyGet(target: String, reqHeaders: Map<String, String>): WebResourceResponse {
        val conn = URL(target).openConnection() as HttpURLConnection
        conn.connectTimeout = 6000
        conn.readTimeout = 60000
        conn.instanceFollowRedirects = true
        conn.setRequestProperty("Accept-Encoding", "identity")
        for ((k, v) in reqHeaders) {
            val key = k.lowercase()
            if (key == "range" || key == "if-none-match" || key == "if-modified-since") {
                conn.setRequestProperty(k, v)
            }
        }
        val code = conn.responseCode
        val contentType = conn.contentType ?: "application/octet-stream"
        val mime = contentType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
        val enc = Regex("charset=([^;\\s]+)", RegexOption.IGNORE_CASE)
            .find(contentType)?.groupValues?.get(1) ?: "utf-8"
        val headers = mutableMapOf<String, String>()
        for ((k, vs) in conn.headerFields) {
            if (k == null || vs.isEmpty()) continue
            val key = k.lowercase()
            if (key == "content-encoding" || key == "transfer-encoding" ||
                key == "content-length" || key == "connection"
            ) continue
            headers[k] = vs.joinToString(",")
        }
        headers["Access-Control-Allow-Origin"] = "*"
        val stream = if (code in 200..399) conn.inputStream
            else conn.errorStream ?: "".byteInputStream()

        // The document gets the bootstrap script injected so fetch/XHR/ws
        // redirect to the real origin
        if (mime == "text/html") {
            val html = String(stream.readBytes(), charset(enc))
            val tag = "<script>" + BOOT_JS.replace("__UQ_ORIGIN__", realBase) + "</script>"
            val headMatch = Regex("<head[^>]*>", RegexOption.IGNORE_CASE).find(html)
            val patched = if (headMatch != null) {
                html.substring(0, headMatch.range.last + 1) + tag + html.substring(headMatch.range.last + 1)
            } else tag + html
            headers.remove("content-length")
            return WebResourceResponse(
                "text/html", "utf-8", code, conn.responseMessage ?: "OK",
                headers, patched.byteInputStream(Charsets.UTF_8),
            )
        }
        return WebResourceResponse(
            mime, "utf-8", code, conn.responseMessage ?: "OK", headers, stream,
        )
    }

    // ---------- in-app updates: latest GitHub release APK → system installer ----------

    /** "v0.4.19" → [0,4,19]; unparseable → null. */
    private fun tagParts(tag: String): List<Int>? {
        val m = Regex("""^v?(\d+)\.(\d+)\.(\d+)""").find(tag.trim())
        return m?.let { listOf(it.groupValues[1], it.groupValues[2], it.groupValues[3]).map(String::toInt) }
    }

    private fun tagNewer(latest: String, current: String): Boolean {
        val l = tagParts(latest) ?: return false
        val c = tagParts(current) ?: return true
        for (i in 0..2) {
            if (l[i] != c[i]) return l[i] > c[i]
        }
        return false
    }

    /** Human-readable name for this build flavour ("UQ Stage" on TV, "UltraQueue" on phone). */
    private val appLabel: String get() = if (isTvDevice()) "UQ Stage" else "UltraQueue"

    /** Fetch the latest GitHub release; if it carries a newer matching APK asset, offer install. */
    private fun checkAppUpdate() {
        Toast.makeText(this, "Checking for $appLabel updates…", Toast.LENGTH_SHORT).show()
        Thread {
            var latestTag = ""
            var apkUrl: String? = null
            try {
                val conn = URL("https://api.github.com/repos/$REPO/releases/latest")
                    .openConnection() as HttpURLConnection
                conn.connectTimeout = 8000
                conn.readTimeout = 8000
                conn.setRequestProperty("Accept", "application/vnd.github+json")
                if (conn.responseCode == 200) {
                    val rel = JSONObject(conn.inputStream.bufferedReader().readText())
                    latestTag = rel.optString("tag_name", "")
                    val assets = rel.optJSONArray("assets")
                    if (assets != null) {
                        for (i in 0 until assets.length()) {
                            val a = assets.getJSONObject(i)
                            if (a.optString("name") == APK_ASSET) {
                                apkUrl = a.optString("browser_download_url")
                            }
                        }
                    }
                }
                conn.disconnect()
            } catch (_: Exception) { /* offline / rate-limited */ }
            val tag = latestTag
            val url = apkUrl
            runOnUiThread {
                when {
                    tag.isEmpty() -> toast("Couldn't check for updates — try again later")
                    !tagNewer(tag, BuildConfig.UQ_TAG) -> toast("$appLabel is up to date ($tag)")
                    url == null -> toast("Release $tag has no $APK_ASSET download yet — try again soon")
                    else -> promptInstall(tag, url)
                }
            }
        }.start()
    }

    private fun promptInstall(tag: String, url: String) {
        AlertDialog.Builder(this)
            .setTitle("Update available: $tag")
            .setMessage("Download and install the latest $appLabel app? (This build: ${BuildConfig.UQ_TAG})")
            .setPositiveButton("Update") { _, _ -> downloadApk(tag, url) }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun downloadApk(tag: String, url: String) {
        try {
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val localName = APK_ASSET.removeSuffix(".apk") + "-$tag.apk"
            val req = DownloadManager.Request(Uri.parse(url))
                .setTitle("$appLabel $tag")
                .setDescription("Downloading app update…")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(this, null, localName)
            apkDownloadId = dm.enqueue(req)
            val rec = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context, intent: Intent) {
                    val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1)
                    if (id != apkDownloadId) return
                    try { unregisterReceiver(this) } catch (_: Exception) {}
                    updateReceiver = null
                    installApk(dm, id)
                }
            }
            updateReceiver = rec
            val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(rec, filter, Context.RECEIVER_EXPORTED)
            } else {
                registerReceiver(rec, filter)
            }
        } catch (e: Exception) {
            toast("Download couldn't start: ${e.message}")
        }
    }

    /** Hand the downloaded APK to the system package installer. */
    private fun installApk(dm: DownloadManager, id: Long) {
        val uri = dm.getUriForDownloadedFile(id)
        if (uri == null) { toast("Download failed — try again"); return }
        if (!packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(this)
                .setTitle("Allow app installs")
                .setMessage("Android needs permission to install the update. Enable it, then tap Check for updates again.")
                .setPositiveButton("Open settings") { _, _ ->
                    startActivity(Intent(
                        android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName"),
                    ))
                }
                .setNegativeButton("Cancel", null)
                .show()
            return
        }
        startActivity(Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
        })
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_MEDIA) {
            val req = pendingMediaRequest
            pendingMediaRequest = null
            if (req != null) {
                // grant whatever the OS actually allowed (audio-only is still useful)
                val granted = req.resources.filter { r ->
                    (r == PermissionRequest.RESOURCE_AUDIO_CAPTURE &&
                        checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) ||
                    (r == PermissionRequest.RESOURCE_VIDEO_CAPTURE &&
                        checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
                }
                if (granted.isNotEmpty()) req.grant(granted.toTypedArray()) else req.deny()
            }
        }
    }

    override fun onBackPressed() {
        val wv = webView
        if (wv == null && setupCanCancel && !serverUrl.isNullOrBlank()) {
            serverUrl?.let { showWeb(it) }
            return
        }
        if (wv != null && wv.canGoBack()) {
            wv.goBack()
            return
        }
        if (isTvDevice() && wv != null) {
            val now = System.currentTimeMillis()
            if (now - lastBackPressMs > 2_500L) {
                lastBackPressMs = now
                toast("Press Back again to exit UQ Stage · Menu button changes server")
                return
            }
        }
        super.onBackPressed()
    }

    override fun onDestroy() {
        updateReceiver?.let { try { unregisterReceiver(it) } catch (_: Exception) {} }
        updateReceiver = null
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
