package com.weightlogger.app;

import android.content.Context;
import android.content.res.Configuration;
import android.os.Build;

import org.json.JSONObject;

/**
 * The device's theme colors (Material You, Android 12+), taken from the wallpaper or the chosen
 * color in the system settings. Below Android 12 the app keeps its own teal.
 */
final class ThemeColors {
    private ThemeColors() {}

    static boolean available() { return Build.VERSION.SDK_INT >= 31; }

    static boolean isDark(Context c) {
        int night = c.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    /**
     * Accent shades for the page, as {"a100": "#rrggbb", ...}, or null below Android 12.
     * 100/200 are light (for text and lines on black), 600/700/800 are dark (for white text on top).
     */
    static String json(Context c) {
        if (!available()) return null;
        try {
            JSONObject o = new JSONObject();
            o.put("a100", hex(c.getColor(android.R.color.system_accent1_100)));
            o.put("a200", hex(c.getColor(android.R.color.system_accent1_200)));
            o.put("a600", hex(c.getColor(android.R.color.system_accent1_600)));
            o.put("a700", hex(c.getColor(android.R.color.system_accent1_700)));
            o.put("a800", hex(c.getColor(android.R.color.system_accent1_800)));
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static String hex(int color) {
        return String.format("#%06X", color & 0xFFFFFF);
    }
}
