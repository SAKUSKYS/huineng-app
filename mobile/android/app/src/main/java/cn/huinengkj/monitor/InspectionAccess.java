package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import static cn.huinengkj.monitor.StationPolicy.*;

/** Only a station response may supply a device, plan revision or abnormal record for a write.
 * Access is serialized by StationBridge and discarded with the originating session. */
final class InspectionAccess {
    private final Map<String, Long> revisions = new HashMap<>();
    private final Set<String> devices = new HashSet<>();
    private final Set<String> abnormalities = new HashSet<>();
    private boolean supportsSignature;

    boolean mayWrite(String path, JSONObject body) {
        if (EXECUTE.equals(path) && body.has("signature") && !supportsSignature) return false;
        if (PLANS.equals(path) && !devices.contains(body.optString("device"))) return false;
        return (PLANS.equals(path) && !body.has("id")) || revisions.containsKey(body.optString("id"));
    }

    boolean current(JSONObject body) throws JSONException {
        return !body.has("id") || revisions.get(body.getString("id")) == body.getLong("revision");
    }

    boolean abnormal(String code) {
        return abnormalities.contains(code);
    }

    // Detail routes accept both short and zero-padded IDs. Writes use the exact returned code.
    private static String code(JSONObject data, Pattern format, String expected) throws JSONException {
        String id = data.getString("id");
        if (!format.matcher(id).matches() || (expected != null
                && Long.parseLong(id.substring(3)) != Long.parseLong(expected.substring(3))))
            throw new JSONException("inspection id");
        return id;
    }

    private void rememberPlan(JSONObject plan, String expected) throws JSONException {
        String id = code(plan, PLAN_ID, expected);
        // An earlier list response can arrive after a successful edit.
        revisions.merge(id, StationBridge.revision(plan), Math::max);
    }

    private void rememberRecord(JSONObject record, String expected) throws JSONException {
        String id = code(record, RECORD_ID, expected);
        String result = record.getString("result");
        if ("abnormal".equals(result)) abnormalities.add(id);
        else if ("normal".equals(result)) abnormalities.remove(id);
        else throw new JSONException("result");
    }

    void accept(String path, boolean write, String planId, JSONObject data) throws JSONException {
        if (PLANS.equals(path) && !write) {
            supportsSignature = Boolean.TRUE.equals(data.opt("supportsSignature"));
            devices.clear();
            JSONArray plans = data.getJSONArray("plans");
            for (int i = 0; i < plans.length(); i++) rememberPlan(plans.getJSONObject(i), null);
            JSONArray equipment = data.getJSONArray("devices");
            for (int i = 0; i < equipment.length(); i++) {
                if (equipment.get(i) instanceof String) devices.add(equipment.getString(i));
            }
        } else if (RECORDS.equals(path)) {
            abnormalities.clear();
            JSONArray records = data.getJSONArray("records");
            for (int i = 0; i < records.length(); i++) rememberRecord(records.getJSONObject(i), null);
        } else if (path.startsWith(RECORD_DETAIL)) {
            rememberRecord(data, path.substring(RECORD_DETAIL.length()));
        } else if (EXECUTE.equals(path)) {
            JSONObject record = data.getJSONObject("record");
            if (!planId.equals(record.getString("planId"))) throw new JSONException("planId");
            rememberPlan(data.getJSONObject("plan"), planId);
            rememberRecord(record, null);
        } else {
            rememberPlan(data, write ? planId : path.substring(PLAN_DETAIL.length()));
        }
    }
}
