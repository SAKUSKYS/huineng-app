package cn.huinengkj.monitor;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Only an origin is configurable. Paths, methods and request fields are owned by the app. */
final class StationPolicy {
    static final String DEMO_ORIGIN = "https://demo.huinengkj.com";
    static final String DEMO_USER = "演示账号";
    static final String SESSION = "/api/session";
    static final String LOGIN = SESSION + "/login";
    static final String LOGOUT = SESSION + "/logout";
    static final String PASSWORD = SESSION + "/password";
    static final String DEVICES = SESSION + "/devices";
    static final String CONTROL = "/api/station-control";
    static final String SECURITY = "/api/operation-security";

    static boolean credentialsAllowed(String origin, String path, Object username) {
        if (!DEMO_ORIGIN.equals(origin)) return true;
        return !PASSWORD.equals(path) && (!LOGIN.equals(path) || DEMO_USER.equals(username));
    }

    static boolean switchRoute(String path) {
        return CONTROL.equals(path) || SECURITY.equals(path);
    }

    static final String ALARMS = "/api/alarms";
    static final String ACK = ALARMS + "/acknowledge";
    static final String NOTE = ALARMS + "/notes";
    static final String DETAIL = "/api/alarm?id=";
    static final String CAPTURE = "/api/alarm-capture?id=";
    static final String CAPTURES = "/api/alarm-captures?days=";
    static final String CALCULATED = "/api/calculated-points";
    static final String ASSETS = "/api/assets";
    static final String DEVICE_CARE = "/api/device-care?device=";
    private static final Pattern DEVICE_ID = Pattern.compile("[a-zA-Z0-9_-]{1,64}");
    static final String CALCULATED_DETAIL = CALCULATED + "?id=";
    static final Pattern CALCULATED_ID = Pattern.compile("calc-[0-9a-f]{32}");
    private static final Pattern CAPTURE_ID = Pattern.compile("simulation-[1-9][0-9]{0,14}");
    private static final Pattern CAPTURE_LIST = Pattern.compile(Pattern.quote(CAPTURES) +
            "(?:1|7|30)(?:&before=" + CAPTURE_ID.pattern() + ")?");
    static final Pattern ALARM_ID = Pattern.compile("simulation-[0-9]{1,15}");

    static boolean alarmWrite(String path) {
        return ACK.equals(path) || NOTE.equals(path);
    }

    static final String ORDERS = "/api/workorders";
    static final String ORDER_DETAIL = ORDERS + "?id=";
    static final String ASSIGNMENT = ORDERS + "/assignment";
    static final String STATUS = ORDERS + "/status";
    static final String ORDER_NOTE = ORDERS + "/notes";
    static final String ORDER_COSTS = ORDERS + "/costs";
    static final String COST_DETAIL = ORDER_COSTS + "?id=";
    static final Pattern ORDER_ID = Pattern.compile("WO-[0-9]{1,15}");

    static boolean orderWrite(String path) {
        return ORDERS.equals(path) || ASSIGNMENT.equals(path) || STATUS.equals(path)
                || ORDER_NOTE.equals(path) || ORDER_COSTS.equals(path);
    }

    static final String PLANS = "/api/inspections";
    static final String PLAN_DETAIL = PLANS + "?id=";
    static final String PLAN_STATUS = PLANS + "/status";
    static final String EXECUTE = PLANS + "/execute";
    static final String RECORDS = "/api/inspection-records";
    static final String RECORD_DETAIL = RECORDS + "?id=";
    static final Pattern PLAN_ID = Pattern.compile("IP-[0-9]{1,15}");
    static final Pattern RECORD_ID = Pattern.compile("IR-[0-9]{1,15}");

    static boolean inspectionWrite(String path) {
        return PLANS.equals(path) || PLAN_STATUS.equals(path) || EXECUTE.equals(path);
    }

    static boolean inspectionRoute(String path) {
        return path.startsWith(PLANS) || (path.startsWith(RECORDS) && !path.startsWith(VISIT_PHOTOS));
    }

