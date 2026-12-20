package com.weightlogger.app;

import android.app.Activity;
import android.content.pm.PackageManager;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.InsertRecordsResponse;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.ReadRecordsResponse;
import android.health.connect.RecordIdFilter;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.Metadata;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.WeightRecord;
import android.health.connect.datatypes.units.Mass;
import android.os.OutcomeReceiver;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executor;

/** Health Connect (Android 14+, built into the system). Only use when SDK_INT >= 34. */
final class HealthSync {
    static final String READ = "android.permission.health.READ_WEIGHT";
    static final String WRITE = "android.permission.health.WRITE_WEIGHT";

    interface Js { void call(String script); }

    private final Activity act;
    private final Js js;
    private final HealthConnectManager hcm;
    private final Executor exec;

    HealthSync(Activity act, Js js) {
        this.act = act;
        this.js = js;
        this.hcm = act.getSystemService(HealthConnectManager.class);
        this.exec = act.getMainExecutor();
    }

    boolean available() { return hcm != null; }

    boolean canRead() { return act.checkSelfPermission(READ) == PackageManager.PERMISSION_GRANTED; }

    boolean canWrite() { return act.checkSelfPermission(WRITE) == PackageManager.PERMISSION_GRANTED; }

    void readAll() {
        if (!available() || !canRead()) return;
        readPage(new JSONArray(), -1);
    }

    private void readPage(final JSONArray acc, long token) {
        TimeInstantRangeFilter range = new TimeInstantRangeFilter.Builder()
                .setStartTime(Instant.ofEpochMilli(0))
                .setEndTime(Instant.now().plusSeconds(86400))
                .build();
        ReadRecordsRequestUsingFilters.Builder<WeightRecord> b =
                new ReadRecordsRequestUsingFilters.Builder<WeightRecord>(WeightRecord.class)
                        .setTimeRangeFilter(range)
                        .setPageSize(5000);
        if (token != -1) b.setPageToken(token);
        hcm.readRecords(b.build(), exec,
                new OutcomeReceiver<ReadRecordsResponse<WeightRecord>, HealthConnectException>() {
                    @Override
                    public void onResult(ReadRecordsResponse<WeightRecord> res) {
                        try {
                            for (WeightRecord r : res.getRecords()) {
                                JSONObject o = new JSONObject();
                                o.put("id", r.getMetadata().getId());
                                o.put("t", r.getTime().toEpochMilli());
                                o.put("w", r.getWeight().getInGrams() / 1000.0);
                                o.put("origin", r.getMetadata().getDataOrigin().getPackageName());
                                acc.put(o);
                            }
                        } catch (Exception e) {
                            error("Reading failed: " + e.getMessage());
                            return;
                        }
                        long next = res.getNextPageToken();
                        if (next != -1 && acc.length() < 100000) readPage(acc, next);
                        else js.call("window.onHealthData && window.onHealthData(" + acc.toString() + ")");
                    }

                    @Override
                    public void onError(HealthConnectException e) {
                        error("Reading from Health Connect failed: " + e.getMessage());
                    }
                });
    }

    void insert(final String localId, long timeMs, double kg) {
        if (!available() || !canWrite()) {
            js.call("window.onHealthInserted && window.onHealthInserted(" + JSONObject.quote(localId) + ", false)");
            return;
        }
        WeightRecord rec = new WeightRecord.Builder(new Metadata.Builder().build(),
                Instant.ofEpochMilli(timeMs), Mass.fromGrams(kg * 1000.0)).build();
        List<Record> list = new ArrayList<Record>();
        list.add(rec);
        hcm.insertRecords(list, exec, new OutcomeReceiver<InsertRecordsResponse, HealthConnectException>() {
            @Override
            public void onResult(InsertRecordsResponse res) {
                js.call("window.onHealthInserted && window.onHealthInserted(" + JSONObject.quote(localId) + ", true)");
            }

            @Override
            public void onError(HealthConnectException e) {
                js.call("window.onHealthInserted && window.onHealthInserted(" + JSONObject.quote(localId) + ", false)");
            }
        });
    }

    void delete(final String id) {
        if (!available() || !canWrite()) {
            js.call("window.onHealthDeleted && window.onHealthDeleted(" + JSONObject.quote(id) + ", false)");
            return;
        }
        List<RecordIdFilter> ids = Collections.singletonList(RecordIdFilter.fromId(WeightRecord.class, id));
        hcm.deleteRecords(ids, exec, new OutcomeReceiver<Void, HealthConnectException>() {
            @Override
            public void onResult(Void v) {
                js.call("window.onHealthDeleted && window.onHealthDeleted(" + JSONObject.quote(id) + ", true)");
            }

            @Override
            public void onError(HealthConnectException e) {
                js.call("window.onHealthDeleted && window.onHealthDeleted(" + JSONObject.quote(id) + ", false)");
            }
        });
    }

    private void error(String msg) {
        js.call("window.onHealthError && window.onHealthError(" + JSONObject.quote(msg) + ")");
    }
}
