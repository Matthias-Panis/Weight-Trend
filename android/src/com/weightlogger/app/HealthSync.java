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
import android.health.connect.datatypes.BodyFatRecord;
import android.health.connect.datatypes.Metadata;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.WeightRecord;
import android.health.connect.datatypes.units.Mass;
import android.os.OutcomeReceiver;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executor;

/** Health Connect (Android 14+, built into the system). Only use when SDK_INT >= 34. */
final class HealthSync {
    static final String READ = "android.permission.health.READ_WEIGHT";
    static final String WRITE = "android.permission.health.WRITE_WEIGHT";
    static final String READ_FAT = "android.permission.health.READ_BODY_FAT";
    /** Data older than 30 days before the first grant (Android 15, or Android 14 with a recent Health Connect). */
    static final String HISTORY = "android.permission.health.READ_HEALTH_DATA_HISTORY";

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

    /** Does this device know the history permission at all? */
    boolean historySupported() {
        try {
            act.getPackageManager().getPermissionInfo(HISTORY, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    boolean canReadHistory() { return act.checkSelfPermission(HISTORY) == PackageManager.PERMISSION_GRANTED; }

    /** The permissions to ask for: read and write, plus history where the device supports it. */
    String[] permissionsToRequest() {
        return historySupported() ? new String[]{READ, WRITE, HISTORY} : new String[]{READ, WRITE};
    }

    boolean canReadFat() { return act.checkSelfPermission(READ_FAT) == PackageManager.PERMISSION_GRANTED; }

    /** All body fat measurements, to window.onBodyFat as [{t, f}, ...]: f in percent. */
    void readFat() {
        if (!available() || !canReadFat()) return;
        readFatPage(new JSONArray(), -1);
    }

    private void readFatPage(final JSONArray acc, long token) {
        hcm.readRecords(readRequest(BodyFatRecord.class, token), exec,
                new OutcomeReceiver<ReadRecordsResponse<BodyFatRecord>, HealthConnectException>() {
                    @Override
                    public void onResult(ReadRecordsResponse<BodyFatRecord> res) {
                        try {
                            for (BodyFatRecord r : res.getRecords()) acc.put(new JSONObject()
                                    .put("t", r.getTime().toEpochMilli()).put("f", r.getPercentage().getValue()));
                        } catch (Exception e) {
                            error("Reading body fat failed: " + e.getMessage());
                            return;
                        }
                        long next = res.getNextPageToken();
                        if (next != -1 && acc.length() < 100000) readFatPage(acc, next);
                        else js.call("window.onBodyFat && window.onBodyFat(" + acc.toString() + ")");
                    }

                    @Override
                    public void onError(HealthConnectException e) {
                        error("Reading body fat from Health Connect failed: " + e.getMessage());
                    }
                });
    }

    void readAll() {
        if (!available() || !canRead()) return;
        readPage(new JSONArray(), -1);
    }

    private void readPage(final JSONArray acc, long token) {
        hcm.readRecords(readRequest(WeightRecord.class, token), exec,
                new OutcomeReceiver<ReadRecordsResponse<WeightRecord>, HealthConnectException>() {
                    @Override
                    public void onResult(ReadRecordsResponse<WeightRecord> res) {
                        try {
                            appendRecords(acc, res.getRecords());
                        } catch (Exception e) {
                            error("Reading failed: " + e.getMessage());
                            return;
                        }
                        readNextOrDeliver(acc, res.getNextPageToken());
                    }

                    @Override
                    public void onError(HealthConnectException e) {
                        error("Reading from Health Connect failed: " + e.getMessage());
                    }
                });
    }

    /** All records of a type up to tomorrow, 5000 per page; token -1 means the first page. */
    private static <T extends Record> ReadRecordsRequestUsingFilters<T> readRequest(Class<T> type, long token) {
        TimeInstantRangeFilter range = new TimeInstantRangeFilter.Builder()
                .setStartTime(Instant.ofEpochMilli(0))
                .setEndTime(Instant.now().plusSeconds(86400))
                .build();
        ReadRecordsRequestUsingFilters.Builder<T> b =
                new ReadRecordsRequestUsingFilters.Builder<T>(type)
                        .setTimeRangeFilter(range)
                        .setPageSize(5000);
        if (token != -1) b.setPageToken(token);
        return b.build();
    }

    private static void appendRecords(JSONArray acc, List<WeightRecord> records) throws Exception {
        for (WeightRecord r : records) acc.put(toJson(r));
    }

    private static JSONObject toJson(WeightRecord r) throws Exception {
        JSONObject o = new JSONObject();
        o.put("id", r.getMetadata().getId());
        o.put("t", r.getTime().toEpochMilli());
        o.put("w", r.getWeight().getInGrams() / 1000.0);
        if (r.getMetadata().getClientRecordId() != null) o.put("c", r.getMetadata().getClientRecordId());
        o.put("origin", r.getMetadata().getDataOrigin().getPackageName());
        return o;
    }

    /** Fetch the next page, or hand everything to the page when done (at most ~100,000 records). */
    private void readNextOrDeliver(JSONArray acc, long next) {
        if (next != -1 && acc.length() < 100000) readPage(acc, next);
        else js.call("window.onHealthData && window.onHealthData(" + acc.toString() + ")");
    }

    void insert(final String localId, long timeMs, double kg) {
        if (!available() || !canWrite()) {
            reply("onHealthInserted", localId, false);
            return;
        }
        List<Record> list = new ArrayList<Record>();
        list.add(weightRecord(timeMs, kg));
        hcm.insertRecords(list, exec, new OutcomeReceiver<InsertRecordsResponse, HealthConnectException>() {
            @Override
            public void onResult(InsertRecordsResponse res) { reply("onHealthInserted", localId, true); }

            @Override
            public void onError(HealthConnectException e) { reply("onHealthInserted", localId, false); }
        });
    }

    private static WeightRecord weightRecord(long timeMs, double kg) {
        return new WeightRecord.Builder(new Metadata.Builder().build(),
                Instant.ofEpochMilli(timeMs), Mass.fromGrams(kg * 1000.0)).build();
    }

    void delete(final String id) {
        if (!available() || !canWrite()) {
            reply("onHealthDeleted", id, false);
            return;
        }
        List<RecordIdFilter> ids = Collections.singletonList(RecordIdFilter.fromId(WeightRecord.class, id));
        hcm.deleteRecords(ids, exec, new OutcomeReceiver<Void, HealthConnectException>() {
            @Override
            public void onResult(Void v) { reply("onHealthDeleted", id, true); }

            @Override
            public void onError(HealthConnectException e) { reply("onHealthDeleted", id, false); }
        });
    }

    // ---------- Many at once: weigh-ins from an import ----------
    private static final int BATCH = 500;

    /** Saves [{c, t, w}, ...], c being the client record ID; then window.onHealthSaved(how many, all saved). */
    void insertMany(String json) {
        List<Record> list = new ArrayList<Record>();
        try {
            if (!available() || !canWrite()) throw new IllegalStateException("no write access");
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                Instant t = Instant.ofEpochMilli(o.getLong("t"));
                list.add(new WeightRecord.Builder(new Metadata.Builder().setClientRecordId(o.getString("c")).build(),
                        t, Mass.fromGrams(o.getDouble("w") * 1000.0))
                        .setZoneOffset(ZoneId.systemDefault().getRules().getOffset(t)).build());
            }
        } catch (Exception e) {
            replyMany("onHealthSaved", 0, false);
            return;
        }
        insertBatch(list, 0);
    }

    private void insertBatch(final List<Record> all, final int from) {
        if (from >= all.size()) { replyMany("onHealthSaved", from, true); return; }
        final int to = Math.min(all.size(), from + BATCH);
        try {
            hcm.insertRecords(new ArrayList<Record>(all.subList(from, to)), exec, new OutcomeReceiver<InsertRecordsResponse, HealthConnectException>() {
                @Override
                public void onResult(InsertRecordsResponse res) { insertBatch(all, to); }

                @Override
                public void onError(HealthConnectException e) { replyMany("onHealthSaved", from, false); }
            });
        } catch (RuntimeException e) {
            replyMany("onHealthSaved", from, false);
        }
    }

    /** Deletes these record IDs; then window.onHealthRemoved(how many, all removed). */
    void deleteMany(String json) {
        List<RecordIdFilter> ids = new ArrayList<RecordIdFilter>();
        try {
            if (!available() || !canWrite()) throw new IllegalStateException("no write access");
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) ids.add(RecordIdFilter.fromId(WeightRecord.class, a.getString(i)));
        } catch (Exception e) {
            replyMany("onHealthRemoved", 0, false);
            return;
        }
        deleteBatch(ids, 0);
    }

    private void deleteBatch(final List<RecordIdFilter> all, final int from) {
        if (from >= all.size()) { replyMany("onHealthRemoved", from, true); return; }
        final int to = Math.min(all.size(), from + BATCH);
        try {
            hcm.deleteRecords(new ArrayList<RecordIdFilter>(all.subList(from, to)), exec, new OutcomeReceiver<Void, HealthConnectException>() {
                @Override
                public void onResult(Void v) { deleteBatch(all, to); }

                @Override
                public void onError(HealthConnectException e) { replyMany("onHealthRemoved", from, false); }
            });
        } catch (RuntimeException e) {
            replyMany("onHealthRemoved", from, false);
        }
    }

    private void replyMany(String callback, int n, boolean ok) {
        js.call("window." + callback + " && window." + callback + "(" + n + ", " + ok + ")");
    }

    /** Calls window.<callback>(id, ok) in the page, if the page defines it. */
    private void reply(String callback, String id, boolean ok) {
        js.call("window." + callback + " && window." + callback + "(" + JSONObject.quote(id) + ", " + ok + ")");
    }

    private void error(String msg) {
        js.call("window.onHealthError && window.onHealthError(" + JSONObject.quote(msg) + ")");
    }
}
