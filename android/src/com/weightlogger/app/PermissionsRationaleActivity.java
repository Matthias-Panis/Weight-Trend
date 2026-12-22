package com.weightlogger.app;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

/** Required by Health Connect: explains why the app reads your weight. */
public class PermissionsRationaleActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView t = new TextView(this);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        t.setPadding(pad, pad, pad, pad);
        t.setTextSize(17);
        t.setText("Weight trend reads your weight from Health Connect to calculate your trend weight and pace. "
                + "If you turn body fat on, it reads that too. "
                + "Weigh-ins you enter in the app are also saved to Health Connect. "
                + "Your data stays on your device and is never sent anywhere.");
        setContentView(t);
    }
}
