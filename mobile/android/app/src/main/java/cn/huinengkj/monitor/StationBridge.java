package cn.huinengkj.monitor;

import android.content.SharedPreferences;
import android.os.SystemClock;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpCookie;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import javax.net.ssl.SSLException;

import static cn.huinengkj.monitor.StationPolicy.*;

public final class StationBridge {
    private static final int MAX_RESPONSE = 2 * 1024 * 1024;
    private static final int DEADLINE_MS = 15000;
    private static final int MAX_FAVORITES = 8;
    private static final String TELEMETRY = "/api/telemetry";
    private final boolean debug;
    private final String appHeader;
    private final Consumer<String> deliver;
    private final SharedPreferences preferences;
    private final Consumer<Boolean> scan;
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(
            4, 4, 20, TimeUnit.SECONDS, new ArrayBlockingQueue<>(8));
    private volatile Session active;
    private volatile boolean closed;
    interface AlertSink {
        void accept(String key, JSONArray events);
        void clear();
        default void session(String key, JSONObject user, boolean alarms, boolean orders, boolean plans, long expires) {}
        default void feed(String key, String path, JSONObject data, int status) {}
        default boolean wants(String path, boolean background) { return false; }
    }
    volatile AlertSink watch;

    private void stopAlerts() {
        if (watch != null) watch.clear();
        cancelEvents();
    }

    // Background work has no pending WebView request to receive a 401. Only dismiss
    // the login which started this work, even if the UI handles the callback later.
    private synchronized void backgroundUnauthorized(Session ticket) {
        if (closed || active != ticket) return;
        clearSession();
        if (ticket.cookie != null) deliver.accept("window.onHuinengSessionExpired(" + ticket.loginId + ")");
    }

    private void cancelEvents() {
        HttpURLConnection old = listener;
        if (old != null) {
            listener = null;
            new Thread(old::disconnect, "stop-listener").start();
        }
    }

    interface Vault {
        String encrypt(String key, String plain) throws Exception;
        String decrypt(String key, String stored) throws Exception;
    }
    Vault vault;
    Consumer<Boolean> wall;
    @JavascriptInterface public void setWallMode(boolean shown) {
        if (!closed && wall != null) wall.accept(shown);
    }

    private String localKey(String field) {
        if (closed || active == null || !active.verified || active.changing || active.favoritesKey == null
                || active.expires <= SystemClock.elapsedRealtime()) return null;
        if (!"wall".equals(field) && !("drafts".equals(field) && active.viewInspections)) return null;
        return field + "." + active.favoritesKey;
    }

    @JavascriptInterface public synchronized String getPreference(String field) {
        String key = localKey(field);
        if (key == null) return "";
        String value = preferences.getString(key, "");
        if (value.isEmpty() || !"drafts".equals(field)) return value;
        try { return vault.decrypt(key, value); }
        catch (Exception unavailable) { return null; }
    }

    @JavascriptInterface public synchronized boolean putPreference(String field, String json) {
        String key = localKey(field);
        boolean drafts = "drafts".equals(field);
        if (key == null || json == null || json.length() > (drafts ? 240000 : 8192)) return false;
        try {
            if (drafts && !(active.manageInspections || preview(active))) return false;
            if (json.isEmpty()) return preferences.edit().remove(key).commit();
            return preferences.edit().putString(key, drafts ? vault.encrypt(key, json) : json).commit();
        } catch (Exception unavailable) { return false; }
    }

    @JavascriptInterface public synchronized String savedSites() {
        if (closed) return "[]";
        try {
            JSONArray sites = new JSONArray(preferences.getString("sites", "[]"));
            if (sites.length() == 0 && !savedStation().isEmpty()) sites.put(new JSONObject(savedStation()));
            return sites.toString();
        } catch (JSONException invalid) { return "[]"; }
    }

    @JavascriptInterface public synchronized boolean removeSite(String address) {
        if (closed || address == null || (active != null && active.origin.equals(address))) return false;
        try {
            if (!savedStation().isEmpty() && new JSONObject(savedStation()).getString("origin").equals(address)) return false;
            JSONArray sites = new JSONArray(savedSites()), next = new JSONArray();
            for (int i = 0; i < sites.length(); i++) {
                JSONObject item = sites.getJSONObject(i);
                if (!address.equals(item.getString("origin"))) next.put(item);
            }
            return next.length() < sites.length() && preferences.edit().putString("sites", next.toString()).commit();
        } catch (JSONException invalid) { return false; }
    }

    // Background reads are observation-only. They never populate the write guards.
    synchronized void pollAlarms(boolean background, Runnable done) {
        Session ticket = active;
        if (closed || ticket == null || ticket.favoritesKey == null || ticket.changing
                || ticket.expires <= SystemClock.elapsedRealtime() || watch == null) {
            stopAlerts();
            done.run();
            return;
        }
        Set<String> paths = new LinkedHashSet<>();
        if (ticket.viewAlarms && watch.wants(ALARMS, background)) paths.add(ALARMS);
        if (ticket.viewOrders && watch.wants(ORDERS, background)) paths.add(ORDERS);
        if (ticket.viewInspections && watch.wants(PLANS, background)) paths.add(PLANS);
        if (watch.wants(TELEMETRY, background)) paths.add(TELEMETRY);
        if (paths.isEmpty()) { done.run(); return; }
        java.util.concurrent.atomic.AtomicInteger left = new java.util.concurrent.atomic.AtomicInteger(paths.size());
        long until = Math.min(ticket.expires, SystemClock.elapsedRealtime() + DEADLINE_MS);
        for (String path : paths) {
            try {
                workers.execute(() -> {
                    try { exchange(-1, ticket, ticket, path, null, until, null, null); }
                    finally { if (left.decrementAndGet() == 0) done.run(); }
                });
            } catch (RejectedExecutionException busy) { if (left.decrementAndGet() == 0) done.run(); }
        }
    }

    private volatile HttpURLConnection listener;
    synchronized void waitEvents(String cursor, Consumer<String> done) {
        if (cursor == null) { cancelEvents(); return; }
        Session ticket = active;
        if (closed || ticket == null || ticket.favoritesKey == null || ticket.changing ||
                ticket.expires <= SystemClock.elapsedRealtime() || !cursor.matches("(?:[a-f0-9]{32})?")) {
            done.accept(null);
            return;
        }
        try {
            workers.execute(() -> {
                String result = null;
                HttpURLConnection conn = null;
                try {
                    if (active != ticket || closed) return;
                    long until = Math.min(ticket.expires, SystemClock.elapsedRealtime() + 28500);
                    conn = stationConnection(ticket.origin, "/api/field-events?cursor=" + cursor);
                    listener = conn;
                    conn.setConnectTimeout(Math.min(3500, remaining(until)));
                    conn.setReadTimeout(Math.min(24500, remaining(until)));
                    if (ticket.cookie != null) conn.setRequestProperty("Cookie", ticket.cookie);
                    int status = conn.getResponseCode();
                    if (status == 401) {
                        backgroundUnauthorized(ticket);
                    } else if (status == 403 || status == 404 || status == 405) result = "";
                    else if (status == 200 && conn.getContentType() != null
                            && "application/json".equalsIgnoreCase(conn.getContentType().split(";", 2)[0].trim())) {
                        try (InputStream stream = conn.getInputStream()) {
                            String value = read(stream, until).optString("cursor");
                            if (value.matches("[a-f0-9]{32}")) result = value;
                        }
                    }
                } catch (IOException | RuntimeException | JSONException unavailable) {
                    // A broken listener does not prove the account is no longer valid.
                } finally {
                    if (listener == conn) listener = null;
                    if (conn != null) conn.disconnect();
                    if (!closed && active == ticket) {
                        if (ticket.expires <= SystemClock.elapsedRealtime()) stopAlerts();
                        else done.accept(result);
                    }
                }
            });
        } catch (RejectedExecutionException busy) { done.accept(null); }
    }

