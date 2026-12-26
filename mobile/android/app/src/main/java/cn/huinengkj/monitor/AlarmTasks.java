package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** One instance per subscription. Only revisions and reminder keys live in memory. */
final class AlarmTasks {
    private static final long MINE = 1;
    private static final class Seen {
        final long revision, reminder;

        Seen(long revision, long reminder) {
            this.revision = revision;
            this.reminder = reminder;
        }
    }
    private Map<String, Seen> seen = new HashMap<>();

    // The station stores a free-text assignee. Match the web "我的待办" queue exactly.
    int orders(JSONArray rows, String username, String name) {
        return update(rows, username, name, null);
    }

    int plans(JSONArray rows, LocalDate today) {
        return update(rows, "", "", today);
    }

    private static long positive(JSONObject row, String key) {
        long value = row.optLong(key);
        return row.opt(key) instanceof Number && value > 0 && value <= 9007199254740991L
                && value == row.optDouble(key) ? value : 0;
    }

    // The first valid snapshot also reports outstanding work. A partially invalid
    // response must not consume reminders. Late reads cannot rewind a newer revision.
    private int update(JSONArray rows, String username, String name, LocalDate today) {
        if (rows == null) return -1;
        Map<String, Seen> next = new HashMap<>(seen);
        Set<String> present = new HashSet<>();
        int count = 0;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null || !(row.opt("id") instanceof String)) return -1;
            String id = row.optString("id");
            long revision = positive(row, "revision");
            if (revision == 0 || !present.add(id)) return -1;
            Seen old = seen.get(id);
            if (old != null && old.revision > revision) continue;
            long reminder = 0;
            if (today == null) {
                String status = row.optString("status");
                if (!StationPolicy.ORDER_ID.matcher(id).matches() || !(row.opt("assignee") instanceof String)
                        || !("pending".equals(status) || "in_progress".equals(status)
                        || "completed".equals(status))) return -1;
                String owner = row.optString("assignee").trim();
                if (!owner.isEmpty() && (owner.equals(username) || owner.equals(name))
                        && !"completed".equals(status)) reminder = MINE;
            } else {
                long due = positive(row, "nextDue");
                if (!StationPolicy.PLAN_ID.matcher(id).matches() || due == 0
                        || !(row.opt("active") instanceof Boolean)) return -1;
                LocalDate date = Instant.ofEpochMilli(due).atZone(ZoneId.systemDefault()).toLocalDate();
                // Pausing and resuming the same occurrence should not replay it.
                if (old != null && old.reminder == due) reminder = due;
                if (row.optBoolean("active") && !date.isAfter(today)) reminder = due;
            }
            if (reminder != 0 && (old == null || old.reminder != reminder)) count++;
            next.put(id, new Seen(revision, reminder));
        }
        seen = next;
        return count;
    }
}
