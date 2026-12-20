package com.weightlogger.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final int REQ_HEALTH = 42;
    private WebView web;
    private HealthSync health; // null below Android 14
    private boolean pageReady = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 34) {
            health = new HealthSync(this, new HealthSync.Js() {
                @Override
                public void call(String script) { runJs(script); }
            });
        }
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) { pageReady = true; }
        });
        web.addJavascriptInterface(new Bridge(), "Android");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Sync again when returning to the app (the page syncs by itself on load).
        if (pageReady) runJs("window.onAppResume && window.onAppResume()");
    }

    void runJs(final String script) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() { web.evaluateJavascript(script, null); }
        });
    }

    String healthStatus() {
        if (health == null || !health.available()) return "unsupported";
        return health.canRead() ? (health.canWrite() ? "granted" : "readonly") : "denied";
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code != REQ_HEALTH) return;
        runJs("window.onHealthStatus && window.onHealthStatus('" + healthStatus() + "')");
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack && window.onBack()", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (!"true".equals(value)) MainActivity.super.onBackPressed();
            }
        });
    }

    class Bridge {
        private final SharedPreferences prefs = getSharedPreferences("data", Context.MODE_PRIVATE);

        @JavascriptInterface
        public String load(String key) { return prefs.getString(key, null); }

        @JavascriptInterface
        public void save(String key, String value) { prefs.edit().putString(key, value).apply(); }

        @JavascriptInterface
        public void share(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(Intent.ACTION_SEND);
                    i.setType("text/plain");
                    i.putExtra(Intent.EXTRA_SUBJECT, "Weigh-ins");
                    i.putExtra(Intent.EXTRA_TEXT, text);
                    startActivity(Intent.createChooser(i, "Export weigh-ins"));
                }
            });
        }

        @JavascriptInterface
        public String hcStatus() { return healthStatus(); }

        @JavascriptInterface
        public void hcConnect() {
            if (health == null || !health.available()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPermissions(new String[]{HealthSync.READ, HealthSync.WRITE}, REQ_HEALTH);
                }
            });
        }

        @JavascriptInterface
        public void hcOpenSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        startActivity(new Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"));
                    } catch (ActivityNotFoundException e) {
                        runJs("window.onHealthError && window.onHealthError('Health Connect settings not found.')");
                    }
                }
            });
        }

        @JavascriptInterface
        public void hcSync() {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.readAll(); }
            });
        }

        @JavascriptInterface
        public void hcInsert(final String localId, final double timeMs, final double kg) {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.insert(localId, (long) timeMs, kg); }
            });
        }

        @JavascriptInterface
        public void hcDelete(final String id) {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.delete(id); }
            });
        }
    }
}