    private void notifyFeed(Session ticket, String path, JSONObject data, int status) {
        if (watch == null || active != ticket || ticket.favoritesKey == null || ticket.changing) return;
        if (ALARMS.equals(path) && status == 200 && data != null && data.optJSONArray("events") != null)
            watch.accept(ticket.favoritesKey, data.optJSONArray("events"));
        else if (ALARMS.equals(path) || TELEMETRY.equals(path) || ORDERS.equals(path) || PLANS.equals(path))
            watch.feed(ticket.favoritesKey, path, data, status);
    }

    // A new identity invalidates older requests even when returning to the same host and port.
    // Accept field updates only against the last server-issued directory revision.
    // Consume it before dispatch, including when the write receipt is lost.
    private static final class FieldAccess {
        final Set<String> meters = new HashSet<>();
        final Map<String, Long> reads = new HashMap<>();
        final Map<String, Long> versions = new HashMap<>();
        final Map<String, Set<Long>> tasks = new HashMap<>();

        void clear() { meters.clear(); reads.clear(); versions.clear(); tasks.clear(); }
        void begin(String path, long id) {
            reads.put(path, id);
            versions.remove(path);
            tasks.remove(path);
            if (METER_BOOK.equals(path)) meters.clear();
        }
        void accept(String path, long id, JSONObject data) throws JSONException {
            if (!reads.remove(path, id)) return;
            if (METER_BOOK.equals(path)) {
                if (!"@current-station".equals(data.opt("siteId"))) return;
                JSONArray list = data.getJSONArray("meters");
                for (int i=0; i<list.length(); i++) meters.add(list.getJSONObject(i).getString("id"));
            } else {
                if (!path.equals(DEVICE_CARE + data.optString("device")) || !Boolean.TRUE.equals(data.opt("canManage"))) return;
                JSONArray list = data.getJSONArray("items");
                Set<Long> open = new HashSet<>();
                for (int i=0; i<list.length(); i++) {
                    JSONObject task = list.getJSONObject(i);
                    if (Boolean.FALSE.equals(task.opt("closed")) && ("service".equals(task.opt("kind"))
                            || "test".equals(task.opt("kind")))) open.add(task.getLong("id"));
                }
                tasks.put(path, open);
            }
            versions.put(path, natural(data,"revision",Integer.MAX_VALUE));
        }
        private static long natural(JSONObject data, String key, long max) throws JSONException {
            Object raw = data.get(key);
            if (!(raw instanceof Integer || raw instanceof Long)) throw new IllegalArgumentException();
            long n = ((Number)raw).longValue();
            if (n < 0 || n > max) throw new IllegalArgumentException();
            return n;
        }
        private static void measurement(JSONObject body, String key) throws JSONException {
            Object n = body.get(key);
            if (!(n instanceof Number) || !(Math.abs(((Number)n).doubleValue()) <= 1e12)) throw new IllegalArgumentException();
        }
        boolean consume(String path, JSONObject body) throws JSONException {
            boolean meter = METER_ENTRY.equals(path);
            String source = meter ? METER_BOOK : path;
            long version = natural(body,"revision",Integer.MAX_VALUE);
            if (!Long.valueOf(version).equals(versions.get(source))) return false;
            if (meter) {
                boolean change = body.has("replacement");
                if (!meters.contains(body.opt("meterId")) || !"@current-station".equals(body.opt("siteId"))
                        || body.length()!=(change?8:7) || !(body.opt("confirmed") instanceof Boolean)
                        || positiveInteger(body,"at",8640000000000000L)%60000!=0) throw new IllegalArgumentException();
                natural(body,"bottom",9999999999999L);
                textField(body,"note",200,change);
                if (change) {
                    JSONObject replacement = body.getJSONObject("replacement");
                    if (replacement.length()!=3) throw new IllegalArgumentException();
                    natural(replacement,"closing",9999999999999L);
                    positiveInteger(replacement,"multiplier",10000000);
                    textField(replacement,"serial",32,true);
                }
            } else {
                Set<Long> open = tasks.get(source);
                if (open==null || !open.contains(positiveInteger(body,"parent",1999))) return false;
                textField(body,"note",600,true);
                if ("reading".equals(body.opt("kind")) && body.length()==5) {
                    natural(body,"current",1000000000000L);
                } else if ("complete".equals(body.opt("kind")) && (body.length()==5 || body.length()==9)) {
                    if (!"pass".equals(body.opt("result")) && !"fail".equals(body.opt("result"))) throw new IllegalArgumentException();
                    if (body.length()==9) {
                        measurement(body,"before");
                        measurement(body,"after");
                        textField(body,"measure",40,true);
                        textField(body,"unit",16,true);
                    }
                } else throw new IllegalArgumentException();
            }
            versions.remove(source);
            return true;
        }
    }

    private static final class Session {
        final String origin;
        final String cookie;
        final String csrf;
        final long expires;
        boolean changing;
        boolean verified;
        long loginId;
        boolean localAccount;
        final Set<String> otherSessions = new HashSet<>();
        String favoritesKey;
        Set<String> visiblePoints;
        boolean simulation;
        boolean manageAlarms;
        boolean viewOrders, manageOrders, viewAlarms;
        boolean viewInspections, manageInspections, viewEnergy, viewCollection, viewMonitor, viewAnalysis;
        final Set<String> modelClips = new HashSet<>();
        volatile InspectionAccess inspections = new InspectionAccess();
        final Set<String> orderDevices = new HashSet<>();
        final Map<String, Long> revisions = new HashMap<>();
        boolean model;
        boolean viewDevices, controlDevices;
        long pendingId = -1;
        final Set<String> alarmIds = new HashSet<>();
        final Set<String> pointAlarmIds = new HashSet<>();
        final Set<String> archivedAlarmIds = new HashSet<>();
        boolean viewDirectory, recordMeter;
        final FieldAccess fields = new FieldAccess();
        final Set<String> calculatedIds = new HashSet<>();
        long calculatedRequest = -1;
        long directoryRequest = -1;

        Session(String origin) {
            this(origin, null, null, Long.MAX_VALUE);
        }

        Session(String origin, String cookie, String csrf, long expires) {
            this.origin = origin;
            this.cookie = cookie;
            this.csrf = csrf;
            this.expires = expires;
        }
    }

    StationBridge(boolean debug, String version, Consumer<String> deliver, SharedPreferences preferences,
                  Consumer<Boolean> scan) {
        this.debug = debug;
        this.appHeader = version != null && version.matches("[0-9]{1,9}([.][0-9]{1,9}){2}")
                ? "android/" + version : null;
        this.deliver = deliver;
        this.preferences = preferences;
        this.scan = scan;
        workers.allowCoreThreadTimeOut(true);
    }

    @JavascriptInterface
    public boolean isDebugBuild() {
        return debug;
    }

    synchronized boolean deviceScanning() {
        return !closed && active != null && active.verified;
    }

    @JavascriptInterface
    public void scanSite() {
        if (!closed) scan.accept(false);
    }

    @JavascriptInterface
    public void scanSiteImage() {
        if (!closed) scan.accept(true);
    }

    private static String stationRecord(String address, String name, boolean debug) throws JSONException {
        if (address == null || name == null || name.length() > 80 || name.trim().isEmpty()
                || !name.matches("[^\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]+")) throw new IllegalArgumentException();
        return new JSONObject().put("origin", origin(address, debug)).put("name", name.trim()).toString();
    }

    @JavascriptInterface
    public synchronized String savedStation() {
        if (closed) return "";
        try {
            String record = preferences.getString("station", null);
            if (record == null) return "";
            JSONObject site = new JSONObject(record);
            return stationRecord(site.getString("origin"), site.getString("name"), debug);
        } catch (IllegalArgumentException | JSONException | ClassCastException invalid) {
            return "";
        }
    }

