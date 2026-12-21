package com.weightlogger.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.Build;

import java.security.MessageDigest;

/**
 * Hands the current trend (what the Trend page shows: trend weight, pace, date and the method) to
 * the Better Health app, so it can show the same number with all your trend settings. Read-only, and
 * only to Better Health itself: the caller must be com.betterhealth.app signed with its own key;
 * every other app gets a SecurityException. The page saves the trend as "sharedTrend" on each draw.
 *
 * content://com.weightlogger.app.trend/trend gives one row with one column, "json", or no row
 * before the first weigh-in.
 */
public final class TrendProvider extends ContentProvider {
    static final String AUTHORITY = "com.weightlogger.app.trend";
    private static final String READER = "com.betterhealth.app";
    /** SHA-256 of Better Health's signing certificate (apksigner verify --print-certs). */
    private static final String READER_CERT = "1336cc86ac18322970cc48b146d59dca0f2a4d62765cd13e6ad599980c9e47a5";

    @Override public boolean onCreate() { return true; }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        String caller = getCallingPackage();
        if (!READER.equals(caller) || !signedBy(caller, READER_CERT)) throw new SecurityException("Only Better Health can read the trend");
        String json = getContext().getSharedPreferences("data", Context.MODE_PRIVATE).getString("sharedTrend", null);
        MatrixCursor c = new MatrixCursor(new String[] {"json"});
        if (json != null) c.addRow(new Object[] {json});
        return c;
    }

    /** True when the app `pkg` is signed with exactly the certificate whose SHA-256 is `sha256`. */
    @SuppressWarnings("deprecation")
    private boolean signedBy(String pkg, String sha256) {
        try {
            PackageManager pm = getContext().getPackageManager();
            Signature[] sigs;
            if (Build.VERSION.SDK_INT >= 28) {
                PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                sigs = pi.signingInfo.hasMultipleSigners() ? pi.signingInfo.getApkContentsSigners() : pi.signingInfo.getSigningCertificateHistory();
            } else {
                sigs = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures;
            }
            if (sigs == null) return false;
            for (Signature s : sigs) {
                byte[] d = MessageDigest.getInstance("SHA-256").digest(s.toByteArray());
                StringBuilder hex = new StringBuilder();
                for (byte b : d) hex.append(String.format("%02x", b));
                if (hex.toString().equals(sha256)) return true;
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    @Override public String getType(Uri uri) { return "vnd.android.cursor.item/vnd.weightlogger.trend"; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
}
