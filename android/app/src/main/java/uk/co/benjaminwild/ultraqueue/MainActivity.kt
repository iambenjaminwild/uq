package uk.co.benjaminwild.ultraqueue

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Thin WebView shell around an UltraQueue server on the LAN.
 * First launch asks for the server URL (e.g. http://192.168.50.251:8484) and
 * stores it; after that the app opens straight into the PWA.
 */
class MainActivity : Activity() {

    private var webView: WebView? = null

    private val prefs get() = getSharedPreferences("uq", MODE_PRIVATE)
    private var serverUrl: String?
        get() = prefs.getString("server_url", null)
        set(v) { prefs.edit().putString("server_url", v).apply() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = serverUrl
        if (url == null) showSetup() else showWeb(url)
    }

    /** One-time setup screen: server address entry. */
    private fun showSetup() {
        val pad = (24 * resources.displayMetrics.density).toInt()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#0e0b14"))
        }
        val title = TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 28f
            setTextColor(Color.parseColor("#f2edfa"))
            gravity = Gravity.CENTER
        }
        val hint = TextView(this).apply {
            text = "Enter your UltraQueue server address"
            textSize = 15f
            setTextColor(Color.parseColor("#a99ecb"))
            gravity = Gravity.CENTER
            setPadding(0, pad / 2, 0, pad)
        }
        val input = EditText(this).apply {
            setHint(R.string.server_hint)
            inputType = android.text.InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setTextColor(Color.parseColor("#f2edfa"))
            setHintTextColor(Color.parseColor("#a99ecb"))
        }
        val go = Button(this).apply {
            text = "Connect"
            setBackgroundColor(Color.parseColor("#c7226b"))
            setTextColor(Color.WHITE)
        }
        go.setOnClickListener {
            var url = input.text.toString().trim().trimEnd('/')
            if (url.isNotEmpty()) {
                if (!url.startsWith("http")) url = "http://$url"
                serverUrl = url
                showWeb(url)
            }
        }
        layout.addView(title)
        layout.addView(hint)
        layout.addView(input)
        layout.addView(go)
        setContentView(layout)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(url: String) {
        val wv = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean {
                    // keep navigation inside the shell only when it stays on the UQ host
                    val host = android.net.Uri.parse(url).host
                    return if (request.url.host == host) false else {
                        startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, request.url))
                        true
                    }
                }
            }
        }
        webView = wv
        setContentView(wv)
        wv.loadUrl(url)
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
