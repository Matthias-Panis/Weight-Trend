package com.weightlogger.app;

import android.content.Context;
import android.content.res.Configuration;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

/**
 * The device's theme colors (Material You, Android 12+), taken from the wallpaper or the chosen
 * color in the system settings. Below Android 12 the app keeps its own teal.
 */
final class ThemeColors {
    private ThemeColors() {}

    /** The three accent rows of the phone's palette, shades 100 to 900: what you can pick from in Settings, Colors. */
    private static final int[][] PALETTE = {
            {android.R.color.system_accent1_100, android.R.color.system_accent1_200, android.R.color.system_accent1_300, android.R.color.system_accent1_400, android.R.color.system_accent1_500, android.R.color.system_accent1_600, android.R.color.system_accent1_700, android.R.color.system_accent1_800, android.R.color.system_accent1_900},
            {android.R.color.system_accent2_100, android.R.color.system_accent2_200, android.R.color.system_accent2_300, android.R.color.system_accent2_400, android.R.color.system_accent2_500, android.R.color.system_accent2_600, android.R.color.system_accent2_700, android.R.color.system_accent2_800, android.R.color.system_accent2_900},
            {android.R.color.system_accent3_100, android.R.color.system_accent3_200, android.R.color.system_accent3_300, android.R.color.system_accent3_400, android.R.color.system_accent3_500, android.R.color.system_accent3_600, android.R.color.system_accent3_700, android.R.color.system_accent3_800, android.R.color.system_accent3_900},
    };

    static boolean available() { return Build.VERSION.SDK_INT >= 31; }

    static boolean isDark(Context c) {
        int night = c.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    /**
     * Accent shades for the page, as {"a100": "#rrggbb", ...}, or null below Android 12.
     * 100/200 are light (for text and lines on black), 600/700/800 are dark (for white text on top).
     * "pal" has every shade: {"1": {"100": "#rrggbb", ...}, "2": ..., "3": ...}.
     */
    static String json(Context c) {
        if (!available()) return null;
        try {
            JSONObject o = new JSONObject();
            o.put("a100", hex(shade(c, 1, 100)));
            o.put("a200", hex(shade(c, 1, 200)));
            o.put("a600", hex(shade(c, 1, 600)));
            o.put("a700", hex(shade(c, 1, 700)));
            o.put("a800", hex(shade(c, 1, 800)));
            JSONObject all = new JSONObject();
            for (int row = 0; row < PALETTE.length; row++) {
                JSONObject shades = new JSONObject();
                for (int i = 0; i < PALETTE[row].length; i++) shades.put(String.valueOf((i + 1) * 100), hex(shade(c, row + 1, (i + 1) * 100)));
                all.put(String.valueOf(row + 1), shades);
            }
            o.put("pal", all);
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * One shade (100 to 900) of accent row 1, 2 or 3. Samsung gives other apps duller colors than its own buttons have,
     * and keeps its own in this setting: 13 shades a row (0, 10, 50, 100, 200, ... 1000). Without it: Android's colors.
     */
    static int shade(Context c, int row, int shade) {
        try {
            String s = Settings.System.getString(c.getContentResolver(), "wallpapertheme_color");
            if (s != null && "1".equals(Settings.System.getString(c.getContentResolver(), "wallpapertheme_state"))) {
                String[] all = s.replaceAll("[\\[\\] ]", "").split(",");
                if (all.length >= 39) return Integer.parseInt(all[(row - 1) * 13 + 2 + shade / 100]) | 0xFF000000;
            }
        } catch (RuntimeException e) { /* not readable here, or in another form */ }
        return c.getColor(PALETTE[row - 1][shade / 100 - 1]);
    }

    private static String hex(int color) {
        return String.format("#%06X", color & 0xFFFFFF);
    }
}
