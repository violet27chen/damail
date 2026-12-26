package com.damail.client

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.net.http.SslError
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.Toast

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private val prefs by lazy { getSharedPreferences("damail", Context.MODE_PRIVATE) }

    private val setupUrl = "file:///android_asset/index.html"
    private val offlineUrl = "file:///android_asset/offline.html"

    private inner class Bridge {
        @JavascriptInterface
        fun getServerUrl(): String = prefs.getString("server_url", "") ?: ""

        @JavascriptInterface
        fun saveServerUrl(url: String) {
            prefs.edit().putString("server_url", url.trim()).apply()
        }

        @JavascriptInterface
        fun clearServerUrl() {
            prefs.edit().remove("server_url").apply()
        }

        @JavascriptInterface
        fun retry() {
            runOnUiThread { openOrRetry() }
        }

        @JavascriptInterface
        fun changeServer() {
            runOnUiThread { webView.loadUrl("$setupUrl?change=1") }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            visibility = View.GONE
        }
        setContentView(FrameLayout(this).apply {
            addView(
                webView,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT,
                ),
            )
            addView(
                progressBar,
                FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                ),
            )
        })

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString DamailClient/1.0"
        }
        webView.addJavascriptInterface(Bridge(), "damailNative")

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar.visibility = if (newProgress < 100) View.VISIBLE else View.GONE
                progressBar.progress = newProgress
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return false
                return when {
                    url.startsWith("http://") || url.startsWith("https://") -> false
                    url.startsWith("mailto:") || url.startsWith("tel:") -> {
                        Toast.makeText(this@MainActivity, "请在浏览器中打开此链接", Toast.LENGTH_SHORT).show()
                        true
                    }
                    else -> true
                }
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame == true && view?.url?.startsWith("file://") == false) {
                    view.loadUrl(offlineUrl)
                }
            }

            override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler?, error: SslError?) {
                handler?.cancel()
                if (view?.url?.startsWith("file://") == false) {
                    view.loadUrl(offlineUrl)
                }
            }
        }

        openOrRetry()
    }

    private fun openOrRetry() {
        val saved = prefs.getString("server_url", "").orEmpty()
        if (saved.isNotBlank()) {
            webView.loadUrl(saved)
        } else {
            webView.loadUrl(setupUrl)
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        // 从后台切回（例如刚连上 Wi-Fi）时，若停在离线提示页则自动重连
        if (webView.url == offlineUrl) {
            openOrRetry()
        }
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
