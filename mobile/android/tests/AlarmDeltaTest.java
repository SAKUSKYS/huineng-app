package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;

/** Run as part of check_bridge.py. Does not use a customer site, device or account. */
public final class AlarmDeltaTest {
    private static JSONObject event(String id, int level, long when) throws JSONException {
        return new JSONObject().put("id", id).put("level", level).put("start", when)
                .put("end", JSONObject.NULL);
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static long at(int hour, int minute) {
        return LocalDate.of(2026, 1, 12).atTime(hour, minute).atZone(ZoneId.systemDefault())
                .toInstant().toEpochMilli();
    }

    private static void quietHours() throws JSONException {
        AlarmReminders r = new AlarmReminders();
        check(!r.status(at(22, 0)).getBoolean("active") && r.urgent, "opt-in and urgent defaults");
        check(r.configure(true, 1320, 420, true), "overnight configuration");
        check(!r.configure(false, 420, 420, false) && !r.configure(false, -15, 420, false)
                && !r.configure(true, 1440, 420, false) && !r.configure(true, 555, 59, false),
                "reject invalid range");
        check(!r.status(at(21, 59)).getBoolean("active") && r.status(at(22, 0)).getBoolean("active")
                && r.status(at(0, 0)).getBoolean("active") && r.status(at(6, 59)).getBoolean("active")
                && !r.status(at(7, 0)).getBoolean("active"), "local clock, inclusive start, exclusive end");
        JSONArray rows = new JSONArray().put(event("existing", 3, 1));
        check(r.update(rows, 2, true, at(0, 0)).isEmpty(), "initial baseline");
        rows.put(event("a", 1, 2)).put(event("b", 2, 3)).put(event("b", 2, 3)).put(event("c", 3, 4));
        List<AlarmDelta.Event> found = r.update(rows, 2, true, at(0, 15));
        check(found.size() == 1 && found.get(0).level == 3 && r.activeCount() == 4,
                "only urgent, full active count");
        r.record(1, true);
        r.configure(true, 1320, 420, false);
        check(r.update(rows.put(event("d", 3, 5)), 1, true, at(0, 30)).isEmpty(), "no urgent exception");
        check(r.update(rows, 1, true, at(7, 0)).isEmpty(), "no replay after quiet hours");
        check(r.configure(true, 555, 645, true) && !r.status(at(9, 14)).getBoolean("active")
                && r.status(at(9, 15)).getBoolean("active") && !r.status(at(10, 45)).getBoolean("active"),
                "daytime boundaries");
        check(r.update(rows.put(event("e", 3, 6)), 1, false, at(9, 45)).isEmpty(), "blocked channel");
        check(r.update(rows.put(event("f", 1, 7)), 0, true, at(10, 30)).isEmpty(), "disabled");
        for (int i = 0; i < 7; i++) rows.put(event("batch" + i, 1, 8));
        check(r.update(rows, 1, true, at(10, 45)).size() == 7, "restored, new batch only");
        r.record(1, false);
        for (int i = 0; i < 3; i++) r.record(1, true);
        r.record(3, true);
        check(r.update(rows, 1, true, at(11, 0)).isEmpty(), "repeat");
        check(r.update(rows.put(false), 1, true, at(11, 5)) == null, "malformed snapshot");
        JSONObject status = r.status(at(11, 6));
        check(status.getLong("checked") == at(11, 0) && status.getLong("lastSubmitted") == at(10, 45)
                && status.getLong("submitted") == 7 && status.getLong("filtered") == 1
                && status.getLong("silenced") == 2 && status.getLong("blocked") == 2, "diagnostics by event");
        check(!status.toString().contains("existing") && new AlarmReminders().status(at(12, 0)).getLong("submitted") == 0,
                "no record details or cross-session counts");
        System.out.println("Alarm quiet hours: local boundaries, filtering, urgent exception, diagnostics and replay passed.");
    }

    public static void main(String[] args) throws JSONException {
        quietHours();
        AlarmDelta delta = new AlarmDelta();
        JSONObject first = event("a", 3, 900);
        check(delta.update(null, 1) == null, "missing response");
        check(delta.update(new JSONArray().put(new JSONObject()), 1) == null, "bad row");
        check(delta.update(new JSONArray().put(first), 1).isEmpty(), "replayed historical alarms");
        JSONArray events = new JSONArray().put(first).put(event("b", 2, 901)).put(event("c", 3, 901))
                .put(event("b", 2, 901)).put(event("d", 1, 902))
                .put(event("e", 3, 902).put("end", 903))
                .put(event("f", 3, 902).put("closedManually", true));
        List<AlarmDelta.Event> found = delta.update(events, 2);
        check(found.size() == 2 && found.get(0).level == 2 && found.get(1).level == 3, "multiple events");
        check(delta.update(events, 1).isEmpty(), "replayed after changing minimum");
        check(delta.update(new JSONArray(), 3).isEmpty(), "empty response");
        check(delta.update(events, 1).isEmpty(), "replayed after reconnect");
        check(delta.update(events.put(event("a", 3, 904)), 3).size() == 1, "reused ID, new start");
        check(delta.update(events.put(event("g", 3, 905)), 0).isEmpty(), "disabled");
        check(delta.update(events, 1).isEmpty(), "replayed after enabling");
        check(delta.update(new JSONArray().put(event("x", 3, 906)).put(false), 1) == null, "invalid feed");
        check(delta.update(new JSONArray().put(event("x", 3, 906)), 1).size() == 1, "partial feed changed state");
        AlarmDelta other = new AlarmDelta();
        check(other.update(new JSONArray(), 1).isEmpty(), "empty baseline");
        check(other.update(new JSONArray().put(first), 1).size() == 1, "isolated account");
        JSONArray busy = new JSONArray();
        for (int i = 0; i < 4500; i++) busy.put(event("e" + i, 1, 907));
        check(other.update(busy, 1).size() == 4500 && other.update(busy, 1).isEmpty(), "busy feed");
        System.out.println("Alarm delta: baseline, isolation, filtering, deduplication and reconnect passed.");
    }
}