    static final String HANDOVERS = "/api/handovers";
    static final String ORDER_PHOTOS = ORDERS + "/photos";
    static final String VISIT_PHOTOS = RECORDS + "/photos";
    static final Pattern PHOTO_ROUTE = Pattern.compile("/api/(?:workorders/photos[?]id=WO|inspection-records/photos[?]id=IR)-[0-9]{1,15}(?:&photo=PH-[0-9]{1,15})?");
    static boolean fieldRoute(String path) {
        return HANDOVERS.equals(path) || path.startsWith(ORDER_PHOTOS) || path.startsWith(VISIT_PHOTOS);
    }

    static final String ENERGY = "/api/energy-history?hours=";
    static final String METER_BOOK = "/api/metering";
    static final String METER_ENTRY = METER_BOOK + "/readings";
    static final String FLEET = "/api/enterprise-operations";
    static final String PROJECTS = "/api/project-directory";
    static final String SPARES = "/api/spare-parts";
    static final String FEEDERS = "/api/feeder-review?days=";
    static final String CIRCUIT = "/api/circuit-diagnostics?device=";
    private static final Pattern CIRCUIT_QUERY = Pattern.compile(
            Pattern.quote(CIRCUIT) + "(?:hv-(?:in|pt|t1|spare)|in1|out[1-4])&days=[17]");
    static final String TARIFFS = "/api/analysis/tariffs";
    static final String BILL_YEAR = "/api/analysis/electricity-year?point=";
    private static final Pattern BILL_QUERY = Pattern.compile(
            Pattern.quote(BILL_YEAR) + "(?:in1|out[0-9]{1,59})[.]p&year=20[0-9]{2}");

