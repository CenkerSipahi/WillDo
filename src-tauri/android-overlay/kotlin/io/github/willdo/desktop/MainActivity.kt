package io.github.willdo.desktop

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.util.UUID

class MainActivity : TauriActivity() {
  private var webViewRef: WeakReference<WebView>? = null
  private var pendingPayload: PendingPayload? = null

  private sealed class PendingPayload(val id: String) {
    class SharedText(id: String, val text: String) : PendingPayload(id)
    class QuickAdd(id: String) : PendingPayload(id)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    captureIntent(intent)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val webView = webViewRef?.get()
        if (webView == null) {
          moveTaskToBack(true)
          return
        }
        webView.evaluateJavascript(
          "(function(){ try { return typeof window.__willdoHandleBack__ === 'function' ? Boolean(window.__willdoHandleBack__()) : false; } catch (_) { return false; } })();"
        ) { result ->
          if (result?.trim() != "true") {
            runOnUiThread {
              if (!isFinishing && !isDestroyed) {
                moveTaskToBack(true)
              }
            }
          }
        }
      }
    })
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    captureIntent(intent)
    deliverPendingIntent(delayMs = WARM_DELIVERY_DELAY_MS)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = WeakReference(webView)
    deliverPendingIntent(delayMs = COLD_DELIVERY_DELAY_MS)
  }

  override fun onPause() {
    super.onPause()
    WillDoWidgetProvider.requestUpdate(this)
  }

  private fun captureIntent(intent: Intent?) {
    if (intent == null) return

    if (intent.getBooleanExtra(EXTRA_QUICK_ADD, false)) {
      pendingPayload = PendingPayload.QuickAdd(UUID.randomUUID().toString())
      intent.removeExtra(EXTRA_QUICK_ADD)
      return
    }

    val action = intent.action
    val type = intent.type
    if (Intent.ACTION_SEND == action && type != null && type.startsWith("text/plain")) {
      val rawText = intent.getStringExtra(Intent.EXTRA_TEXT)
        ?: intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
      val sanitized = rawText?.trim()?.take(MAX_SHARED_TEXT_CHARS).orEmpty()
      if (sanitized.isNotEmpty()) {
        pendingPayload = PendingPayload.SharedText(UUID.randomUUID().toString(), sanitized)
      }
      intent.action = Intent.ACTION_MAIN
      intent.removeExtra(Intent.EXTRA_TEXT)
    }
  }

  private fun deliverPendingIntent(delayMs: Long) {
    val webView = webViewRef?.get() ?: return
    val payload = pendingPayload ?: return

    val script = buildDeliveryScript(payload)
    webView.postDelayed({
      if (isFinishing || isDestroyed) return@postDelayed
      val currentView = webViewRef?.get() ?: return@postDelayed
      // Consume before executing so rotating/resuming does not replay the same intent.
      if (pendingPayload?.id == payload.id) {
        pendingPayload = null
      }
      currentView.evaluateJavascript(script, null)
    }, delayMs)
  }

  private fun buildDeliveryScript(payload: PendingPayload): String {
    val quotedId = jsQuote(payload.id)
    return when (payload) {
      is PendingPayload.SharedText -> {
        val quotedText = jsQuote(payload.text)
        """
        (function() {
          try {
            var payload = { type: "shared-text", text: $quotedText, id: $quotedId };
            window.__WILLDO_PENDING_INTENT__ = payload;
            window.dispatchEvent(new CustomEvent("willdo:shared-text", { detail: $quotedText }));
          } catch (_) {}
        })();
        """.trimIndent()
      }
      is PendingPayload.QuickAdd -> {
        """
        (function() {
          try {
            var payload = { type: "quick-add", id: $quotedId };
            window.__WILLDO_PENDING_INTENT__ = payload;
            window.dispatchEvent(new CustomEvent("willdo:quick-add", { detail: true }));
          } catch (_) {}
        })();
        """.trimIndent()
      }
    }
  }

  private fun jsQuote(value: String): String {
    return JSONObject.quote(value)
      .replace("\u2028", "\\u2028")
      .replace("\u2029", "\\u2029")
  }

  companion object {
    const val EXTRA_QUICK_ADD = "extra_quick_add"
    private const val MAX_SHARED_TEXT_CHARS = 500
    private const val COLD_DELIVERY_DELAY_MS = 450L
    private const val WARM_DELIVERY_DELAY_MS = 80L
  }
}
