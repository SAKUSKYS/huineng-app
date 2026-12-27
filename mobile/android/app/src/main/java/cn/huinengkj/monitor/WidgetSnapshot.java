package cn.huinengkj.monitor;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;

/** The launcher gets only two authorized, independently timestamped summaries. */
final class WidgetSnapshot {
    static final String TELEMETRY = "/api/telemetry";
    private static final long MAX_AGE = 60_000;
    String site = "汇能智能", source = "站点数据";
    Double load;
    Integer alarms;
    long received, checked, loadUntil, alarmsUntil;
    private final ArrayDeque<Sample> history = new ArrayDeque<>();
    private String stationKey = "", meterKey = "";

    static final class Sample {
        final long at;
        final double value;

        Sample(long at, double value) {
            this.at = at;
            this.value = value;
        }
    }

    Sample[] trend(long now) {
        if (now >= loadUntil) history.clear();
        return history.toArray(new Sample[0]);
    }

    void alarms(int active, long now) {
        alarms = active;
        checked = now;
        alarmsUntil = now + MAX_AGE;
    }

    void fail(String path, boolean revoke) {
        if (TELEMETRY.equals(path)) {
            history.clear();
            loadUntil = 0;
            if (revoke) {
                load = null;
                received = 0;
                site = "汇能智能";
                source = "站点数据";
            }
        } else if (StationPolicy.ALARMS.equals(path)) {
            alarmsUntil = 0;
            if (revoke) {
                alarms = null;
                checked = 0;
            }
        }
    }

    private static Double number(JSONObject item, String key) {
        if (item == null || !(item.opt(key) instanceof Number)) return null;
        double value = item.optDouble(key);
        return Double.isFinite(value) ? value : null;
    }

    private static long timestamp(JSONObject item, String key) {
        Double n = number(item, key);
        return n != null && n > 0 && n < 9007199254740992L && n == n.longValue() ? n.longValue() : 0;
    }

    // A site's aggregate "connected" flag may describe a different gateway.
    private static JSONObject channel(JSONObject root, JSONObject point) {
        if (root == null) return null;
        JSONArray channels = root.optJSONArray("channels");
        if (channels == null || channels.length() == 0) return root;
        if (point == null) return null;
        String id = point.optString("gatewayId", "");
        for (int i = 0; i < channels.length(); i++) {
            JSONObject entry = channels.optJSONObject(i);
            if (entry == null) continue;
            if (!id.isEmpty() && id.equals(entry.optString("gatewayId"))) return entry;
            JSONArray devices = entry.optJSONArray("devices");
            if (id.isEmpty() && devices != null) {
                for (int d = 0; d < devices.length(); d++)
                    if ("in1".equals(devices.optString(d))) return entry;
            }
        }
        return null;
    }

    private static long remaining(long now, long sample, long period) {
        long age = now - sample;
        if (sample == 0 || age < -5000) return 0;
        return Math.max(0, Math.min(MAX_AGE, period > 0 ? period : MAX_AGE) - Math.max(0, age));
    }

    void telemetry(JSONObject data, long now) {
        JSONArray points = data == null ? null : data.optJSONArray("points");
        if (points == null) {
            fail(TELEMETRY, false);
            return;
        }
        JSONObject station = data.optJSONObject("site");
        String previousSite = site, previousSource = source;
        String key = station == null ? "" : station.optString("instanceId", station.optString("id", ""));
        boolean sameStation = key.equals(stationKey);
        stationKey = key;
        String title = station == null || !(station.opt("name") instanceof String)
                ? "" : station.optString("name").trim();
        site = title.length() <= 80 && title.matches("[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]+")
                ? title : "汇能智能";
        String type = data.optString("source");
        source = "simulation".equals(type) ? "网关上报" : "ingest".equals(type) ? "现场采集" : "站点数据";
        JSONObject point = null;
        // Never substitute solar generation, storage power or a branch reading for load.
        JSONObject energy = data.optJSONObject("energy");
        Double watts = number(energy, "loadKw");
        long sample = timestamp(energy, "timestamp");
        boolean valid = watts != null;
        if (!valid) {
            for (int i = 0; i < points.length(); i++) {
                JSONObject item = points.optJSONObject(i);
                if (item != null && "in1.p".equals(item.optString("id")) && "kW".equals(item.optString("unit"))) {
                    point = item;
                    watts = number(point, "value");
                    sample = timestamp(point, "time");
                    String quality = point.optString("quality");
                    valid = watts != null && ("good".equals(quality) || "alarm".equals(quality))
                            && point.isNull("staleReason");
                    if (!valid && point.optJSONObject("lastValid") != null) {
                        JSONObject previous = point.optJSONObject("lastValid");
                        watts = number(previous, "value");
                        sample = timestamp(previous, "time");
                    }
                    break;
                }
            }
        }
        JSONObject root = data.optJSONObject("delivery");
        JSONObject link = channel(root, point);
        // Some gateways omit energy altogether while offline. Retain a previously
        // delivered reading only for the same site/source and an explicit link loss.
        boolean sameFeed = sameStation && site.equals(previousSite) && source.equals(previousSource);
        if (watts == null && load != null && sameFeed
                && root != null && Boolean.FALSE.equals(root.opt("connected"))) {
            fail(TELEMETRY, false);
            return;
        }
        long last = timestamp(link, "lastReceivedAt");
        long sent = timestamp(link, "sentAt");
        // The gateway's timestamp must not advance when we re-read an offline frame.
        received = watts == null ? 0 : last > 0 ? last : sent > 0 ? sent : sample;
        long fresh = remaining(now, sample, timestamp(link, "freshMs"));
        if (root != null) {
            if (link == null || !Boolean.TRUE.equals(link.opt("connected"))) valid = false;
            if (sent > 0) fresh = Math.min(fresh, remaining(now, sent, timestamp(link, "staleMs")));
        }
        // Keep only contiguous samples already received for this account and meter.
        String gateway = point == null ? "" : point.optString("gatewayId", "");
        if (link != null) gateway = link.optString("gatewayId", gateway);
        String meter = (point == null ? "energy:" : "in1.p:") + gateway;
        if (!sameFeed || !meterKey.equals(meter) || loadUntil <= now) history.clear();
        meterKey = meter;
        load = watts;
        loadUntil = valid && fresh > 0 ? now + fresh : 0;
        if (loadUntil == 0) {
            history.clear();
            return;
        }
        Sample previous = history.peekLast();
        if (previous != null && (sample < previous.at || sample - previous.at > MAX_AGE)) history.clear();
        else if (previous != null && sample == previous.at) history.removeLast();
        history.addLast(new Sample(sample, watts));
        while (history.size() > 30) history.removeFirst();
    }
}