    static final String FIRE = "/api/fire-monitoring";
    static final String CAMERAS = "/api/equipment-monitoring";
    static final String VISION = "/api/vision-monitoring";
    private static final String OBSERVATION_ID = "[A-Za-z0-9][A-Za-z0-9_.-]{0,47}";
    private static final Pattern OBSERVATION = Pattern.compile(
            "(?:" + FIRE + "(?:[?]point=" + OBSERVATION_ID + "(?:&minutes=(?:30|360|1440))?)?"
            + "|(?:" + CAMERAS + "|" + VISION + ")(?:[?]camera=" + OBSERVATION_ID
            + "(?:&at=[1-9][0-9]{0,13})?)?)");
    static final Pattern MODEL_CLIP = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_-]{0,47}");

    static boolean observationRoute(String path) {
        return path != null && path.length() <= 108 && OBSERVATION.matcher(path).matches();
    }

    static final String EDGE_COLLECTION = "/api/edge-collection";
    static final String QUALITY = "/api/history-quality";
    static final String STATISTICS = "/api/history-statistics?point=";
    private static final String DATE = "[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])";
    private static final Pattern QUALITY_QUERY = Pattern.compile(QUALITY + "(?:[?]date=" + DATE + ")?");
    private static final Pattern STATISTICS_QUERY = Pattern.compile(
            Pattern.quote(STATISTICS) + "([A-Za-z0-9_-]+[.][A-Za-z0-9_-]+)&days=(?:" +
            "1(?:&date=" + DATE + ")?(?:&hour=(?:[0-9]|1[0-9]|2[0-3]))?" +
            "|(?:7|30|90|365)(?:&date=" + DATE + ")?)");

    // Customer point IDs are ASCII device.measure pairs. encodeURIComponent leaves them unchanged.
    private static final Pattern HISTORY = Pattern.compile(
            "/api/history\\?point=([A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+)&hours=(?:(?:1|6)(?:&end=[1-9][0-9]{11,15})?|24|168(?:&resolution=5m)?)");

    static boolean allowed(String method, String path) {
        if (METER_ENTRY.equals(path)) return "POST".equals(method);
        if (path != null && path.startsWith(DEVICE_CARE))
            return ("GET".equals(method) || "POST".equals(method)) && DEVICE_ID.matcher(path.substring(DEVICE_CARE.length())).matches();
        if (DEVICES.equals(path)) return "GET".equals(method) || "POST".equals(method);
        if ("GET".equals(method)) {
            if (SESSION.equals(path) || "/api/telemetry".equals(path) || ALARMS.equals(path) || CONTROL.equals(path)) return true;
            if (path == null) return false;
            if (SPARES.equals(path) || TARIFFS.equals(path) || BILL_QUERY.matcher(path).matches()) return true;
            if ((FEEDERS + "1").equals(path) || (FEEDERS + "7").equals(path) || CIRCUIT_QUERY.matcher(path).matches()) return true;
            if (HANDOVERS.equals(path) || PHOTO_ROUTE.matcher(path).matches()) return true;
            if (ORDERS.equals(path) || PLANS.equals(path) || RECORDS.equals(path)
                    || (ENERGY + "24").equals(path) || (ENERGY + "168").equals(path)) return true;
            if (path.startsWith(PLAN_DETAIL)) return PLAN_ID.matcher(path.substring(PLAN_DETAIL.length())).matches();
            if (path.startsWith(RECORD_DETAIL)) return RECORD_ID.matcher(path.substring(RECORD_DETAIL.length())).matches();
            if (path.startsWith(ORDER_DETAIL)) return ORDER_ID.matcher(path.substring(ORDER_DETAIL.length())).matches();
            if (path.startsWith(COST_DETAIL)) return ORDER_ID.matcher(path.substring(COST_DETAIL.length())).matches();
            if (path.startsWith(DETAIL)) return ALARM_ID.matcher(path.substring(DETAIL.length())).matches();
            if (path.startsWith(CAPTURE)) return CAPTURE_ID.matcher(path.substring(CAPTURE.length())).matches();
            if (path.startsWith(CAPTURES)) return CAPTURE_LIST.matcher(path).matches();
            if (CALCULATED.equals(path) || ASSETS.equals(path)) return true;
            if (METER_BOOK.equals(path) || FLEET.equals(path) || PROJECTS.equals(path)) return true;
            if (path.startsWith(CALCULATED_DETAIL))
                return CALCULATED_ID.matcher(path.substring(CALCULATED_DETAIL.length())).matches();
            if (EDGE_COLLECTION.equals(path) || observationRoute(path)) return true;
            if (path.startsWith(QUALITY)) return QUALITY_QUERY.matcher(path).matches();
            if (path.startsWith(STATISTICS)) {
                Matcher stats = STATISTICS_QUERY.matcher(path);
                return path.length() <= 160 && stats.matches() && stats.end(1) - stats.start(1) <= 64;
            }
            Matcher history = HISTORY.matcher(path);
            return history.matches() && history.end(1) - history.start(1) <= 64;
        }
        return "POST".equals(method)
                && (LOGIN.equals(path) || LOGOUT.equals(path) || PASSWORD.equals(path) || alarmWrite(path)
                || ORDER_PHOTOS.equals(path) || VISIT_PHOTOS.equals(path) || HANDOVERS.equals(path)
                || orderWrite(path) || inspectionWrite(path) || switchRoute(path));
    }

    static String origin(String value, boolean debug) {
        if (value.length() > 320) throw new IllegalArgumentException();
        URI uri = URI.create(value);
        String host = uri.getHost();
        int port = uri.getPort();
        if (host == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || uri.getRawAuthority().endsWith(":")
                || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))
                || port == 0 || port > 65535 || host.contains("%")) throw new IllegalArgumentException();
        host = host.toLowerCase(Locale.ROOT);
        boolean secure = "https".equalsIgnoreCase(uri.getScheme());
        if (!secure && !(debug && "http".equalsIgnoreCase(uri.getScheme()) && local(host))) {
            throw new IllegalArgumentException();
        }
        if (host.equals("appassets.androidplatform.net")) throw new IllegalArgumentException();
        if (("https://" + host.replaceFirst("[.]+$", "")).equals(DEMO_ORIGIN)) {
            if (port != -1 && port != 443) throw new IllegalArgumentException();
            return DEMO_ORIGIN;
        }
        String suffix = port == -1 || port == (secure ? 443 : 80) ? "" : ":" + port;
        return (secure ? "https://" : "http://") + host + suffix;
    }

    // HTTP in a debug build never accepts arbitrary DNS names, even if they resolve privately.
    private static boolean local(String host) {
        if ("localhost".equals(host) || "[::1]".equals(host)) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}") || Integer.parseInt(part) > 255) return false;
        }
        int a = Integer.parseInt(parts[0]), b = Integer.parseInt(parts[1]);
        return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b <= 31);
    }

    private StationPolicy() {}
}
