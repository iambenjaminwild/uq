package uk.co.benjaminwild.ultraqueue

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Thin WebView shell around an UltraQueue server on the LAN or Tailscale.
 * - Keeps the screen awake (FLAG_KEEP_SCREEN_ON) so UQ / UQ Stage never dims during play.
 * - Grants WebView microphone access (RECORD_AUDIO) for UQ Stage phone-as-mic.
 * - Exposes window.UQAndroid so Settings can update the server URL anytime.
 */
class MainActivity : Activity() {

    private var webView: WebView? = null
    private var pendingMicRequest: PermissionRequest? = null

    private val prefs get() = getSharedPreferences("uq", MODE_PRIVATE)
    private var serverUrl: String?
        get() = prefs.getString("server_url", null)
        set(v) { prefs.edit().putString("server_url", v).apply() }

    companion object {
        private const val REQ_AUDIO = 4101
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Prevent screen sleep/dim while UltraQueue or UQ Stage is open
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val url = serverUrl
        if (url.isNullOrBlank()) showSetup(canCancel = false) else showWeb(url)
    }

    /** Native server address setup / update screen with un-squished UQ branding. */
    private fun showSetup(canCancel: Boolean = false, errorNote: String? = null) {
        val d = resources.displayMetrics.density
        val pad = (28 * d).toInt()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#0e0b14"))
        }

        val logo = ImageView(this).apply {
            setImageResource(R.drawable.splash_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
            layoutParams = LinearLayout.LayoutParams((124 * d).toInt(), (124 * d).toInt()).apply {
                bottomMargin = (14 * d).toInt()
            }
        }

        val title = TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 26f
            setTextColor(Color.parseColor("#f2edfa"))
            gravity = Gravity.CENTER
        }

        val hint = TextView(this).apply {
            text = errorNote ?: "Enter your UltraQueue server address (LAN or Tailscale)"
            textSize = 14f
            setTextColor(Color.parseColor(if (errorNote != null) "#ff8fa3" else "#a99ecb"))
            gravity = Gravity.CENTER
            setPadding(0, (8 * d).toInt(), 0, (20 * d).toInt())
        }

        val inputBg = GradientDrawable().apply {
            setColor(Color.parseColor("#1a1526"))
            cornerRadius = 12 * d
            setStroke((1 * d).toInt(), Color.parseColor("#352c4a"))
        }

        val input = EditText(this).apply {
            setHint(R.string.server_hint)
            setText(serverUrl ?: "")
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setTextColor(Color.parseColor("#f2edfa"))
            setHintTextColor(Color.parseColor("#7b7198"))
            background = inputBg
            setPadding((16 * d).toInt(), (14 * d).toInt(), (16 * d).toInt(), (14 * d).toInt())
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { bottomMargin = (14 * d).toInt() }
        }

        val btnBg = GradientDrawable().apply {
            setColor(Color.parseColor("#c7226b"))
            cornerRadius = 12 * d
        }
        val go = Button(this).apply {
            text = "Connect"
            background = btnBg
            setTextColor(Color.WHITE)
            isAllCaps = false
            textSize = 16f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (48 * d).toInt(),
            )
        }
        go.setOnClickListener {
            var url = input.text.toString().trim().trimEnd('/')
            if (url.isNotEmpty()) {
                if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://$url"
                serverUrl = url
                showWeb(url)
            }
        }

        layout.addView(logo)
        layout.addView(title)
        layout.addView(hint)
        layout.addView(input)
        layout.addView(go)

        if (canCancel && !serverUrl.isNullOrBlank()) {
            val cancel = Button(this).apply {
                text = "Cancel"
                setBackgroundColor(Color.TRANSPARENT)
                setTextColor(Color.parseColor("#a99ecb"))
                isAllCaps = false
                setOnClickListener { serverUrl?.let { showWeb(it) } }
            }
            layout.addView(cancel)
        }

        setContentView(layout)
    }

    /** Quick modal dialog to edit the server URL without leaving the app. */
    private fun promptChangeServer() {
        val d = resources.displayMetrics.density
        val input = EditText(this).apply {
            setHint(R.string.server_hint)
            setText(serverUrl ?: "")
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setPadding((16 * d).toInt(), (12 * d).toInt(), (16 * d).toInt(), (12 * d).toInt())
        }
        AlertDialog.Builder(this)
            .setTitle("UltraQueue Server Address")
            .setMessage("Enter your LAN IP or Tailscale URL (e.g. https://nas.tailnet.ts.net:8443)")
            .setView(input)
            .setPositiveButton("Connect") { _, _ ->
                var url = input.text.toString().trim().trimEnd('/')
                if (url.isNotEmpty()) {
                    if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://$url"
                    serverUrl = url
                    showWeb(url)
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    inner class UqAndroidBridge {
        @JavascriptInterface
        fun openServerSettings() {
            runOnUiThread { promptChangeServer() }
        }

        @JavascriptInterface
        fun getServerUrl(): String = serverUrl ?: ""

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

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(url: String) {
        webView?.destroy()
        val wv = WebView(this).apply {
            keepScreenOn = true
            setBackgroundColor(Color.parseColor("#0e0b14"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            addJavascriptInterface(UqAndroidBridge(), "UQAndroid")

            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                    if (!wantsAudio) {
                        request.deny()
                        return
                    }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        runOnUiThread { request.grant(request.resources) }
                    } else {
                        pendingMicRequest = request
                        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO)
                    }
                }
            }

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val host = Uri.parse(url).host
                    return if (request.url.host == host) false else {
                        startActivity(Intent(Intent.ACTION_VIEW, request.url))
                        true
                    }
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
                                errorNote = "Couldn't reach $url (${error.description}). Check or update your server address.",
                            )
                        }
                    }
                }
            }
        }
        webView = wv
        setContentView(wv)
        wv.loadUrl(url)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_AUDIO) {
            val req = pendingMicRequest
            pendingMicRequest = null
            if (req != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    req.grant(req.resources)
                } else {
                    req.deny()
                }
            }
        }
    }

    override fun onBackPressed() {
        val wv = webView
        if (wv != null && wv.canGoBack()) wv.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        webView?.destroy()
        webView = null
        super.onDestroy()
    }
}
