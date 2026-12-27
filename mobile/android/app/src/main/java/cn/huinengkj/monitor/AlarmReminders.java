package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.List;

/** One authorized session. Only the quiet-hours preference may outlive this object. */
final class AlarmReminders {
    private final AlarmDelta delta = new AlarmDelta();
    boolean enabled, urgent = true;
    int start = 22 * 60, end = 7 * 60;
    private long checked, filtered, silenced, blocked, submitted, lastSubmitted;

    int activeCount() {
        return delta.activeCount();
    }

    boolean configure(boolean enabled, int start, int end, boolean urgent) {
        if (start < 0 || end < 0 || start >= 1440 || end >= 1440 || start == end
                || start % 15 != 0 || end % 15 != 0) return false;
        this.enabled = enabled;
        this.start = start;
        this.end = end;
        this.urgent = urgent;
        return true;
    }

    private boolean quiet(long now) {
        if (!enabled) return false;
        LocalTime local = Instant.ofEpochMilli(now).atZone(ZoneId.systemDefault()).toLocalTime();
        int minute = local.getHour() * 60 + local.getMinute();
        return start < end ? minute >= start && minute < end : minute >= start || minute < end;
    }

    List<AlarmDelta.Event> update(JSONArray rows, int minimum, boolean allowed, long now) {
        // Commit the complete snapshot before applying quiet hours. A suppressed alarm
        // remains visible in the widget but must not replay when the window ends.
        List<AlarmDelta.Event> events = delta.update(rows, minimum);
        if (events == null) return null;
        checked = now;
        filtered += delta.filteredCount();
        if (!events.isEmpty() && quiet(now)) {
            int before = events.size();
            events.removeIf(event -> !urgent || event.level != 3);
            silenced += before - events.size();
        }
        if (!allowed) {
            blocked += events.size();
            events.clear();
        }
        return events;
    }

    // Count alarms, not notification cards. A summary can cover several alarms.
    void record(int count, boolean accepted) {
        if (accepted) {
            submitted += count;
            lastSubmitted = checked;
        } else blocked += count;
    }

    JSONObject status(long now) throws JSONException {
        return new JSONObject().put("enabled", enabled).put("start", start).put("end", end)
                .put("urgent", urgent).put("active", quiet(now)).put("checked", checked)
                .put("filtered", filtered).put("silenced", silenced).put("blocked", blocked)
                .put("submitted", submitted).put("lastSubmitted", lastSubmitted);
    }
}
