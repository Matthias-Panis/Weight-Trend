package com.weightlogger.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;

/** Receiving CSV files from other apps: the direct-share shortcut and reading what was shared. */
final class ShareTarget {
    static final String CATEGORY = "com.weightlogger.app.category.IMPORT_CSV";
    private static final int MAX_BYTES = 5 * 1024 * 1024; // a CSV of weigh-ins is far smaller

    private ShareTarget() {}

    /**
     * Publishes the "Import weigh-ins" sharing shortcut. Android may show it in the top row of the
     * share sheet for CSV files; it ranks that row itself, mostly by how often you use a target.
     */
    static void publish(Context c) {
        if (Build.VERSION.SDK_INT < 29) return; // direct share with share-target needs Android 10
        try {
            ShortcutManager sm = c.getSystemService(ShortcutManager.class);
            if (sm == null) return;
            ShortcutInfo s = new ShortcutInfo.Builder(c, "import_csv")
                    .setShortLabel("Import weigh-ins")
                    .setLongLabel("Import weigh-ins into Weight trend")
                    .setIcon(Icon.createWithResource(c, R.drawable.ic_launcher))
                    .setIntent(new Intent(Intent.ACTION_MAIN, null, c, MainActivity.class))
                    .setCategories(Collections.singleton(CATEGORY))
                    .setLongLived(true)
                    .build();
            sm.setDynamicShortcuts(Collections.singletonList(s));
        } catch (RuntimeException e) {
            // shortcuts are a nicety; the plain share target still works
        }
    }

    static boolean isCsvIntent(Intent i) {
        if (i == null) return false;
        String a = i.getAction();
        return Intent.ACTION_SEND.equals(a) || Intent.ACTION_VIEW.equals(a);
    }

    /** The shared CSV as text, from a file (stream or opened uri) or plain shared text. Null when there is none. */
    static String readText(Context c, Intent i) {
        Uri uri = Intent.ACTION_VIEW.equals(i.getAction()) ? i.getData() : (Uri) i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (uri != null) {
            try (InputStream in = c.getContentResolver().openInputStream(uri)) {
                return in == null ? null : read(in);
            } catch (IOException | SecurityException e) {
                return null;
            }
        }
        CharSequence text = i.getCharSequenceExtra(Intent.EXTRA_TEXT);
        return text == null ? null : text.toString();
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            if (out.size() > MAX_BYTES) throw new IOException("too large");
        }
        return out.toString("UTF-8");
    }
}