    @JavascriptInterface
    public synchronized boolean saveStation(String address, String name) {
        if (closed || active == null || !active.verified || active.changing
                || active.expires <= SystemClock.elapsedRealtime() || address == null) return false;
        try {
            if (DEMO_ORIGIN.equals(active.origin) || !active.origin.equals(origin(address, debug))) return false;
            String record = stationRecord(active.origin, name, debug);
            JSONArray old = new JSONArray(savedSites()), sites = new JSONArray().put(new JSONObject(record));
            for (int i = 0; i < old.length() && sites.length() < 24; i++) {
                JSONObject item = old.getJSONObject(i);
                if (!active.origin.equals(item.getString("origin"))) sites.put(item);
            }
            return preferences.edit().putString("station", record).putString("sites", sites.toString()).commit();
        } catch (IllegalArgumentException | JSONException invalid) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean forgetStation() {
        active = null;
        stopAlerts();
        return !closed && preferences.edit().clear().commit();
    }

    // The server supplies the account ID. Neither the account nor credentials go into preferences.
    private static String favoritesKey(String origin, JSONObject session) {
        String owner = "demo";
        if (!"demo".equals(session.optString("mode"))) {
            JSONObject user = session.optJSONObject("user");
            if (!"authenticated".equals(session.optString("mode")) || user == null
                    || !user.optBoolean("enabled", true) || user.optBoolean("mustChangePassword", false)
                    || !(user.opt("username") instanceof String) || user.optString("username").trim().isEmpty()
                    || !(user.opt("id") instanceof String) || user.optString("id").trim().isEmpty()) return null;
            owner = "user:" + user.optString("id");
        }
        try {
            byte[] key = (origin + "\n" + owner).getBytes(StandardCharsets.UTF_8);
            return "favorites." + Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(key));
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private static Set<String> visiblePoints(JSONArray points) {
        Set<String> ids = new HashSet<>();
        if (points == null) return null;
        for (int i = 0; i < points.length(); i++) {
            JSONObject point = points.optJSONObject(i);
            if (point != null && point.opt("id") instanceof String) ids.add(point.optString("id"));
        }
        return ids;
    }

    private boolean canUseFavorites() {
        return !closed && active != null && active.verified && !active.changing
                && active.expires > SystemClock.elapsedRealtime()
                && active.favoritesKey != null && active.visiblePoints != null;
    }

    // Keep saved order. Suppress points no longer visible, but reject invalid writes atomically.
    private JSONArray favoriteIds(String input, boolean writing) throws JSONException {
        if (input == null || input.length() > 1024) throw new JSONException("favorites");
        JSONArray ids = new JSONArray(input);
        if (ids.length() > MAX_FAVORITES) throw new JSONException("favorites");
        Set<String> result = new LinkedHashSet<>();
        for (int i = 0; i < ids.length(); i++) {
            Object id = ids.get(i);
            if (id instanceof String && active.visiblePoints.contains(id)
                    && allowed("GET", "/api/history?point=" + id + "&hours=1")) result.add((String) id);
        }
        if (writing && result.size() != ids.length()) throw new JSONException("point");
        return new JSONArray(result);
    }

    @JavascriptInterface
    public synchronized String favorites() {
        if (!canUseFavorites()) return "[]";
        try {
            return favoriteIds(preferences.getString(active.favoritesKey, "[]"), false).toString();
        } catch (JSONException | ClassCastException invalid) {
            return "[]";
        }
    }

    @JavascriptInterface
    public synchronized boolean setFavorites(String input) {
        if (!canUseFavorites()) return false;
        try {
            JSONArray ids = favoriteIds(input, true);
            SharedPreferences.Editor editor = preferences.edit();
            if (ids.length() == 0) editor.remove(active.favoritesKey);
            else editor.putString(active.favoritesKey, ids.toString());
            return editor.commit();
        } catch (JSONException invalid) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized void clearSession() {
        active = null;
        stopAlerts();
    }

    synchronized void close() {
        closed = true;
        active = null;
        stopAlerts();
        workers.shutdownNow();
    }

    // Local previews may use the same operator role as the Web client, on these hosts only.
    private boolean preview(Session s) {
        return debug && s.cookie == null && s.simulation
                && s.origin.matches("http://(?:127[.]0[.]0[.]1|localhost|10[.]0[.]2[.]2):[0-9]+");
    }

    private static boolean currentStation(JSONObject user) {
        if (user.optBoolean("administrator") || !user.has("siteScope") || "all".equals(user.opt("siteScope"))) return true;
        JSONArray sites = user.optJSONArray("siteScope");
        if (sites != null) {
            for (int i = 0; i < sites.length(); i++)
                if ("@current-station".equals(sites.optString(i))) return true;
        }
        return false;
    }

    private boolean mayAct(Session s, String path, JSONObject body) {
        if (!s.verified || s.favoritesKey == null || s.changing || s.pendingId >= 0) return false;
        if (METER_ENTRY.equals(path)) return s.localAccount && s.recordMeter && s.viewAnalysis && body != null;
        if (path.startsWith(DEVICE_CARE)) return s.viewCollection && s.viewDirectory && body != null;
        if (DEVICES.equals(path)) {
            if (!s.localAccount || body == null || body.length() != 1 || s.otherSessions.isEmpty()) return false;
            return Boolean.TRUE.equals(body.opt("others")) || s.otherSessions.contains(body.opt("id"));
        }
        if (switchRoute(path)) {
            return body != null && s.visiblePoints != null && s.visiblePoints.contains(body.optString("pointId"))
                    && (s.controlDevices || preview(s)) && (!SECURITY.equals(path) || s.csrf != null);
        }
        if (inspectionWrite(path)) {
            return body != null && (s.manageInspections || preview(s)) && s.inspections.mayWrite(path, body);
        }
        if (orderWrite(path)) {
            if (body == null || !(s.manageOrders || preview(s))) return false;
            if (ORDER_COSTS.equals(path) && ("issue".equals(body.opt("kind")) || "return".equals(body.opt("kind")))
                    && (!s.viewDirectory || !s.viewCollection)) return false;
            if (!ORDERS.equals(path)) return s.revisions.containsKey(body.optString("id"));
            if (body.has("alarmId")) return s.viewAlarms && s.alarmIds.contains(body.optString("alarmId"));
            if (body.has("device")) return s.orderDevices.contains(body.optString("device"));
            return s.viewInspections && s.inspections.abnormal(body.optString("inspectionRecordId"));
        }
        return alarmWrite(path) && (s.manageAlarms || preview(s)) && body != null
                && s.alarmIds.contains(body.optString("id"));
    }

    @JavascriptInterface
    public synchronized void request(String input) {
        if (closed || input == null || input.length() > 360000) return;
        long id = -1;
        try {
            JSONObject req = new JSONObject(input);
            Object number = req.get("id");
            if (!(number instanceof Number)) return;
            id = ((Number) number).longValue();
            if (id < 0 || id > 9007199254740991L || ((Number) number).doubleValue() != id) return;
            String path = req.getString("path");
            String method = req.getString("method");
            if (!allowed(method, path) || (input.length() > 16384 && !ORDER_PHOTOS.equals(path)
                    && !VISIT_PHOTOS.equals(path))) throw new IllegalArgumentException();
            String origin = origin(req.getString("origin"), debug);
            JSONObject body = req.optJSONObject("body");
            if (!credentialsAllowed(origin, path, body == null ? null : body.opt("username"))) {
                reply(id, 403, error("演示服务器仅允许使用演示账号登录。"));
                return;
            }
            if (active == null || !origin.equals(active.origin) || active.expires <= SystemClock.elapsedRealtime()) {
                stopAlerts();
                active = new Session(origin);
            }
            Session previous = active;
            boolean logout = LOGOUT.equals(path);
            if (previous.changing && !logout) {
                fail(id, "正在更新登录状态，请稍后重试。");
                return;
            }
            if (PASSWORD.equals(path) && previous.csrf == null) {
                reply(id, 401, error("请先登录。"));
                return;
            }
            if (switchRoute(path) && !(debug && previous.verified && previous.model &&
                    origin.matches("http://(?:127[.]0[.]0[.]1|localhost):[0-9]+") &&
                    (previous.viewDevices || preview(previous)))) {
                reply(id, 403, error("本站未开放本机开关操作。"));
                return;
            }
            boolean orderPost = orderWrite(path) && "POST".equals(method);
            boolean planPost = inspectionWrite(path) && "POST".equals(method);
            boolean signedIn = previous.verified && previous.favoritesKey != null;
            if (DEVICES.equals(path) && (!signedIn || !previous.localAccount)) {
                reply(id, previous.cookie == null && !signedIn ? 401 : 403, error("仅支持已登录的本站账号。"));
                return;
            }
            boolean field = fieldRoute(path);
            boolean fieldPost = field && "POST".equals(method);
            if (field) {
                boolean visit = path.startsWith(VISIT_PHOTOS);
                boolean view = visit ? previous.viewInspections : previous.viewOrders;
                boolean manage = visit ? previous.manageInspections : previous.manageOrders;
                if (!signedIn || !view || (fieldPost && (!manage && !preview(previous)
                        || previous.pendingId >= 0 || (HANDOVERS.equals(path) && previous.csrf == null)))) {
                    reply(id, 403, error("请核对当前账号权限和连接状态。"));
                    return;
                }
            }
            if (inspectionRoute(path) && !(signedIn && previous.viewInspections)) {
                reply(id, 403, error("当前账号无权查看本站巡检。"));
                return;
            }
            if (observationRoute(path)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                if (!canMonitor(previous)) {
                    reply(id, 403, error("当前账号无权查看本站监测画面。"));
                    return;
                }
            }
            if (EDGE_COLLECTION.equals(path)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                if (!signedIn || previous.visiblePoints == null || !(previous.viewCollection || preview(previous))) {
                    reply(id, 403, error("当前账号无权读取现场队列。"));
                    return;
                }
            }
            boolean historyRead = path.startsWith(ENERGY) || path.startsWith(QUALITY) || path.startsWith(STATISTICS)
                    || (path.startsWith("/api/history?") && (path.contains("&hours=168")
                    || path.contains("&end=")));
            if (historyRead && !(signedIn && previous.viewEnergy)) {
                reply(id, 403, error("当前账号无权查看本站历史数据。"));
                return;
            }
            if (path.startsWith(ORDERS) && !(signedIn && previous.viewOrders)) {
                reply(id, 403, error("当前账号无权查看本站工单。"));
                return;
            }
            boolean devicePost = DEVICES.equals(path) && "POST".equals(method);
            boolean fieldUpdate = METER_ENTRY.equals(path) || (path.startsWith(DEVICE_CARE) && "POST".equals(method));
            boolean operation = fieldUpdate || devicePost || alarmWrite(path) || orderPost || planPost || (switchRoute(path) && "POST".equals(method));
            if (operation && !mayAct(previous, path, body)) {
                reply(id, 403, error("请核对操作权限和最新记录，或等待当前请求完成。"));
                return;
            }
            if (path.startsWith(DETAIL) && !previous.alarmIds.contains(path.substring(DETAIL.length()))) {
                reply(id, 403, error("请刷新告警列表。"));
                return;
            }
            if (path.startsWith(FEEDERS) || path.startsWith(CIRCUIT)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                String prefix = path.startsWith(CIRCUIT) ? path.substring(CIRCUIT.length(), path.indexOf('&')) + "." : "";
                if (!signedIn || !previous.viewAlarms || !previous.viewAnalysis || previous.visiblePoints == null
                        || previous.visiblePoints.stream().noneMatch(point -> point.startsWith(prefix))) {
                    reply(id, 403, error("请核对告警、分析权限及本站回路。"));
                    return;
                }
            }
            if (path.startsWith(CAPTURE) || path.startsWith(CAPTURES)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                String alarm = path.startsWith(CAPTURE) ? path.substring(CAPTURE.length()) : null;
                if (!signedIn || !previous.viewAnalysis || !previous.viewAlarms || (alarm != null
                        && !previous.pointAlarmIds.contains(alarm) && !previous.archivedAlarmIds.contains(alarm))) {
                    reply(id, 403, error("请核对告警与分析权限，刷新本站告警列表。"));
                    return;
                }
                if (alarm == null) previous.directoryRequest = id;
            }
            if (FLEET.equals(path) || PROJECTS.equals(path)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                if (!signedIn || !previous.viewAnalysis || !previous.viewCollection || previous.visiblePoints==null) {
                    reply(id,403,error("请核对本站分析权限。"));
                    return;
                }
            }
            if (METER_BOOK.equals(path) || SPARES.equals(path) || TARIFFS.equals(path) || path.startsWith(BILL_YEAR)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                boolean permitted = SPARES.equals(path) ? previous.viewDirectory : previous.viewAnalysis;
                if (path.startsWith(BILL_YEAR)) {
                    String point = path.substring(BILL_YEAR.length(), path.indexOf('&'));
                    permitted &= previous.visiblePoints != null && previous.visiblePoints.contains(point);
                }
                if (!signedIn || previous.csrf == null || !permitted) {
                    reply(id, 403, error("请核对本站账号权限及可见测点。"));
                    return;
                }
            }
            if (ASSETS.equals(path) && !(signedIn && previous.viewDirectory)) {
                reply(id, 403, error("无权查看本站设备档案。"));
                return;
            }
            if (path.startsWith(DEVICE_CARE)) {
                if (!fieldUpdate && !req.isNull("body")) throw new IllegalArgumentException();
                String prefix = path.substring(DEVICE_CARE.length()) + ".";
                if (!signedIn || !previous.viewDirectory || previous.visiblePoints == null ||
                        previous.visiblePoints.stream().noneMatch(point -> point.startsWith(prefix))) {
                    reply(id, 403, error("请核对设备查看权限与本站测点。"));
                    return;
                }
            }
            if (path.startsWith(CALCULATED)) {
                if (!req.isNull("body")) throw new IllegalArgumentException();
                boolean list = CALCULATED.equals(path);
                if (!signedIn || !previous.viewDirectory || (!list && (!previous.viewAnalysis ||
                        !previous.calculatedIds.contains(path.substring(CALCULATED_DETAIL.length()))))) {
                    reply(id, 403, error("请核对测点与分析权限，刷新本站虚拟测点。"));
                    return;
                }
                if (list) previous.calculatedRequest = id;
            }
            if (!fieldUpdate && (METER_BOOK.equals(path) || path.startsWith(DEVICE_CARE)))
                previous.fields.begin(path,id);
            byte[] payload;
            if (fieldUpdate) {
                if (!previous.fields.consume(path,body)) {
                    reply(id,409,error("请刷新后核对台账和版本。"));
                    return;
                }
                if (path.startsWith(DEVICE_CARE)) previous.fields.begin(path,id);
                payload = body.toString().getBytes(StandardCharsets.UTF_8);
            } else if (DEVICES.equals(path)) {
                if (!devicePost && !req.isNull("body")) throw new IllegalArgumentException();
                previous.otherSessions.clear();
                payload = devicePost ? body.toString().getBytes(StandardCharsets.UTF_8) : null;
            } else if (fieldPost) {
                validateField(path, body);
                payload = body.toString().getBytes(StandardCharsets.UTF_8);
            } else if (orderPost || planPost) {
                if (planPost) validateInspection(path, body);
                else validateOrder(path, body);
                if (planPost && !previous.inspections.current(body)) {
                    reply(id, 409, error("巡检计划已更新，请刷新后核对。"));
                    return;
                }
                if (orderPost && !ORDERS.equals(path) && previous.revisions.get(body.getString("id")) != body.getLong("revision")) {
                    reply(id, 409, error("工单已更新，请刷新后核对。"));
                    return;
                }
                payload = body.toString().getBytes(StandardCharsets.UTF_8);
            } else payload = payload(path, req);
            if (operation || fieldPost) previous.pendingId = id;
            else if (payload != null) {
                stopAlerts();
                // Invalidate outstanding reads before sending a mutation. Logout clears even offline.
                active = logout ? new Session(origin)
                        : new Session(origin, previous.cookie, previous.csrf, previous.expires);
                active.changing = true;
            }
            Session ticket = active;
            long requestId = id;
            long until = Math.min(previous.expires, SystemClock.elapsedRealtime() + DEADLINE_MS);
            boolean transfer = orderPost && body.has("inspectionRecordId");
            String reference = (planPost || transfer) ? body.optString(transfer ? "inspectionRecordId" : "id", null) : null;
            InspectionAccess access = inspectionRoute(path) || transfer ? ticket.inspections : null;
            try {
                workers.execute(() -> exchange(requestId, ticket, previous, path, payload, until, access, reference));
            } catch (RejectedExecutionException busy) {
                if (operation || fieldPost) ticket.pendingId = -1;
                else ticket.changing = false;
                if (payload != null) Arrays.fill(payload, (byte) 0);
                fail(id, "请求过多，请稍后重试。");
            }
        } catch (IllegalArgumentException | JSONException badInput) {
            if (id >= 0) fail(id, "请检查站点地址、请求路径和参数。");
        }
    }

    private static void validateField(String path, JSONObject body) throws JSONException {
        if (body == null) throw new IllegalArgumentException();
        if (HANDOVERS.equals(path)) {
            if (body.has("id")) {
                if (body.length() != 2 || !textField(body,"id",18,true).matches("HB-[0-9]{1,15}"))
                    throw new IllegalArgumentException();
                textField(body,"receipt",300,true);
            } else {
                if (body.length() != 5 || !textField(body,"requestId",48,true).matches("[A-Za-z0-9-]{12,48}"))
                    throw new IllegalArgumentException();
                textField(body,"recipient",40,true);
                textField(body,"note",1000,true);
                textField(body,"shift",4,true);
                JSONArray ids = body.getJSONArray("items");
                if (ids.length() > 40) throw new IllegalArgumentException();
                for (int i = 0; i < ids.length(); i++)
                    if (!ORDER_ID.matcher(ids.getString(i)).matches()) throw new IllegalArgumentException();
            }
        } else {
            boolean visit = VISIT_PHOTOS.equals(path);
            if (body.length() != 3 || !(visit ? RECORD_ID : ORDER_ID).matcher(textField(body,"id",18,true)).matches()
                    || !textField(body,"stage",8,true).matches(visit ? "巡检" : "现场|维修前|维修后"))
                throw new IllegalArgumentException();
            String image = body.getString("image");
            if (image.length() > 349528 || !image.startsWith("/9j/")) throw new IllegalArgumentException();
        }
    }

    private static String textField(JSONObject body, String key, int limit, boolean required) throws JSONException {
        Object raw = body.get(key);
        if (!(raw instanceof String)) throw new IllegalArgumentException();
        String value = (String) raw;
        if (value.codePointCount(0, value.length()) > limit
                || (required && value.matches("[\\s\\p{Z}]*"))) throw new IllegalArgumentException();
        return value;
    }

    private static long positiveInteger(JSONObject body, String key, long max) throws JSONException {
        Object raw = body.get(key);
        if (!(raw instanceof Integer || raw instanceof Long) || body.getLong(key) <= 0 || body.getLong(key) > max)
            throw new IllegalArgumentException();
        return body.getLong(key);
    }

    static long revision(JSONObject item) throws JSONException {
        return positiveInteger(item, "revision", 9007199254740991L);
    }

    private static void validateSignature(JSONArray strokes) throws JSONException {
        if (strokes.length() < 1 || strokes.length() > 48) throw new IllegalArgumentException();
        int count = 0;
        for (int i = 0; i < strokes.length(); i++) {
            JSONArray xy = strokes.getJSONArray(i);
            count += xy.length() / 2;
            if (xy.length() < 4 || xy.length() % 2 != 0 || count > 1024) throw new IllegalArgumentException();
            boolean moved = false;
            for (int j = 0; j < xy.length(); j++) {
                Object value = xy.get(j);
                if (!(value instanceof Integer || value instanceof Long)) throw new IllegalArgumentException();
                long n = ((Number) value).longValue();
                if (n < 0 || n >= (j % 2 == 0 ? 768 : 256)) throw new IllegalArgumentException();
                if (n != xy.getLong(j % 2)) moved = true;
            }
            if (!moved) throw new IllegalArgumentException();
        }
    }

    private static void validateInspection(String path, JSONObject body) throws JSONException {
        if (!PLANS.equals(path) || body.has("id")) {
            if (!PLAN_ID.matcher(textField(body, "id", 18, true)).matches()) throw new IllegalArgumentException();
            revision(body);
        }
        int fields;
        if (PLANS.equals(path)) {
            fields = body.has("id") ? 7 : 5;
            textField(body, "device", 100, true);
            textField(body, "name", 100, true);
            textField(body, "checklist", 1000, true);
            positiveInteger(body, "intervalDays", 365);
            positiveInteger(body, "nextDue", 253370764800000L);
        } else if (PLAN_STATUS.equals(path)) {
            fields = 3;
            if (!(body.get("active") instanceof Boolean)) throw new IllegalArgumentException();
        } else {
            String result = textField(body, "result", 8, true);
            boolean abnormal = "abnormal".equals(result);
            if (!abnormal && !"normal".equals(result)) throw new IllegalArgumentException();
            if (abnormal || body.has("note")) textField(body, "note", 1000, abnormal);
            fields = body.has("note") ? 4 : 3;
            if (body.has("signature")) {
                validateSignature(body.getJSONArray("signature"));
                fields++;
            }
        }
        if (body.length() != fields) throw new IllegalArgumentException();
    }

    private static void costId(JSONObject body, String key) throws JSONException {
        if (!textField(body, key, 32, true).matches("[0-9a-f]{32}")) throw new IllegalArgumentException();
    }

    private static void unitCost(JSONObject body, String key) throws JSONException {
        if (!Integer.valueOf(0).equals(body.opt(key))) positiveInteger(body, key, 99_999_999_999L);
    }

    private static void validateCost(JSONObject body) throws JSONException {
        String kind = textField(body, "kind", 7, true);
        textField(body, "note", 120, "other".equals(kind) || "reverse".equals(kind));
        costId(body, "entryId");
        int fields = 5;
        switch (kind) {
            case "labor":
                positiveInteger(body, "minutes", 60_000);
                unitCost(body, "hourlyFen");
                fields += 2;
                break;
            case "issue":
                costId(body, "partId");
                positiveInteger(body, "partRevision", Integer.MAX_VALUE);
                positiveInteger(body, "quantity", Integer.MAX_VALUE);
                unitCost(body, "unitPriceFen");
                fields += 4;
                break;
            case "return":
                costId(body, "originalId");
                positiveInteger(body, "quantity", Integer.MAX_VALUE);
                fields += 2;
                break;
            case "other":
                positiveInteger(body, "amountFen", 99_999_999_999L);
                fields++;
                break;
            case "reverse":
                costId(body, "originalId");
                fields++;
                break;
            default: throw new IllegalArgumentException();
        }
        if (body.length() != fields) throw new IllegalArgumentException();
    }

    private static void validateOrder(String path, JSONObject body) throws JSONException {
        boolean create = ORDERS.equals(path);
        if (!create) {
            if (!ORDER_ID.matcher(textField(body, "id", 18, true)).matches()) throw new IllegalArgumentException();
            revision(body);
        }
        if (ORDER_COSTS.equals(path)) {
            validateCost(body);
            return;
        }
        if (create || ASSIGNMENT.equals(path)) {
            if (!create || body.has("assignee")) textField(body, "assignee", 60, false);
            if ((!create || body.has("priority"))
                    && !textField(body, "priority", 6, true).matches("low|normal|high|urgent"))
                throw new IllegalArgumentException();
        }
        int fields;
        if (create) {
            fields = 3 + (body.has("assignee") ? 1 : 0) + (body.has("priority") ? 1 : 0);
            textField(body, "title", 100, true);
            textField(body, "description", 1000, true);
            if (body.has("alarmId")) {
                if (!ALARM_ID.matcher(textField(body, "alarmId", 26, true)).matches()) throw new IllegalArgumentException();
            } else if (body.has("inspectionRecordId")) {
                if (!RECORD_ID.matcher(textField(body, "inspectionRecordId", 18, true)).matches())
                    throw new IllegalArgumentException();
            } else textField(body, "device", 100, true);
        } else if (ASSIGNMENT.equals(path)) {
            fields = 4;
        } else if (STATUS.equals(path)) {
            String status = textField(body, "status", 11, true);
            fields = 3;
            if ("completed".equals(status)) {
                fields++;
                textField(body, "completion", 1000, true);
            } else if (!"in_progress".equals(status)) throw new IllegalArgumentException();
        } else {
            fields = 3;
            textField(body, "message", 1000, true);
        }
        if (body.length() != fields) throw new IllegalArgumentException();
    }

    // Session-local only. An older concurrent list response must not roll back a saved revision.
    private static void rememberOrder(Session session, JSONObject order) throws JSONException {
        String code = textField(order, "id", 18, true);
        if (!ORDER_ID.matcher(code).matches()) throw new JSONException("order");
        session.revisions.merge(code, revision(order), Math::max);
    }

    private static byte[] payload(String path, JSONObject req) throws JSONException {
        boolean empty = req.isNull("body");
        JSONObject body = empty ? new JSONObject() : req.getJSONObject("body");
        if (LOGIN.equals(path) || PASSWORD.equals(path)) {
            String first = LOGIN.equals(path) ? "username" : "currentPassword";
            String second = LOGIN.equals(path) ? "password" : "newPassword";
            if (body.length() != 2 || !(body.get(first) instanceof String)
                    || !(body.get(second) instanceof String)) throw new IllegalArgumentException();
        } else if (switchRoute(path) && "POST".equals(req.getString("method"))) {
            SwitchRequest.validate(path, body);
        } else if (alarmWrite(path)) {
            boolean note = NOTE.equals(path);
            if (body.length() != (note ? 2 : 1) || !(body.get("id") instanceof String)
                    || !ALARM_ID.matcher(body.getString("id")).matches()
                    || (note && (!(body.get("message") instanceof String)
                    || body.getString("message").trim().isEmpty()
                    || body.getString("message").length() > 1000))) throw new IllegalArgumentException();
        } else if (body.length() != 0) {
            throw new IllegalArgumentException();
        } else if (!LOGOUT.equals(path)) {
            return null;
        }
        return body.toString().getBytes(StandardCharsets.UTF_8);
    }

    // Share only the installed release. Android's default User-Agent can include device and build details.
    private boolean canMonitor(Session s) {
        return s.verified && !s.changing && s.favoritesKey != null && s.visiblePoints != null
                && (s.viewMonitor && s.cookie != null || preview(s));
    }

    // Only the WebView's local asset handler can call this method. A model ID comes
    // from the active camera list, never from a supplied URL or a field JPEG.
    private synchronized boolean canLoadClip(Session ticket, String camera) {
        return !closed && ticket != null && active == ticket && canMonitor(ticket)
                && SystemClock.elapsedRealtime() < ticket.expires && ticket.modelClips.contains(camera);
    }

    byte[] patrolClip(String camera) {
        Session ticket = active;
        if (camera == null || !MODEL_CLIP.matcher(camera).matches() || !canLoadClip(ticket, camera)) return null;
        HttpURLConnection conn = null;
        try {
            long until = Math.min(ticket.expires, SystemClock.elapsedRealtime() + 12000);
            conn = stationConnection(ticket.origin, "/patrol/" + camera + ".mp4");
            conn.setRequestProperty("Accept", "video/mp4");
            conn.setConnectTimeout(Math.min(4000, remaining(until)));
            conn.setReadTimeout(Math.min(6000, remaining(until)));
            if (conn.getResponseCode() != 200 || conn.getContentLength() > MAX_RESPONSE
                    || !"video/mp4".equalsIgnoreCase(conn.getContentType())) return null;
            try (InputStream stream = conn.getInputStream()) {
                byte[] bytes = readBytes(stream, until).toByteArray();
                if (bytes.length < 12 || bytes[4] != 'f' || bytes[5] != 't' || bytes[6] != 'y'
                        || bytes[7] != 'p' || !canLoadClip(ticket, camera)) return null;
                return bytes;
            }
        } catch (IOException unavailable) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static void rememberClips(Session ticket, JSONObject data, int status) {
        ticket.modelClips.clear();
        if (status != 200 || !"simulation".equals(data.optString("mode"))) return;
        JSONArray cameras = data.optJSONArray("cameras");
        if (cameras == null || cameras.length() > 64) return;
        for (int i = 0; i < cameras.length(); i++) {
            JSONObject camera = cameras.optJSONObject(i);
            if (camera == null || !"model".equals(camera.optString("source"))) continue;
            String id = camera.optString("id");
            if (id != null && MODEL_CLIP.matcher(id).matches()) ticket.modelClips.add(id);
        }
    }

    private HttpURLConnection stationConnection(String origin, String path) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(origin + path).openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setUseCaches(false);
        conn.setRequestProperty("Origin", origin);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("Cache-Control", "no-store");
        conn.setRequestProperty("User-Agent", "Huineng-Android");
        if (appHeader != null) conn.setRequestProperty("X-Huineng-App", appHeader);
        return conn;
    }

    private void exchange(long id, Session ticket, Session previous, String path,
                          byte[] payload, long until, InspectionAccess access, String reference) {
        HttpURLConnection conn = null;
        boolean answered = false;
        String failure = "无法连接站点，请检查地址和网络。";
        try {
            // A queued logout revokes only its captured token, even if the user switched sites.
            boolean logout = LOGOUT.equals(path);
            boolean identity = SESSION.equals(path) || LOGIN.equals(path) || PASSWORD.equals(path);
            if (!logout && (active != ticket || (access != null && access != ticket.inspections))) {
                fail(id, "站点或登录状态已变更。");
                return;
            }
            conn = stationConnection(ticket.origin, path);
            conn.setConnectTimeout(Math.min(6000, remaining(until)));
            conn.setReadTimeout(Math.min(8000, remaining(until)));
            conn.setRequestMethod(payload == null ? "GET" : "POST");
            if (switchRoute(path) || (EDGE_COLLECTION.equals(path) && preview(previous))
                    || (payload != null && preview(previous)
                    && (alarmWrite(path) || orderWrite(path) || inspectionWrite(path) || fieldRoute(path))))
                conn.setRequestProperty("X-Role", "operator");
            if (previous.cookie != null) conn.setRequestProperty("Cookie", previous.cookie);
            if (payload != null) {
                if (previous.csrf != null) conn.setRequestProperty("X-CSRF-Token", previous.csrf);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(payload.length);
                try (OutputStream output = conn.getOutputStream()) {
                    output.write(payload);
                }
            }
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) {
                fail(id, "站点发生跳转，请直接填写最终站点地址。");
                return;
            }
            boolean rejectedFeed = TELEMETRY.equals(path) && status >= 400 && status < 500;
            JSONObject data;
            // An empty or HTML error page must never turn a denial into an offline response.
            if (status == 401) {
                data = error(LOGIN.equals(path) ? "登录名或密码不正确。" : "会话已失效，请重新登录。");
            } else if ((path.startsWith(CAPTURE) || path.startsWith(CAPTURES)) && status == 404) {
                data = error("本站未提供现场留档。");
            } else if (path.startsWith(CALCULATED) && status == 404) {
                data = error("本站未提供该虚拟测点。");
            } else if (DEVICES.equals(path) && status != 200) {
                data = error("无法管理登录会话。");
            } else if (status == 403 && !switchRoute(path)) {
                data = error("当前账号无权访问该功能。");
            } else if (rejectedFeed) {
                data = error("站点未接受测点请求，请稍后重试。");
            } else {
                String type = conn.getContentType();
                if (type == null || !"application/json".equalsIgnoreCase(type.split(";", 2)[0].trim())) {
                    fail(id, "站点未返回客户平台数据，请核对地址。");
                    return;
                }
                try (InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                    if (stream == null) throw new IOException();
                    data = read(stream, until);
                }
            }
            Object csrf = data.remove("csrfToken");
            Session next = ticket;
            if (status == 200 && identity) {
                String mode = data.getString("mode");
                if (DEMO_ORIGIN.equals(ticket.origin)) {
                    if (SESSION.equals(path)) {
                        if (!"login".equals(mode) || data.optBoolean("canSetup")) throw new JSONException("demo login");
                    } else {
                        JSONObject user = data.getJSONObject("user");
                        if (!DEMO_USER.equals(user.opt("username")) || user.optBoolean("mustChangePassword"))
                            throw new JSONException("demo user");
                    }
                }
                if ("authenticated".equals(mode)) {
                    if (!(csrf instanceof String) || !validToken((String) csrf)) throw new JSONException("csrf");
                    next = authenticated(conn, previous, (String) csrf, SESSION.equals(path));
                } else if (SESSION.equals(path) && ("login".equals(mode) || "demo".equals(mode))) {
                    if (ticket.cookie != null) next = new Session(ticket.origin);
                } else {
                    throw new JSONException("mode");
                }
            }
            synchronized (this) {
                if (!logout && (active != ticket || (status != 401 && access != null && access != ticket.inspections))) {
                    fail(id, "站点或登录状态已变更。");
                    return;
                }
                if (!logout) {
                    if (status == 401) {
                        if (id < 0) {
                            backgroundUnauthorized(ticket);
                            answered = true;
                            return;
                        }
                        stopAlerts();
                        next = new Session(ticket.origin);
                    } else if (id < 0) {
                        notifyFeed(ticket, path, data, status);
                        answered = true;
                        return;
                    } else if (rejectedFeed) {
                        next.visiblePoints = null;
                        next.fields.clear();
                        next.calculatedIds.clear();
                        next.calculatedRequest = -1;
                        next.modelClips.clear();
                        next.simulation = next.model = false;
                    } else if (status == 200 && identity) {
                        if (next != ticket) stopAlerts();
                        next.verified = true;
                        next.loginId = id;
                        next.otherSessions.clear();
                        next.favoritesKey = favoritesKey(next.origin, data);
                        next.fields.clear();
                        next.recordMeter = false;
                        next.manageAlarms = next.manageOrders = next.manageInspections = false;
                        next.calculatedIds.clear();
                        next.calculatedRequest = -1;
                        next.viewDirectory = next.viewOrders = next.viewAlarms = next.viewInspections = next.viewEnergy = next.viewAnalysis =
                                "demo".equals(data.optString("mode"));
                        next.inspections = new InspectionAccess();
                        next.orderDevices.clear();
                        next.revisions.clear();
                        next.modelClips.clear();
                        next.viewMonitor = false;
                        next.simulation = next.model = next.viewDevices = next.controlDevices = false;
                        next.alarmIds.clear();
                        next.pointAlarmIds.clear();
                        next.archivedAlarmIds.clear();
                        next.directoryRequest = -1;
                        JSONObject user = data.optJSONObject("user");
                        next.localAccount = next.cookie != null && next.favoritesKey != null && user != null
                                && !user.optBoolean("sso");
                        next.viewCollection = next.localAccount && Boolean.TRUE.equals(user.opt("administrator"));
                        JSONArray permissions = user == null ? null : user.optJSONArray("permissions");
                        if (next.csrf != null && permissions != null) {
                            boolean here = currentStation(user);
                            for (int i = 0; i < permissions.length(); i++) {
                                String permission = permissions.optString(i);
                                if ("monitor.view".equals(permission)) next.viewMonitor = here;
                                if ("analysis.view".equals(permission)) next.viewAnalysis = here;
                                if ("devices.view".equals(permission)) next.viewDirectory = here;
                                if ("workorders.view".equals(permission)) next.viewOrders = here;
                                if ("inspections.view".equals(permission)) next.viewInspections = here;
                                if ("analysis.view".equals(permission) || "monitor.view".equals(permission)
                                        || "devices.view".equals(permission)) next.viewEnergy = here;
                                if ("alarms.view".equals(permission)) next.viewAlarms = true;
                                if (user.optBoolean("sso")) continue;
                                if ("analysis.readings".equals(permission)) next.recordMeter = here;
                                if ("workorders.manage".equals(permission)) next.manageOrders = true;
                                if ("inspections.manage".equals(permission)) next.manageInspections = true;
                                if ("alarms.manage".equals(permission)) next.manageAlarms = true;
                                if ("devices.view".equals(permission)) next.viewDevices = true;
                                if ("devices.control".equals(permission)) next.controlDevices = true;
                            }
                        }
                        next.visiblePoints = null;
                        if (watch != null) {
                            if (next.favoritesKey == null) stopAlerts();
                            else watch.session(next.favoritesKey, user, next.viewAlarms, next.viewOrders,
                                    next.viewInspections, next.expires);
                        }
                    } else if (status == 200 && (METER_BOOK.equals(path) || path.startsWith(DEVICE_CARE))) {
                        next.fields.accept(path,id,data);
                    } else if (CALCULATED.equals(path) && id == next.calculatedRequest) {
                        // Formula results never enter the physical point or control allow lists.
                        next.calculatedIds.clear();
                        JSONArray items = data.optJSONArray("items");
                        if (status == 200 && items != null && items.length() <= 64) {
                            for (int i = 0; i < items.length(); i++) {
                                JSONObject item = items.optJSONObject(i);
                                if (item != null && CALCULATED_ID.matcher(item.optString("id")).matches())
                                    next.calculatedIds.add(item.optString("id"));
                            }
                        }
                    } else if (path.startsWith(CAPTURES) && id == next.directoryRequest) {
                        // Only the current directory page is eligible for archive reads.
                        // Archive ids never enter alarmIds, which also permits operations.
                        next.archivedAlarmIds.clear();
                        JSONArray items = data.optJSONArray("items");
                        if (status == 200 && items != null && items.length() <= 30) {
                            for (int i = 0; i < items.length(); i++) {
                                JSONObject item = items.optJSONObject(i);
                                if (item != null && item.opt("pointId") instanceof String && !item.optString("pointId").isEmpty())
                                    next.archivedAlarmIds.add(item.optString("id"));
                            }
                        }
                    } else if (path.startsWith(CAMERAS) || path.startsWith(VISION)) {
                        rememberClips(next, data, status);
                    } else if (status == 200 && DEVICES.equals(path)) {
                        rememberSessions(next, data);
                    } else if (status == 200 && TELEMETRY.equals(path) && next.favoritesKey != null) {
                        next.visiblePoints = visiblePoints(data.optJSONArray("points"));
                        next.simulation = next.visiblePoints != null && "simulation".equals(data.optString("source"));
                        JSONObject link = data.optJSONObject("delivery");
                        next.model = next.simulation && link != null && "simulation".equals(link.optString("mode"))
                                && !link.optString("gatewayId").isEmpty()
                                && (link.optJSONArray("channels") == null || link.getJSONArray("channels").length() == 0);
                    } else if (fieldRoute(path)) {
                        // Attachments have no effect on work order or inspection revisions.
                    } else if (inspectionRoute(path)) {
                        if (status == 403 || status == 404 || status >= 500) {
                            next.inspections = new InspectionAccess();
                        } else if (status == 200 || status == 201) {
                            access.accept(path, payload != null, reference, data);
                        }
                    } else if (path.startsWith(ORDERS)) {
                        if (status == 403) {
                            next.orderDevices.clear();
                            next.revisions.clear();
                        } else if (status == 200 && ORDERS.equals(path) && payload == null) {
                            next.orderDevices.clear();
                            JSONArray orders = data.getJSONArray("orders");
                            JSONArray devices = data.getJSONArray("devices");
                            for (int i = 0; i < orders.length(); i++) rememberOrder(next, orders.getJSONObject(i));
                            for (int i = 0; i < devices.length(); i++) {
                                if (devices.get(i) instanceof String) next.orderDevices.add(devices.getString(i));
                            }
                        } else if (status == 200 || status == 201) {
                            if (access != null && !reference.equals(data.optString("inspectionRecordId")))
                                throw new JSONException("inspectionRecordId");
                            if (path.startsWith(ORDER_DETAIL) || path.startsWith(COST_DETAIL)) {
                                // The server returns zero-padded codes even for a short lookup such as WO-1.
                                String prefix = path.startsWith(ORDER_DETAIL) ? ORDER_DETAIL : COST_DETAIL;
                                String code = data.optString("id");
                                if (!ORDER_ID.matcher(code).matches() || Long.parseLong(code.substring(3))
                                        != Long.parseLong(path.substring(prefix.length() + 3)))
                                    throw new JSONException("order");
                            }
                            rememberOrder(next, data);
                        }
                    } else if (ALARMS.equals(path)) {
                        next.alarmIds.clear();
                        next.pointAlarmIds.clear();
                        JSONArray alarms = data.optJSONArray("events");
                        if (status == 200 && next.favoritesKey != null && alarms != null) {
                            for (int i = 0; i < alarms.length(); i++) {
                                JSONObject alarm = alarms.optJSONObject(i);
                                if (alarm == null) continue;
                                next.alarmIds.add(alarm.optString("id"));
                                if (alarm.opt("pointId") instanceof String && !alarm.optString("pointId").isEmpty())
                                    next.pointAlarmIds.add(alarm.optString("id"));
                            }
                        }
                    }
                    active = next;
                    if (payload == null && status != 401) notifyFeed(next, path, data, status);
                }
                if (ticket.pendingId == id && payload != null) ticket.pendingId = -1;
                if (payload != null && (identity || logout)) ticket.changing = false;
                answered = true;
                reply(id, status, data);
                return;
            }
        } catch (SocketTimeoutException timeout) {
            failure = "连接超时，请检查站点网络。";
        } catch (SSLException badCertificate) {
            failure = "无法建立安全连接，请检查站点证书。";
        } catch (JSONException | StackOverflowError invalid) {
            failure = "站点返回的数据或登录状态无效。";
        } catch (IOException | RuntimeException unavailable) {
            // Never return exception messages, response bodies, cookies or passwords to logcat.
        } finally {
            if (!answered && payload == null) {
                synchronized (this) { notifyFeed(ticket, path, null, 0); }
            }
            // A lost reply does not prove the station rolled back. Require a fresh read before retrying.
            if (!answered && access != null) {
                synchronized (this) {
                    if (ticket.inspections == access) ticket.inspections = new InspectionAccess();
                }
            }
            if (payload != null) {
                Arrays.fill(payload, (byte) 0);
                synchronized (this) {
                    if (ticket.pendingId == id) ticket.pendingId = -1;
                    if (LOGIN.equals(path) || PASSWORD.equals(path) || LOGOUT.equals(path)) ticket.changing = false;
                }
            }
            if (conn != null) conn.disconnect();
        }
        fail(id, failure);
    }

    private static void rememberSessions(Session ticket, JSONObject data) throws JSONException {
        JSONArray rows = data.getJSONArray("sessions");
        Set<String> others = new HashSet<>();
        String current = null;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String id = row.getString("id");
            if (!(row.opt("id") instanceof String) || !id.matches("[a-f0-9]{32}") || !others.add(id)
                    || !(row.opt("current") instanceof Boolean)) throw new JSONException("session");
            if (row.getBoolean("current")) {
                if (current != null) throw new JSONException("current");
                current = id;
            }
        }
        if (current == null) throw new JSONException("current");
        others.remove(current);
        ticket.otherSessions.clear();
        ticket.otherSessions.addAll(others);
    }

    private static boolean validToken(String value) {
        return value.matches("[A-Za-z0-9_-]{43}");
    }

    private static Session authenticated(HttpURLConnection conn, Session previous, String csrf,
                                         boolean refresh) throws JSONException {
        for (Map.Entry<String, List<String>> header : conn.getHeaderFields().entrySet()) {
            if (!"Set-Cookie".equalsIgnoreCase(header.getKey())) continue;
            for (String value : header.getValue()) {
                for (HttpCookie cookie : HttpCookie.parse(value)) {
                    if (!cookie.getName().matches("(?:hn\\.[A-Za-z0-9_-]{1,64}\\.)?huineng_session_api")) continue;
                    if (!validToken(cookie.getValue()) || !"/api".equals(cookie.getPath())
                            || cookie.getDomain() != null || cookie.getMaxAge() <= 0
                            || (cookie.getSecure() && !previous.origin.startsWith("https://"))) {
                        throw new JSONException("cookie");
                    }
                    long ttl = Math.min(cookie.getMaxAge(), 86400) * 1000L;
                    return new Session(previous.origin, cookie.getName() + "=" + cookie.getValue(),
                            csrf, SystemClock.elapsedRealtime() + ttl);
                }
            }
        }
        if (refresh && previous.cookie != null && csrf.equals(previous.csrf)) return previous;
        throw new JSONException("session");
    }

    private static int remaining(long until) throws SocketTimeoutException {
        long left = until - SystemClock.elapsedRealtime();
        if (left <= 0) throw new SocketTimeoutException();
        return (int) left;
    }

    private static JSONObject read(InputStream stream, long until) throws IOException, JSONException {
        return new JSONObject(readBytes(stream, until).toString("UTF-8"));
    }

    private static ByteArrayOutputStream readBytes(InputStream stream, long until) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = stream.read(chunk)) != -1) {
            remaining(until);
            if (bytes.size() + n > MAX_RESPONSE) throw new IOException();
            bytes.write(chunk, 0, n);
        }
        return bytes;
    }

    private static JSONObject error(String message) {
        try {
            return new JSONObject().put("error", message);
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private void fail(long id, String message) {
        reply(id, 0, error(message));
    }

    private void reply(long id, int status, JSONObject data) {
        if (closed || id < 0) return;
        String quoted = quote(data.toString());
        deliver.accept("window.onHuinengResponse(" + id + "," + status + ",JSON.parse(" + quoted + "))");
    }

    private static String quote(String text) {
        return JSONObject.quote(text).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    void scanResult(String text, String error) {
        scanResult(text, error, false);
    }

    void scanResult(String text, String error, boolean manual) {
        if (!closed) deliver.accept("window.onHuinengScan(" + quote(text) + "," + quote(error) + "," + manual + ")");
    }
}
