package com.weightlogger.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.content.ClipData;
import android.net.Uri;
import android.util.Base64;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final int REQ_HEALTH = 42, REQ_FAT = 43, REQ_CSV = 44;
    private WebView web;
    private HealthSync health; // null below Android 14
    private boolean pageReady = false;
    private String pendingScript; // hands over a shared CSV once the page has loaded

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        applySystemBars();
        health = createHealthSync();
        web = createWebView();
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
        handleSharedCsv(getIntent());
        ShareTarget.publish(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleSharedCsv(intent);
    }

    /** A CSV shared to the app or opened with it: read it off the UI thread, then hand it to the page. */
    private void handleSharedCsv(final Intent intent) {
        if (!ShareTarget.isCsvIntent(intent)) return;
        // reopened from the recent apps: that file was already imported
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        new Thread(new Runnable() {
            @Override
            public void run() {
                String text = ShareTarget.readText(MainActivity.this, intent);
                deliverCsv(text);
            }
        }).start();
    }

    private void deliverCsv(final String text) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                String script = text == null ? "window.onCsvUnreadable && window.onCsvUnreadable()"
                        : "window.onSharedCsv && window.onSharedCsv(" + JSONObject.quote(text) + ")";
                if (pageReady) runJs(script);
                else pendingScript = script;
            }
        });
    }

    /** Android's file picker. All files: phones label CSV files in many different ways. */
    private void pickCsvFile() {
        try {
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), REQ_CSV);
        } catch (ActivityNotFoundException e) {
            deliverCsv(null);
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != REQ_CSV || result != RESULT_OK || data == null || data.getData() == null) return;
        handleSharedCsv(new Intent(Intent.ACTION_VIEW, data.getData()));
    }

    private HealthSync createHealthSync() {
        if (Build.VERSION.SDK_INT < 34) return null;
        return new HealthSync(this, new HealthSync.Js() {
            @Override
            public void call(String script) { runJs(script); }
        });
    }

    private WebView createWebView() {
        WebView w = new WebView(this);
        w.setBackgroundColor(Color.TRANSPARENT);
        configure(w.getSettings());
        w.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (pendingScript != null) { runJs(pendingScript); pendingScript = null; }
            }
        });
        w.addJavascriptInterface(new Bridge(), "Android");
        return w;
    }

    private static void configure(WebSettings s) {
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
    }

    /** Status bar in the header color, navigation bar in the page background. */
    /** Status and navigation bar in the page color, with dark icons on the light background. */
    private void applySystemBars() {
        boolean dark = ThemeColors.isDark(this);
        int bg = dark ? Color.BLACK : Color.parseColor("#F6F3F1");
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(bg);
        int flags = 0;
        if (!dark) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().getDecorView().setSystemUiVisibility(flags);
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        applySystemBars(); // light/dark switched without restarting the activity
    }

    @Override
    protected void onResume() {
        super.onResume();
        applySystemBars();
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
        if (!healthAvailable()) return "unsupported";
        return health.canRead() ? (health.canWrite() ? "granted" : "readonly") : "denied";
    }

    /** "granted", "denied" or "unsupported" for reading data older than 30 days. */
    String historyStatus() {
        if (!healthAvailable() || !health.historySupported()) return "unsupported";
        return health.canReadHistory() ? "granted" : "denied";
    }

    /** "granted", "denied" or "unsupported" for reading body fat. */
    String fatStatus() { return !healthAvailable() ? "unsupported" : health.canReadFat() ? "granted" : "denied"; }

    private boolean healthAvailable() { return health != null && health.available(); }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_FAT) runJs("window.onFatStatus && window.onFatStatus('" + fatStatus() + "')");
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

    /** App version and device, for the debug page. */
    private String appInfoJson() {
        try {
            android.content.pm.PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            org.json.JSONObject o = new org.json.JSONObject();
            o.put("version", pi.versionName);
            o.put("code", pi.versionCode);
            o.put("release", Build.VERSION.RELEASE);
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("device", Build.MANUFACTURER + " " + Build.MODEL);
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }

    // ---------- Actions started from the page (always on the UI thread) ----------

    private void shareText(String text) {
        Intent i = new Intent(Intent.ACTION_SEND);
        i.setType("text/plain");
        i.putExtra(Intent.EXTRA_SUBJECT, "Weigh-ins");
        i.putExtra(Intent.EXTRA_TEXT, text);
        startActivity(Intent.createChooser(i, "Export weigh-ins"));
    }

    /** Write the image to the cache (replacing the previous one) for ShareProvider to serve. */
    private File writeShareImage(String base64Png) throws IOException {
        byte[] png = Base64.decode(base64Png, Base64.DEFAULT);
        File dir = ShareProvider.dir(this);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no cache dir");
        File[] old = dir.listFiles();
        if (old != null) for (File o : old) o.delete();
        File f = new File(dir, "weight-trend-" + System.currentTimeMillis() + ".png");
        FileOutputStream out = new FileOutputStream(f);
        try { out.write(png); } finally { out.close(); }
        return f;
    }

    private void shareImageFile(File f) {
        Uri uri = ShareProvider.uriFor(f);
        Intent i = new Intent(Intent.ACTION_SEND);
        i.setType("image/png");
        i.putExtra(Intent.EXTRA_STREAM, uri);
        i.setClipData(ClipData.newRawUri("", uri));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(Intent.createChooser(i, "Share your trend"));
    }

    private void requestHealthAccess() {
        requestPermissions(health.permissionsToRequest(), REQ_HEALTH);
    }

    private void openHealthSettings() {
        try {
            startActivity(new Intent("android.health.connect.action.HEALTH_HOME_SETTINGS"));
        } catch (ActivityNotFoundException e) {
            runJs("window.onHealthError && window.onHealthError('Health Connect settings not found.')");
        }
    }

    /** JavaScript interface: calls arrive on a background thread, so work is posted to the UI thread. */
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
                public void run() { shareText(text); }
            });
        }

        /** Share a PNG (base64, from the page's canvas) through the Android share sheet. */
        @JavascriptInterface
        public boolean shareImage(String base64Png) {
            final File f;
            try { f = writeShareImage(base64Png); } catch (IOException | IllegalArgumentException e) { return false; }
            runOnUiThread(new Runnable() {
                @Override
                public void run() { shareImageFile(f); }
            });
            return true;
        }

        @JavascriptInterface
        public void pickCsv() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { pickCsvFile(); }
            });
        }

        @JavascriptInterface
        public String appInfo() { return appInfoJson(); }

        @JavascriptInterface
        public String themeColors() { return ThemeColors.json(MainActivity.this); }

        /** The phone's animation speed (Developer options, or 0 with "Remove animations"): 1 is normal. */
        @JavascriptInterface
        public float animationScale() {
            return android.provider.Settings.Global.getFloat(getContentResolver(), android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
        }

        @JavascriptInterface
        public String hcStatus() { return healthStatus(); }

        @JavascriptInterface
        public String hcHistory() { return historyStatus(); }

        @JavascriptInterface
        public void hcConnect() {
            if (!healthAvailable()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { requestHealthAccess(); }
            });
        }

        @JavascriptInterface
        public String hcFat() { return fatStatus(); }

        @JavascriptInterface
        public void hcFatConnect() {
            if (!healthAvailable()) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { requestPermissions(new String[]{HealthSync.READ_FAT}, REQ_FAT); }
            });
        }

        @JavascriptInterface
        public void hcFatSync() {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.readFat(); }
            });
        }

        @JavascriptInterface
        public void hcOpenSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { openHealthSettings(); }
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
        public void hcInsertMany(final String json) {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.insertMany(json); }
            });
        }

        @JavascriptInterface
        public void hcDeleteMany(final String json) {
            if (health == null) return;
            runOnUiThread(new Runnable() {
                @Override
                public void run() { health.deleteMany(json); }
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
