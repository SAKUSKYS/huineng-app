package cn.huinengkj.monitor;

import android.content.SharedPreferences;

import com.sun.net.httpserver.HttpServer;
import org.json.JSONArray;
import org.json.JSONObject;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.lang.reflect.Proxy;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Run via python -B -X utf8 mobile/android/tests/check_bridge.py [--live].
 * No Android SDK, APK build or mobile device required.
 */
public final class StationHistoryTest {
    private static final int[] HOURS = {1, 6, 24};
    private static final String HISTORY = "/api/history?point=in1.p&hours=";
    private static final String FAVORITE = "[\"in1.p\"]";
    private final BlockingQueue<String> callbacks = new LinkedBlockingQueue<>();
    private final Map<String, String> saved = new HashMap<>();
    private final StationBridge bridge = new StationBridge(true, null, callbacks::add, preferences(), ignored -> {});

    private SharedPreferences preferences() {
        return (SharedPreferences) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{SharedPreferences.class, SharedPreferences.Editor.class}, (self, method, args) -> {
                    switch (method.getName()) {
                        case "edit": return self;
                        case "getString": return saved.getOrDefault(args[0], (String) args[1]);
                        case "putString": saved.put((String) args[0], (String) args[1]); return self;
                        case "remove": saved.remove(args[0]); return self;
                        case "clear": saved.clear(); return self;
                        case "commit": return true;
                        default: throw new AssertionError(method);
                    }
                });
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private void send(int port, int id, String path) throws Exception {
        send(port, id, path, null);
    }

    private void send(int port, int id, String path, JSONObject body) throws Exception {
        bridge.request(new JSONObject().put("id", id).put("origin", "http://127.0.0.1:" + port)
                .put("method", body == null ? "GET" : "POST").put("path", path)
                .put("body", body == null ? JSONObject.NULL : body).toString());
    }

    // Parse the real callback without evaluating JavaScript or printing returned station data.
    private JSONArray receive() throws Exception {
        String script = callbacks.poll(17, TimeUnit.SECONDS);
        String prefix = "window.onHuinengResponse(";
        check(script != null && script.startsWith(prefix) && script.endsWith("))"), "missing callback");
        String args = script.substring(prefix.length(), script.length() - 2).replaceFirst(",JSON\\.parse\\(", ",");
        return new JSONArray("[" + args + "]");
    }

    private JSONObject expect(int id, int status) throws Exception {
        JSONArray callback = receive();
        check(callback.getInt(0) == id && callback.getInt(1) == status,
                "request " + id + " expected " + status + ", got " + callback.getInt(1));
        JSONObject data = new JSONObject(callback.getString(2));
        check(!data.has("csrfToken"), "CSRF value should stay native");
        return data;
    }

    private void alarmChecks() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicInteger writes = new AtomicInteger();
        server.createContext("/api/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String response;
            if (path.equals(StationPolicy.SESSION)) response = "{\"mode\":\"demo\"}";
            else if (path.equals("/api/telemetry")) response = "{\"source\":\"simulation\",\"points\":[{\"id\":\"in1.p\"}]}";
            else if (path.equals(StationPolicy.ALARMS)) response = "{\"events\":[{\"id\":\"simulation-1\"}]}";
            else {
                if ("POST".equals(exchange.getRequestMethod())) {
                    check("operator".equals(exchange.getRequestHeaders().getFirst("X-Role")), "wrong role");
                    writes.incrementAndGet();
                }
                response = "{\"id\":\"simulation-1\",\"records\":[]}";
            }
            byte[] out = response.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, out.length);
            try (OutputStream stream = exchange.getResponseBody()) { stream.write(out); }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            JSONObject ack = new JSONObject().put("id", "simulation-1");
            send(port, 70, StationPolicy.SESSION); expect(70, 200);
            send(port, 69, StationPolicy.DEVICES); expect(69, 403);
            send(port, 71, StationPolicy.ALARMS); expect(71, 200);
            send(port, 72, StationPolicy.ACK, ack); expect(72, 403);
            send(port, 73, "/api/telemetry"); expect(73, 200);
            check(bridge.setFavorites(FAVORITE), "expected visible points");
            send(port, 86, StationPolicy.CONTROL); expect(86, 403);
            JSONObject command = new JSONObject().put("requestId", "a".repeat(32))
                    .put("pointId","out1.s").put("expected",1).put("target",0)
                    .put("reason","操作校验").put("sampleTime",System.currentTimeMillis())
                    .put("verification",new JSONObject().put("method","password").put("password","x"));
            SwitchRequest.validate(StationPolicy.CONTROL,command);
            for (String key : new String[]{"expected","verification","reason","pointId","extra"}) {
                JSONObject invalid = new JSONObject(command.toString()).put(key,"");
                try {
                    SwitchRequest.validate(StationPolicy.CONTROL,invalid);
                    throw new AssertionError("bad control field accepted: "+key);
                } catch (IllegalArgumentException | org.json.JSONException expected) { }
            }
            send(port, 87, StationPolicy.CONTROL,command); expect(87, 403);
            send(port, 74, StationPolicy.DETAIL + "simulation-1"); expect(74, 200);
            send(port, 75, StationPolicy.ACK, ack); expect(75, 200);
            send(port, 76, StationPolicy.NOTE, ack.put("message","检查完成")); expect(76, 200);
            send(port, 77, StationPolicy.NOTE, ack.put("actor","invalid")); expect(77, 0);
            send(port, 78, StationPolicy.ACK, new JSONObject().put("id","simulation-2")); expect(78, 403);
            check(writes.get() == 2 && FAVORITE.equals(bridge.favorites()), "alarm write isolation");
            bridge.clearSession();
            send(port, 79, StationPolicy.DETAIL + "simulation-1"); expect(79, 403);
            saved.clear();
            System.out.println("Alarm visibility, notes, acknowledgment and session isolation passed.");
        } finally { server.stop(0); }
    }

    private void orderPermissions() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        AtomicReference<String> role = new AtomicReference<>("demo");
        AtomicInteger writes = new AtomicInteger(), executions = new AtomicInteger(), clips = new AtomicInteger();
        server.createContext("/patrol/", exchange -> {
            clips.incrementAndGet();
            check(exchange.getRequestHeaders().getFirst("Cookie") == null, "model asset must not receive credentials");
            String asset = exchange.getRequestURI().getPath();
            byte[] movie = {0,0,0,12,'f','t','y','p','i','s','o','m'};
            exchange.getResponseHeaders().set("Content-Type", asset.contains("wrong") ? "text/html" : "video/mp4");
            if (asset.contains("redirect")) {
                exchange.getResponseHeaders().set("Location", "/patrol/aisle.mp4");
                exchange.sendResponseHeaders(302, -1);
                exchange.close();
                return;
            }
            exchange.sendResponseHeaders(200, movie.length);
            try (OutputStream stream = exchange.getResponseBody()) { stream.write(movie); }
        });
        CountDownLatch started = new CountDownLatch(1), release = new CountDownLatch(1);
        server.createContext("/api/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            String response;
            if (path.equals(StationPolicy.SESSION)) {
                String name = role.get();
                if ("demo".equals(name)) response = "{\"mode\":\"demo\"}";
                else {
                    String permissions = "hidden".equals(name) ? "[]" : "viewer".equals(name)
                            ? "[\"workorders.view\",\"inspections.view\",\"monitor.view\",\"alarms.view\",\"devices.view\"]"
                            : "outside".equals(name) ? "[\"analysis.view\",\"alarms.view\",\"devices.view\"]"
                            : "analyst".equals(name) ? "[\"analysis.view\",\"alarms.view\"]"
                            : "sso".equals(name) ? "[\"workorders.view\",\"inspections.view\",\"analysis.view\",\"devices.view\"]"
                            : "no-inspections".equals(name) ? "[\"workorders.view\",\"workorders.manage\",\"inspections.manage\"]"
                            : "[\"workorders.view\",\"workorders.manage\",\"inspections.view\",\"inspections.manage\",\"analysis.view\"]";
                    String scope = "outside".equals(name) ? "[]" : "[\"@current-station\"]";
                    response = "{\"mode\":\"authenticated\",\"csrfToken\":\"" + "c".repeat(43) +
                            "\",\"user\":{\"id\":\"local\",\"username\":\"staff\",\"permissions\":" + permissions +
                            ",\"administrator\":" + ("admin".equals(name) || "sso".equals(name)) +
                            ",\"siteScope\":" + scope + ",\"sso\":" + "sso".equals(name) + "}}";
                    exchange.getResponseHeaders().set("Set-Cookie", "huineng_session_api=" +
                            "k".repeat(43) + "; Path=/api; Max-Age=" + ("short".equals(name) ? 1 : 60) + "; HttpOnly");
                }
            } else if (path.equals("/api/telemetry")) response = "{\"source\":\"simulation\",\"points\":[{\"id\":\"in1.ia\"}]}";
            else if (path.equals("/api/device-care")) {
                check("GET".equals(exchange.getRequestMethod()) && exchange.getRequestHeaders().getFirst("X-Role") == null
                        && "device=in1".equals(exchange.getRequestURI().getRawQuery()), "care metadata only");
                response = "{\"device\":\"in1\",\"revision\":0,\"items\":[]}";
            }
            else if (path.equals(StationPolicy.ALARMS)) response = "{\"events\":[{\"id\":\"simulation-1\","
                    + "\"pointId\":\"in1.ia\"},{\"id\":\"simulation-2\",\"pointId\":null}]}";
            else if (path.equals(StationPolicy.ASSETS)) {
                check("GET".equals(exchange.getRequestMethod()) && exchange.getRequestHeaders().getFirst("X-Role") == null,
                        "asset directory must be read-only");
                response = "{\"assets\":[],\"devices\":[],\"areas\":[]}";
            } else if (path.equals(StationPolicy.CALCULATED)) {
                check("GET".equals(exchange.getRequestMethod()) && exchange.getRequestHeaders().getFirst("X-Role") == null,
                        "calculated points must be read-only");
                response = exchange.getRequestURI().getQuery() == null
                        ? "{\"items\":[{\"id\":\"calc-" + "1".repeat(32) + "\"}]}" : "{\"samples\":[]}";
            } else if (path.equals("/api/alarm-captures")) {
                response = "{\"items\":[{\"id\":\"simulation-3\",\"pointId\":\"in1.ia\"}]}";
            } else if (path.equals("/api/alarm-capture")) {
                check("GET".equals(exchange.getRequestMethod()) && exchange.getRequestHeaders().getFirst("X-Role") == null
                        && exchange.getRequestURI().getQuery().matches("id=simulation-[13]"), "unexpected capture request");
                response = "{\"alarmId\":\"" + exchange.getRequestURI().getQuery().substring(3) + "\"}";
            } else if (StationPolicy.PLANS.equals(path) && "GET".equals(exchange.getRequestMethod())) {
                response = "{\"plans\":[{\"id\":\"IP-000001\",\"revision\":1}],\"devices\":[\"一号柜\"]}";
            } else if (StationPolicy.RECORDS.equals(path)) {
                response = "{\"records\":[{\"id\":\"IR-000001\",\"result\":\"abnormal\"}],\"devices\":[\"一号柜\"]}";
            } else if (StationPolicy.observationRoute(path)) {
                check("GET".equals(exchange.getRequestMethod())
                        && exchange.getRequestHeaders().getFirst("X-Role") == null, "read-only monitoring");
                response = StationPolicy.VISION.equals(path) ? "{\"mode\":\"ingest\",\"cameras\":[]}"
                        : "{\"mode\":\"simulation\",\"cameras\":[{\"id\":\"aisle\",\"source\":\"model\"},"
                        + "{\"id\":\"outside\",\"source\":\"camera\"},{\"id\":\"wrong\",\"source\":\"model\"},"
                        + "{\"id\":\"redirect\",\"source\":\"model\"}]}";
            } else if (StationPolicy.EDGE_COLLECTION.equals(path)) {
                String preview = exchange.getRequestHeaders().getFirst("X-Role");
                check("GET".equals(exchange.getRequestMethod()), "unexpected queue write");
                check("demo".equals(role.get()) ? "operator".equals(preview)
                        : "admin".equals(role.get()) && preview == null
                        && exchange.getRequestHeaders().getFirst("Cookie") != null, "unexpected queue access");
                response = "{}";
            } else if (StationPolicy.QUALITY.equals(path) || "/api/history-statistics".equals(path)) {
                check(exchange.getRequestHeaders().getFirst("X-Role") == null, "unexpected operator role");
                response = "{}";
            } else if ("/api/energy-history".equals(path)) {
                check(exchange.getRequestHeaders().getFirst("X-Role") == null, "energy operator header");
                response = "{\"samples\":[{\"timestamp\":10,\"solarKw\":1.2,\"gapBefore\":true}],\"source\":\"simulation\"}";
            } else if (StationPolicy.PLAN_STATUS.equals(path)) {
                check("operator".equals(exchange.getRequestHeaders().getFirst("X-Role")), "missing operator header");
                response = "{\"id\":\"IP-000001\",\"revision\":2,\"active\":true}";
            } else if (StationPolicy.EXECUTE.equals(path)) {
                executions.incrementAndGet();
                check("operator".equals(exchange.getRequestHeaders().getFirst("X-Role")), "missing preview operator");
                exchange.close(); // Simulate a committed write followed by a lost response.
                return;
            } else if ("POST".equals(exchange.getRequestMethod())) {
                writes.incrementAndGet();
                check("operator".equals(exchange.getRequestHeaders().getFirst("X-Role")), "demo operator header");
                started.countDown();
                try { release.await(5, TimeUnit.SECONDS); }
                catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
                response = "{\"id\":\"WO-000001\",\"revision\":2}";
            } else {
                check(exchange.getRequestHeaders().getFirst("X-Role") == null, "read sent operator header");
                response = "{\"orders\":[{\"id\":\"WO-000001\",\"revision\":1}],\"devices\":[\"一号柜\"]}";
            }
            byte[] out = response.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, out.length);
            try (OutputStream stream = exchange.getResponseBody()) { stream.write(out); }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            String orders = StationPolicy.ORDERS, notes = StationPolicy.ORDER_NOTE;
            JSONObject note = new JSONObject().put("id", "WO-000001").put("revision", 1).put("message", "已复核");
            JSONObject run = new JSONObject().put("id", "IP-000001").put("revision", 1).put("result", "normal");
            send(port, 243, StationPolicy.PLANS); expect(243, 403);
            send(port, 244, StationPolicy.ENERGY + "24"); expect(244, 403);
            String stats = StationPolicy.STATISTICS + "in1.p&days=1&hour=0";
            String capture = StationPolicy.CAPTURE + "simulation-1";
            String calculated = StationPolicy.CALCULATED_DETAIL + "calc-" + "1".repeat(32);
            send(port, 541, StationPolicy.CALCULATED); expect(541, 403);
            send(port, 521, capture); expect(521, 403);
            send(port, 380, StationPolicy.EDGE_COLLECTION); expect(380, 403);
            send(port, 270, StationPolicy.QUALITY); expect(270, 403);
            send(port, 271, stats); expect(271, 403);
            send(port, 230, orders); expect(230, 403);
            send(port, 231, StationPolicy.SESSION); expect(231, 200);
            send(port, 581, StationPolicy.TARIFFS); expect(581, 403);
            send(port, 590, StationPolicy.FEEDERS+"1"); expect(590, 403);
            send(port, 582, StationPolicy.SPARES); expect(582, 403);
            send(port, 522, capture); expect(522, 403);
            send(port, 542, calculated); expect(542, 403);
            send(port, 543, StationPolicy.CALCULATED); expect(543, 200);
            send(port, 544, calculated); expect(544, 200);
            send(port, 545, StationPolicy.CALCULATED_DETAIL + "calc-" + "a".repeat(32)); expect(545, 403);
            send(port, 523, StationPolicy.ALARMS); expect(523, 200);
            send(port, 524, capture); expect(524, 200);
            send(port, 525, StationPolicy.CAPTURE + "simulation-2"); expect(525, 403);
            send(port, 530, StationPolicy.CAPTURES + "30"); expect(530, 200);
            send(port, 531, StationPolicy.CAPTURE + "simulation-3"); expect(531, 200);
            send(port, 532, StationPolicy.ACK, new JSONObject().put("id", "simulation-3")); expect(532, 403);
            send(port, 232, orders); expect(232, 200);
            send(port, 233, notes, note); expect(233, 403);
            send(port, 245, StationPolicy.PLANS); expect(245, 200);
            send(port, 246, StationPolicy.EXECUTE, run); expect(246, 403);
            send(port, 381, StationPolicy.EDGE_COLLECTION); expect(381, 403);
            send(port, 500, StationPolicy.CAMERAS); expect(500, 403);
            send(port, 234, "/api/telemetry"); expect(234, 200);
            send(port, 382, StationPolicy.EDGE_COLLECTION); expect(382, 200);
            check(bridge.patrolClip("aisle") == null, "loaded media before verified camera list");
            send(port, 501, StationPolicy.CAMERAS); expect(501, 200);
            check(bridge.patrolClip("aisle").length == 12 && bridge.patrolClip("outside") == null
                    && bridge.patrolClip("../../aisle") == null && bridge.patrolClip("other") == null
                    && bridge.patrolClip("wrong") == null && bridge.patrolClip("redirect") == null
                    && clips.get() == 3, "unexpected asset request");
            send(port, 502, StationPolicy.VISION); expect(502, 200);
            check(bridge.patrolClip("aisle") == null && clips.get() == 3, "field mode cannot play model clips");
            send(port, 383, StationPolicy.EDGE_COLLECTION, new JSONObject()); expect(383, 0);
            send(port, 247, StationPolicy.ENERGY + "168");
            check(expect(247, 200).getJSONArray("samples").getJSONObject(0).getBoolean("gapBefore"), "energy gap lost");
            send(port, 235, notes, note);
            check(started.await(3, TimeUnit.SECONDS), "first note did not reach station");
            send(port, 236, notes, note); expect(236, 403);
            send(port, 248, StationPolicy.EXECUTE, run); expect(248, 403);
            release.countDown();
            expect(235, 200);
            send(port, 237, orders); expect(237, 200);
            send(port, 238, notes, note); expect(238, 409);
            send(port, 256, StationPolicy.PLAN_STATUS, new JSONObject().put("id", "IP-000001")
                    .put("revision", 1).put("active", true)); expect(256, 200);
            send(port, 257, StationPolicy.PLANS); expect(257, 200);
            send(port, 258, StationPolicy.EXECUTE, run); expect(258, 409);
            send(port, 249, StationPolicy.EXECUTE, run.put("revision", 2)); expect(249, 0);
            send(port, 250, StationPolicy.EXECUTE, run); expect(250, 403);
            check(executions.get() == 1, "lost execution was replayed");
            for (String name : new String[]{"viewer", "outside", "hidden", "sso", "no-alarms", "no-inspections"}) {
                role.set(name);
                openStation(port);
                send(port, 526, StationPolicy.ALARMS); expect(526, 200);
                send(port, 527, capture); expect(527, 403);
                send(port, 533, StationPolicy.CAPTURES + "7"); expect(533, 403);
                send(port, 546, calculated); expect(546, 403);
                send(port, 547, StationPolicy.CALCULATED);
                expect(547, "viewer".equals(name) || "sso".equals(name) ? 200 : 403);
                send(port, 548, calculated); expect(548, "sso".equals(name) ? 200 : 403);
                send(port, 549, StationPolicy.ASSETS);
                expect(549, "viewer".equals(name) || "sso".equals(name) ? 200 : 403);
                send(port, 583, StationPolicy.SPARES);
                expect(583, "viewer".equals(name) || "sso".equals(name) ? 200 : 403);
                send(port, 584, StationPolicy.TARIFFS);
                expect(584, "no-alarms".equals(name) || "sso".equals(name) ? 200 : 403);
                send(port, 585, StationPolicy.BILL_YEAR+"in1.p&year=2026"); expect(585, 403);
                send(port, 591, StationPolicy.FEEDERS+"7"); expect(591, 403);
                send(port, 550, StationPolicy.DEVICE_CARE + "in1");
                expect(550, "viewer".equals(name) || "sso".equals(name) ? 200 : 403);
                send(port,627,StationPolicy.DEVICE_CARE+"in1",new JSONObject()); expect(627,403);
                send(port,628,StationPolicy.METER_ENTRY,new JSONObject()); expect(628,403);
                send(port, 551, StationPolicy.DEVICE_CARE + "out1"); expect(551, 403);
                send(port, 552, StationPolicy.DEVICE_CARE + "in1&file=1"); expect(552, 0);
                if ("sso".equals(name)) { send(port, 268, StationPolicy.DEVICES); expect(268, 403); }
                boolean read = !"outside".equals(name) && !"hidden".equals(name);
                send(port, 239, orders); expect(239, read ? 200 : 403);
                boolean mayReadPlans = read && !"no-inspections".equals(name);
                send(port, 251, StationPolicy.PLANS); expect(251, mayReadPlans ? 200 : 403);
                send(port, 252, StationPolicy.RECORDS); expect(252, mayReadPlans ? 200 : 403);
                send(port, 253, StationPolicy.ENERGY + "24"); expect(253, mayReadPlans ? 200 : 403);
                send(port, 384, StationPolicy.EDGE_COLLECTION); expect(384, 403);
                send(port, 503, StationPolicy.CAMERAS);
                expect(503, "viewer".equals(name) ? 200 : 403);
                check((bridge.patrolClip("aisle") != null) == "viewer".equals(name), "model source scope");
                send(port, 272, StationPolicy.QUALITY); expect(272, mayReadPlans ? 200 : 403);
                send(port, 273, stats); expect(273, mayReadPlans ? 200 : 403);
                if (!"no-alarms".equals(name)) {
                    send(port, 254, StationPolicy.EXECUTE, run); expect(254, 403);
                    send(port, 255, orders, inspectionOrder("IR-000001")); expect(255, 403);
                }
                if ("no-alarms".equals(name)) {
                    send(port, 240, StationPolicy.ALARMS); expect(240, 200);
                    send(port, 241, orders, new JSONObject().put("title","检查").put("description","检查")
                            .put("alarmId","simulation-1"));
                    expect(241, 403);
                } else if (!"no-inspections".equals(name)) {
                    send(port, 242, notes, note); expect(242, 403);
                }
            }
            role.set("analyst");
            openStation(port);
            send(port, 592, StationPolicy.FEEDERS+"1"); expect(592, 200);
            send(port, 593, StationPolicy.CIRCUIT+"in1&days=7"); expect(593, 200);
            send(port, 594, StationPolicy.CIRCUIT+"out4&days=7"); expect(594, 403);
            send(port, 528, StationPolicy.ALARMS); expect(528, 200);
            send(port, 529, capture); expect(529, 200);
            send(port, 534, StationPolicy.CAPTURE + "simulation-3"); expect(534, 403);
            role.set("admin");
            openStation(port);
            send(port, 385, StationPolicy.EDGE_COLLECTION); expect(385, 200);
            role.set("short");
            openStation(port);
            send(port, 259, StationPolicy.PLANS); expect(259, 200);
            send(port, 260, StationPolicy.RECORDS); expect(260, 200);
            Thread.sleep(1100); // The cookie and all associated plan/record grants have expired.
            send(port, 261, StationPolicy.EXECUTE, run.put("revision", 1)); expect(261, 403);
            send(port, 262, StationPolicy.ORDERS, inspectionOrder("IR-000001")); expect(262, 403);
            send(port, 263, HISTORY + "168"); expect(263, 403);
            send(port, 264, StationPolicy.ENERGY + "24"); expect(264, 403);
            send(port, 274, StationPolicy.QUALITY); expect(274, 403);
            send(port, 275, stats); expect(275, 403);
            check(writes.get() == 1 && executions.get() == 1, "denied writes left the bridge");
            System.out.println("Order, inspection and energy roles, station scope, expiry, SSO, lost and overlapping writes passed.");
        } finally {
            release.countDown();
            bridge.clearSession();
            server.stop(0);
        }
    }

    private void orderChecks(int port, String alarmId) throws Exception {
        String orders = StationPolicy.ORDERS;
        send(port, 200, orders);
        JSONObject feed = expect(200, 200);
        String device = feed.getJSONArray("devices").getString(0);
        check(feed.getJSONArray("orders").length() == 0, "fresh station not empty");

        JSONObject manual = new JSONObject().put("device", device).put("title", "巡查")
                .put("description", "核对仪表读数").put("assignee", "").put("priority", "normal");
        for (String key : new String[]{"title", "description", "assignee", "priority", "actor", "inspectionRecordId"}) {
            JSONObject bad = new JSONObject(manual.toString()).put(key, key.equals("assignee") ? 123 : "　 ");
            send(port, 201, orders, bad); expect(201, 0);
        }
        send(port, 202, orders, new JSONObject(manual.toString()).put("device", "unknown")); expect(202, 403);
        send(port, 203, orders, new JSONObject(manual.toString()).put("title", "x".repeat(101))); expect(203, 0);
        send(port, 204, orders, manual);
        JSONObject created = expect(204, 201);
        String id = created.getString("id");
        check(created.getInt("revision") == 1 && created.isNull("alarmId"), "manual source or revision");

        JSONObject update = new JSONObject().put("id", id).put("revision", 1);
        JSONObject note = new JSONObject(update.toString()).put("message", "现场核对");
        for (Object revision : new Object[]{0, -1, 0.1, "1", true, 9007199254740992L}) {
            send(port, 205, StationPolicy.ORDER_NOTE, new JSONObject(note.toString()).put("revision", revision));
            expect(205, 0);
        }
        send(port, 206, StationPolicy.ORDER_NOTE, new JSONObject(note.toString()).put("message", "a".repeat(1001)));
        expect(206, 0);
        send(port, 207, StationPolicy.ASSIGNMENT, new JSONObject(update.toString())
                .put("priority", "high").put("assignee", "配电值班员"));
        check(expect(207, 200).getInt("revision") == 2, "assignment");
        send(port, 208, StationPolicy.ORDER_NOTE, note); expect(208, 409);
        send(port, 209, StationPolicy.ORDER_NOTE, note.put("revision", 2));
        check(expect(209, 200).getInt("revision") == 3, "order activity");
        JSONObject change = update.put("revision", 3).put("status", "pending");
        send(port, 210, StationPolicy.STATUS, change); expect(210, 0);
        send(port, 211, StationPolicy.STATUS, change.put("status", "in_progress"));
        check(expect(211, 200).getInt("revision") == 4, "start");
        send(port, 271, StationPolicy.COST_DETAIL + id);
        check(expect(271, 200).getBoolean("canPost"), "cost registration on active work order");
        JSONObject cost = new JSONObject().put("id", id).put("revision", 4).put("kind", "labor")
                .put("entryId", "d".repeat(32)).put("note", "检查").put("minutes", 30).put("hourlyFen", 6001);
        send(port, 272, StationPolicy.ORDER_COSTS, new JSONObject(cost.toString()).put("minutes", 0));
        expect(272, 0);
        send(port, 273, StationPolicy.ORDER_COSTS, new JSONObject(cost.toString()).put("siteId", "other"));
        expect(273, 0);
        send(port, 274, StationPolicy.ORDER_COSTS, cost);
        check(expect(274, 200).getJSONObject("totals").getInt("laborFen") == 3001, "work cost rounding");
        send(port, 275, StationPolicy.ORDER_COSTS, cost); expect(275, 409);
        change.put("revision", 5).put("status", "completed");
        send(port, 212, StationPolicy.STATUS, change); expect(212, 0);
        send(port, 213, StationPolicy.STATUS, change.put("completion", "核对完成"));
        check(expect(213, 200).getInt("revision") == 6, "completion");
        send(port, 214, StationPolicy.ORDER_DETAIL + id);
        JSONObject completed = expect(214, 200);
        check("completed".equals(completed.getString("status")) && completed.getJSONArray("records").length() == 6,
                "work history");
        send(port, 224, StationPolicy.ORDER_DETAIL + "WO-" + Long.parseLong(id.substring(3)));
        check(id.equals(expect(224, 200).getString("id")), "short order lookup");
        send(port, 215, StationPolicy.STATUS, change.put("revision", 6)); expect(215, 409);

        JSONObject alarm = new JSONObject().put("title", "告警处理").put("description", "检查现场")
                .put("alarmId", alarmId);
        send(port, 216, orders, alarm); expect(216, 403);
        send(port, 217, StationPolicy.ALARMS); expect(217, 200);
        send(port, 218, orders, new JSONObject(alarm.toString()).put("device", device)); expect(218, 0);
        send(port, 219, orders, alarm);
        JSONObject linked = expect(219, 201);
        check(alarmId.equals(linked.getString("alarmId")), "wrong alarm source");
        send(port, 220, orders, alarm);
        check(linked.getString("id").equals(expect(220, 200).getString("id")), "alarm order not reused");
        send(port, 221, orders);
        check(expect(221, 200).getJSONArray("orders").length() == 2, "order count");
        System.out.println("Isolated station work orders: manual, assignment, notes, start, finish, conflict, alarm reuse passed.");
    }

    private static JSONObject inspectionOrder(String recordId) throws Exception {
        return new JSONObject().put("inspectionRecordId", recordId).put("title", "复核异常")
                .put("description", "核对柜内温度").put("priority", "high");
    }

    private void inspectionChecks(int port) throws Exception {
        send(port, 300, StationPolicy.PLANS);
        JSONObject feed = expect(300, 200);
        check(feed.getJSONArray("plans").length() == 0, "fresh plans");
        String device = feed.getJSONArray("devices").getString(0);
        JSONObject plan = new JSONObject().put("device", device).put("name", "日巡查").put("checklist", "核温")
                .put("intervalDays", 1).put("nextDue", System.currentTimeMillis());
        for (Object invalid : new Object[]{-1, 0, 1.3, 366, "2", true}) {
            send(port, 301, StationPolicy.PLANS, new JSONObject(plan.toString()).put("intervalDays", invalid));
            expect(301, 0);
        }
        for (Object invalid : new Object[]{0, 253370764800001L, "1", false, 1.7}) {
            send(port, 302, StationPolicy.PLANS, new JSONObject(plan.toString()).put("nextDue", invalid));
            expect(302, 0);
        }
        for (String key : new String[]{"name", "checklist", "actor", "revision", "active"}) {
            send(port, 303, StationPolicy.PLANS, new JSONObject(plan.toString()).put(key, "　"));
            expect(303, 0);
        }
        send(port, 304, StationPolicy.PLANS, new JSONObject(plan.toString()).put("device", "unknown"));
        expect(304, 403);
        send(port, 305, StationPolicy.PLANS, plan);
        JSONObject created = expect(305, 201);
        String id = created.getString("id");
        check(created.getInt("revision") == 1 && created.getBoolean("active"), "inspection creation");
        send(port, 306, StationPolicy.PLANS, plan.put("id", id).put("revision", 1).put("intervalDays", 2));
        check(expect(306, 200).getInt("revision") == 2, "plan edit");
        send(port, 307, StationPolicy.PLANS, plan); expect(307, 409);
        send(port, 308, StationPolicy.PLAN_DETAIL + "IP-1");
        check(expect(308, 200).getInt("intervalDays") == 2, "plan detail");
        JSONObject change = new JSONObject().put("id", id).put("revision", 2);
        send(port, 309, StationPolicy.PLAN_STATUS, change.put("active", 0)); expect(309, 0);
        send(port, 310, StationPolicy.PLAN_STATUS, change.put("active", false));
        check(!expect(310, 200).getBoolean("active"), "paused");
        JSONObject execution = new JSONObject().put("id", id).put("revision", 3).put("result", "normal");
        send(port, 311, StationPolicy.EXECUTE, execution); expect(311, 409);
        send(port, 312, StationPolicy.PLAN_STATUS, change.put("revision", 3).put("active", true));
        check(expect(312, 200).getInt("revision") == 4, "resumed");
        send(port, 313, StationPolicy.EXECUTE, execution.put("revision", 4));
        JSONObject normal = expect(313, 201).getJSONObject("record");
        send(port, 314, StationPolicy.ORDERS, inspectionOrder(normal.getString("id"))); expect(314, 403);
        send(port, 315, StationPolicy.EXECUTE, execution); expect(315, 409);
        execution.put("revision", 5).put("result", "abnormal");
        send(port, 316, StationPolicy.EXECUTE, execution); expect(316, 0);
        for (Object note : new Object[]{false, "   ", "x".repeat(1001)}) {
            send(port, 317, StationPolicy.EXECUTE, execution.put("note", note)); expect(317, 0);
        }
        execution.put("note", "温度偏高");
        for (String raw : new String[]{"[]", "[[0,0,1]]", "[[0,0,768,250]]", "[[0,0,1,256]]",
                "[[0,0,0,0]]", "[[1,2,false,4]]", "[[1,2,3.5,4]]"}) {
            send(port, 337, StationPolicy.EXECUTE, execution.put("signature", new JSONArray(raw)));
            expect(337, 0);
        }
        JSONArray signature = new JSONArray("[[1,2,120,40],[360,4,767,255]]");
        send(port, 318, StationPolicy.EXECUTE, execution.put("signature", signature));
        JSONObject result = expect(318, 201);
        check(result.getJSONObject("record").getJSONArray("signature").toString().equals(signature.toString()),
                "onsite signature");
        check(result.getJSONObject("plan").getInt("revision") == 6, "plan revision after execution");
        String recordId = result.getJSONObject("record").getString("id");
        JSONObject order = inspectionOrder(recordId);
        send(port, 319, StationPolicy.ORDERS, inspectionOrder("IR-999999")); expect(319, 403);
        send(port, 320, StationPolicy.ORDERS, inspectionOrder(recordId).put("device", device)); expect(320, 0);
        send(port, 321, StationPolicy.ORDERS, order);
        JSONObject linked = expect(321, 201);
        check(recordId.equals(linked.getString("inspectionRecordId")) && linked.isNull("alarmId"),
                "inspection order linked to wrong source");
        send(port, 322, StationPolicy.RECORDS);
        JSONArray visits = expect(322, 200).getJSONArray("records");
        check(visits.length() == 2 && !visits.getJSONObject(0).has("signature"), "execution count and privacy");
        send(port, 323, StationPolicy.RECORD_DETAIL + recordId);
        String orderId = linked.getString("id");
        check(orderId.equals(expect(323, 200).getString("workOrderId")), "record did not link to order");
        send(port, 324, StationPolicy.ORDERS, order);
        check(orderId.equals(expect(324, 200).getString("id")), "duplicate order from inspection");
        send(port, 325, HISTORY + "168");
        check("in1.p".equals(expect(325, 200).getString("point")), "weekly point history");
        for (String hours : new String[]{"24", "168"}) {
            send(port, 326, StationPolicy.ENERGY + hours);
            expect(326, 409); // The isolated customer fixture has no receiving gateway.
        }
        System.out.println("Isolated inspection plans, execution, abnormal order, weekly history and missing energy gateway passed.");
    }

    private void photoChecks(int port, int first, String path, String record, String stage,
                             String image, String author) throws Exception {
        JSONObject body = new JSONObject().put("id", record).put("stage", stage).put("image", image);
        send(port, first, path, new JSONObject(body.toString()).put("author", "other"));
        expect(first, 0);
        send(port, first + 1, path, body);
        JSONObject created = expect(first + 1, 201);
        check(record.equals(created.getString("id")), "photo attached to wrong record");
        send(port, first + 2, path, body);
        check(expect(first + 2, 200).getJSONArray("photos").length() == 1, "photo retry duplicated");
        String route = path + "?id=" + record;
        send(port, first + 3, route);
        JSONArray photos = expect(first + 3, 200).getJSONArray("photos");
        JSONObject photo = photos.getJSONObject(0);
        check(photos.length() == 1 && author.equals(photo.getString("author"))
                && stage.equals(photo.getString("stage")) && !photo.has("image"), "photo metadata");
        String key = "&photo=" + photo.getString("id");
        send(port, first + 4, route + key);
        check(image.equals(expect(first + 4, 200).getString("image")), "photo content changed");
        send(port, first + 5, path + "?id=" + record.substring(0, 3) + "000001" + key);
        expect(first + 5, 404);
    }

    private String fieldChecks(int port, JSONObject fixture) throws Exception {
        // Exercise the bridge's larger photo body with a real local JPEG, no user files or EXIF.
        BufferedImage picture = new BufferedImage(240, 240, BufferedImage.TYPE_INT_RGB);
        for (int y = 0; y < picture.getHeight(); y++)
            for (int x = 0; x < picture.getWidth(); x++) picture.setRGB(x, y, (x * 9973) ^ (y * 7591));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        check(ImageIO.write(picture, "jpeg", bytes), "missing JPEG encoder");
        String image = Base64.getEncoder().encodeToString(bytes.toByteArray());
        check(image.length() > 16384 && image.length() <= 349528, "unexpected fixture size");
        String author = fixture.getJSONObject("credentials").getString("username");
        String recipient = fixture.getJSONObject("recipient").getString("username");
        photoChecks(port, 340, StationPolicy.ORDER_PHOTOS, "WO-000002", "维修前", image, author);
        photoChecks(port, 350, StationPolicy.VISIT_PHOTOS, "IR-000002", "巡检", image, author);
        JSONObject body = new JSONObject().put("requestId", "shift-test-0001").put("shift", "夜班")
                .put("note", "接班复核").put("items", new JSONArray().put("WO-000002"));
        send(port, 360, StationPolicy.HANDOVERS, body.put("recipient", author)); expect(360, 400);
        send(port, 361, StationPolicy.HANDOVERS, body.put("recipient", recipient));
        JSONObject shift = expect(361, 201);
        String id = shift.getString("id");
        check(author.equals(shift.getString("author")) && recipient.equals(shift.getString("recipient"))
                && "WO-000002".equals(shift.getJSONArray("items").getJSONObject(0).getString("id")),
                "handover snapshot or account");
        send(port, 362, StationPolicy.HANDOVERS, body);
        check(id.equals(expect(362, 200).getString("id")), "handover retry duplicated");
        send(port, 363, StationPolicy.HANDOVERS, new JSONObject().put("id", id).put("receipt", "代签"));
        expect(363, 403);
        return id;
    }

    private void receiveShift(int port, JSONObject fixture, String id) throws Exception {
        JSONObject recipient = fixture.getJSONObject("recipient");
        send(port, 370, StationPolicy.LOGIN, recipient);
        check(expect(370, 200).getJSONObject("user").getBoolean("mustChangePassword"), "first login");
        send(port, 371, StationPolicy.PASSWORD, new JSONObject().put("currentPassword", recipient.getString("password"))
                .put("newPassword", fixture.getString("newPassword")));
        check(!expect(371, 200).getJSONObject("user").getBoolean("mustChangePassword"), "recipient setup");
        send(port, 372, StationPolicy.HANDOVERS);
        JSONObject before = expect(372, 200).getJSONArray("handovers").getJSONObject(0);
        check(id.equals(before.getString("id")) && before.getBoolean("canAccept"), "wrong shift recipient");
        JSONObject receipt = new JSONObject().put("id", id).put("receipt", "已核对未结工单");
        send(port, 373, StationPolicy.HANDOVERS, receipt); expect(373, 200);
        send(port, 374, StationPolicy.HANDOVERS, receipt); expect(374, 409);
        send(port, 375, StationPolicy.HANDOVERS);
        JSONObject after = expect(375, 200).getJSONArray("handovers").getJSONObject(0);
        check(id.equals(after.getString("id")) && !after.getBoolean("canAccept")
                && after.getLong("acceptedAt") > 0 && receipt.getString("receipt").equals(after.getString("receipt")),
                "handover receipt not persisted");
        send(port, 376, StationPolicy.LOGOUT, new JSONObject()); expect(376, 200);
        send(port, 377, StationPolicy.HANDOVERS); expect(377, 403);
        send(port, 378, StationPolicy.ORDER_PHOTOS + "?id=WO-000002"); expect(378, 403);
        System.out.println("Isolated order and inspection photos, handover, recipient receipt and logout passed.");
    }

    private void deviceChecks(int port, JSONObject credentials) throws Exception {
        StationHistoryTest other = new StationHistoryTest();
        AtomicInteger stopped = new AtomicInteger();
        other.bridge.watch = new StationBridge.AlertSink() {
            @Override public void accept(String key, JSONArray events) {}
            @Override public boolean wants(String path, boolean background) { return StationPolicy.ALARMS.equals(path); }
            @Override public void clear() { stopped.incrementAndGet(); }
        };
        try {
            for (int i = 0; i < 2; i++) {
                int login = 351 + i;
                other.send(port, login, StationPolicy.LOGIN, credentials);
                other.expect(login, 200);
                other.send(port, 353, "/api/telemetry");
                other.expect(353, 200);
                check(other.bridge.setFavorites(FAVORITE), "missing initial access");
                int baseline = stopped.get();
                send(port, 354, StationPolicy.DEVICES);
                JSONArray rows = expect(354, 200).getJSONArray("sessions");
                check(rows.length() == 2 && rows.getJSONObject(0).getBoolean("current")
                        && !rows.getJSONObject(1).getBoolean("current"), "session list");
                String here = rows.getJSONObject(0).getString("id"), there = rows.getJSONObject(1).getString("id");
                for (JSONObject denied : new JSONObject[]{
                        new JSONObject().put("id", here), new JSONObject().put("id", "bad"),
                        new JSONObject().put("others", "true"), new JSONObject().put("others", false),
                        new JSONObject().put("id", there).put("others", true)}) {
                    send(port, 355, StationPolicy.DEVICES, denied);
                    expect(355, 403);
                }
                send(port, 356, StationPolicy.DEVICES, i == 0 ? new JSONObject().put("id", there)
                        : new JSONObject().put("others", true));
                JSONObject result = expect(356, 200);
                check(result.getInt("revoked") == 1 && result.getJSONArray("sessions").length() == 1
                        && result.getJSONArray("sessions").getJSONObject(0).getString("id").equals(here)
                        && FAVORITE.equals(bridge.favorites()), "current login lost after revoke");
                send(port, 357, StationPolicy.DEVICES, new JSONObject().put("id", there));
                expect(357, 403);
                if (i == 0) {
                    CountDownLatch done = new CountDownLatch(1);
                    other.bridge.pollAlarms(true, done::countDown);
                    check(done.await(5, TimeUnit.SECONDS), "background poll did not finish");
                } else other.bridge.waitEvents("", ignored -> {});
                check(("window.onHuinengSessionExpired(" + login + ")").equals(other.callbacks.poll(5, TimeUnit.SECONDS))
                        && stopped.get() > baseline && "[]".equals(other.bridge.favorites()), "revoked watch remained active");
            }
        } finally { other.bridge.close(); }
        System.out.println("Session listing, remote sign-out, background polling and event listener 401 passed.");
    }

    private void fieldBookChecks(int port) throws Exception {
        send(port,610,StationPolicy.FLEET); expect(610,200);
        send(port,611,StationPolicy.PROJECTS); expect(611,200);
        JSONObject entry = new JSONObject().put("siteId","@current-station").put("revision",1)
                .put("at",System.currentTimeMillis()/60000*60000-600000).put("meterId","E-1")
                .put("bottom",72000).put("note","").put("confirmed",false);
        send(port,612,StationPolicy.METER_ENTRY,entry); expect(612,409);
        send(port,613,StationPolicy.METER_BOOK); expect(613,200);
        send(port,614,StationPolicy.METER_ENTRY,entry.put("extra",true)); expect(614,0);
        entry.remove("extra");
        send(port,615,StationPolicy.METER_ENTRY,entry); expect(615,201);
        send(port,616,StationPolicy.METER_ENTRY,entry); expect(616,409);
        send(port,617,StationPolicy.METER_BOOK);
        check(expect(617,200).getJSONArray("readings").length()==1,"missing reading");
        entry.put("at",entry.getLong("at")+60000).put("bottom",0).put("revision",2)
                .put("replacement",new JSONObject().put("closing",72001).put("multiplier",1000).put("serial","T002"))
                .put("confirmed",true).put("note","更换计量表");
        send(port,618,StationPolicy.METER_ENTRY,entry); expect(618,201);
        send(port,619,StationPolicy.METER_BOOK);
        check(expect(619,200).getJSONArray("readings").length()==2,"replacement");
        String path = StationPolicy.DEVICE_CARE+"in1";
        JSONObject care = new JSONObject().put("parent",1).put("revision",1).put("note","设备累计运行")
                .put("kind","reading").put("current",40);
        send(port,620,path,care); expect(620,409);
        send(port,621,path); expect(621,200);
        send(port,622,path,care.put("current",-1)); expect(622,0);
        send(port,623,path,care.put("current",40)); expect(623,200);
        send(port,624,path,care); expect(624,409);
        JSONObject complete = new JSONObject().put("parent",1).put("revision",2).put("note","核对完成")
                .put("kind","complete").put("result","pass").put("before",1).put("after",2)
                .put("measure","读数").put("unit","A");
        send(port,625,path,complete);
        check(expect(625,200).getJSONArray("items").getJSONObject(0).getBoolean("closed"),"open task");
        send(port,626,path,complete.put("revision",3)); expect(626,409);
    }

    private void sessionChecks() throws Exception {
        // The runner passes one ephemeral fixture via stdin. Never accept account data in argv.
        String input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8)).readLine();
        JSONObject fixture = new JSONObject(input);
        int port = fixture.getInt("port");
        send(port, 51, StationPolicy.SESSION);
        check("login".equals(expect(51, 200).getString("mode")), "fixture was not locked");
        check(!bridge.setFavorites(FAVORITE) && "[]".equals(bridge.favorites()), "guest accessed favorites");
        send(port, 52, "/api/telemetry");
        expect(52, 401);
        send(port, 53, StationPolicy.LOGIN, fixture.getJSONObject("credentials"));
        check("authenticated".equals(expect(53, 200).getString("mode")), "login failed");
        send(port, 54, "/api/telemetry");
        check(expect(54, 200).getJSONArray("points").length() > 0, "empty authenticated feed");
        fieldBookChecks(port);
        send(port, 586, StationPolicy.TARIFFS);
        check(expect(586, 200).isNull("value"), "fresh account tariff");
        send(port, 587, StationPolicy.BILL_YEAR+"in1.p&year=2026");
        check(expect(587, 200).getJSONArray("value").length()==0, "empty electricity year");
        send(port, 588, StationPolicy.SPARES);
        check(expect(588, 200).has("parts"), "missing stock directory");
        send(port, 589, StationPolicy.BILL_YEAR+"out999.p&year=2026"); expect(589, 403);
        check(bridge.setFavorites(FAVORITE) && FAVORITE.equals(bridge.favorites()), "authenticated favorites");
        check(saved.size() == 1 && saved.containsValue(FAVORITE), "unexpected stored fields");
        deviceChecks(port, fixture.getJSONObject("credentials"));
        send(port, 55, HISTORY + "1");
        check("in1.p".equals(expect(55, 200).getString("point")), "authenticated history failed");
        orderChecks(port, fixture.getString("alarmId"));
        inspectionChecks(port);
        String shift = fieldChecks(port, fixture);
        send(port, 56, StationPolicy.LOGOUT, new JSONObject());
        check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "logout leaked favorites");
        check("login".equals(expect(56, 200).getString("mode")), "logout failed");
        send(port, 222, StationPolicy.ORDERS); expect(222, 403);
        send(port, 57, "/api/telemetry");
        expect(57, 401);
        send(port, 58, StationPolicy.LOGIN, fixture.getJSONObject("credentials"));
        expect(58, 200);
        send(port, 223, StationPolicy.ORDER_NOTE,
                new JSONObject().put("id", "WO-000001").put("revision", 5).put("message", "跨会话"));
        expect(223, 403);
        send(port, 327, StationPolicy.ORDERS, inspectionOrder("IR-000002")); expect(327, 403);
        send(port, 328, StationPolicy.PLAN_STATUS, new JSONObject().put("id","IP-000001")
                .put("revision",6).put("active",false)); expect(328, 403);
        send(port, 329, StationPolicy.RECORD_DETAIL + "IR-2"); expect(329, 200);
        send(port, 330, StationPolicy.ORDERS, inspectionOrder("IR-000002")); expect(330, 200);
        check("[]".equals(bridge.favorites()), "favorites leaked before telemetry authorization");
        send(port, 59, "/api/telemetry");
        expect(59, 200);
        check(FAVORITE.equals(bridge.favorites()), "missing favorites after login");
        send(port, 60, StationPolicy.LOGOUT, new JSONObject());
        expect(60, 200);
        receiveShift(port, fixture, shift);
        System.out.println("Isolated customer session: 401, login, telemetry, history, logout, 401 passed.");
    }

    private void favoriteChecks() throws Exception {
        AtomicInteger status = new AtomicInteger(200);
        AtomicReference<String> account = new AtomicReference<>();
        AtomicReference<String> denial = new AtomicReference<>("");
        JSONArray points = new JSONArray(), ids = new JSONArray();
        for (int i = 1; i <= 9; i++) {
            String id = "in" + i + ".p";
            points.put(new JSONObject().put("id", id).put("value", 123));
            ids.put(id);
        }
        String feed = new JSONObject().put("points", points).toString();
        HttpServer[] stations = {HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0),
                HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)};
        for (HttpServer server : stations) {
            server.createContext("/api/", exchange -> {
                boolean session = StationPolicy.SESSION.equals(exchange.getRequestURI().getPath());
                int code = session ? 200 : status.get();
                String json = session ? "{\"mode\":\"demo\"}" : code == 200 ? feed : denial.get();
                if (session && account.get() != null) {
                    String token = String.format("%043d", 0);
                    exchange.getResponseHeaders().add("Set-Cookie",
                            "huineng_session_api=" + token + "; Path=/api; Max-Age=60");
                    json = "{\"mode\":\"authenticated\",\"csrfToken\":\"" + token
                            + "\",\"user\":{\"id\":\"" + account.get() + "\",\"username\":\"same-name\"}}";
                }
                byte[] body = json.getBytes(StandardCharsets.UTF_8);
                if (body.length == 0) {
                    exchange.sendResponseHeaders(code, -1);
                    exchange.close();
                    return;
                }
                exchange.getResponseHeaders().add("Content-Type", json.startsWith("<") ? "text/html" : "application/json");
                exchange.sendResponseHeaders(code, body.length);
                try (OutputStream out = exchange.getResponseBody()) { out.write(body); }
            });
            server.start();
        }
        try {
            int first = stations[0].getAddress().getPort();
            int second = stations[1].getAddress().getPort();
            openStation(first);
            check(bridge.setFavorites(FAVORITE), "demo favorites");
            openStation(second);
            check("[]".equals(bridge.favorites()), "cross-station leak");
            openStation(first);
            check(!bridge.setFavorites(ids.toString()) && !bridge.setFavorites("[\"in1.p\",\"in1.p\"]")
                    && !bridge.setFavorites("[\"unlisted.p\"]") && !bridge.setFavorites(points.toString())
                    && FAVORITE.equals(bridge.favorites()), "invalid update changed favorites");
            ids.remove(0);
            check(bridge.setFavorites(ids.toString()) && ids.toString().equals(bridge.favorites()), "eight IDs");
            status.set(403);
            denial.set("<html>private-response</html>");
            send(first, 70, HISTORY + "1");
            expectDenial(70, 403);
            check(ids.toString().equals(bridge.favorites()), "history denial removed telemetry access");
            send(first, 73, "/api/telemetry");
            expectDenial(73, 403);
            check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "permission loss");
            status.set(200);
            send(first, 74, "/api/telemetry");
            expect(74, 200);
            check(bridge.setFavorites("[]") && saved.isEmpty(), "clear favorites");
            account.set("first-user");
            openStation(first);
            check(bridge.setFavorites(FAVORITE), "first user write");
            account.set("second-user");
            openStation(first);
            check("[]".equals(bridge.favorites()) && bridge.setFavorites(ids.toString()), "cross-account leak");
            account.set("first-user");
            openStation(first);
            check(FAVORITE.equals(bridge.favorites()), "first user's favorites changed");
            for (String body : new String[]{"", "<html>private-response</html>", "{\"private-response\":",
                    "{\"error\":\"private-response\"}"}) {
                status.set(401);
                denial.set(body);
                send(first, 75, "/api/telemetry");
                expectDenial(75, 401);
                check("[]".equals(bridge.favorites()) && !bridge.setFavorites("[]"), "expired account");
                status.set(200);
                openStation(first);
                check(FAVORITE.equals(bridge.favorites()), "denial erased stored favorites");
            }
            check(bridge.forgetStation() && saved.isEmpty(), "forget station");
        } finally {
            for (HttpServer server : stations) server.stop(0);
        }
        System.out.println("Demo favorites, limits, station and user isolation, permission loss and unbinding passed.");
    }

    private void expectDenial(int id, int status) throws Exception {
        JSONObject data = expect(id, status);
        check(data.length() == 1 && !data.getString("error").isEmpty()
                && !data.toString().contains("private-response"), "unsafe denial callback");
    }

    private void openStation(int port) throws Exception {
        bridge.clearSession();
        send(port, 71, StationPolicy.SESSION);
        expect(71, 200);
        send(port, 72, "/api/telemetry");
        expect(72, 200);
    }

    private void histories(int port) throws Exception {
        Set<Integer> pending = new HashSet<>();
        long start = System.nanoTime();
        for (int hours : HOURS) {
            pending.add(hours);
            send(port, hours, HISTORY + hours);
        }
        for (int i = 0; i < HOURS.length; i++) {
            JSONArray callback = receive();
            int id = callback.getInt(0);
            check(pending.remove(id) && callback.getInt(1) == 200, "wrong history status or request ID");
            String result = callback.getString(2);
            JSONObject data = new JSONObject(result);
            check("in1.p".equals(data.getString("point")), "wrong point");
            int samples = data.getJSONArray("samples").length();
            int bytes = result.getBytes(StandardCharsets.UTF_8).length;
            check(samples > 0 && bytes < 2 * 1024 * 1024, "invalid history payload");
            System.out.printf("%dh: %d samples, %d callback JSON bytes, %d ms%n",
                    id, samples, bytes, (System.nanoTime() - start) / 1_000_000);
        }
    }

    private void localChecks() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        ExecutorService executor = Executors.newFixedThreadPool(4);
        server.setExecutor(executor);
        CountDownLatch concurrent = new CountDownLatch(HOURS.length);
        server.createContext("/api/history", exchange -> {
            try {
                String query = exchange.getRequestURI().getRawQuery();
                if (query.startsWith("point=slow.p&")) {
                    Thread.sleep(10000); // client read timeout is 8 seconds
                    return;
                }
                byte[] body;
                if (query.startsWith("point=large.p&")) {
                    char[] padding = new char[2 * 1024 * 1024];
                    Arrays.fill(padding, 'x');
                    body = ("{\"pad\":\"" + new String(padding) + "\"}").getBytes(StandardCharsets.UTF_8);
                } else {
                    concurrent.countDown();
                    if (!concurrent.await(4, TimeUnit.SECONDS)) return;
                    body = "{\"point\":\"in1.p\",\"samples\":[{\"value\":0}]}".getBytes(StandardCharsets.UTF_8);
                }
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) { out.write(body); }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } finally {
                exchange.close();
            }
        });
        server.start();
        try {
            int port = server.getAddress().getPort();
            histories(port);
            send(port, 101, "/api/history?point=large.p&hours=1");
            send(port, 102, "/api/history?point=slow.p&hours=1");
            send(port, 103, HISTORY + "1&recent=1");
            Set<Integer> pending = new HashSet<>(Arrays.asList(101, 102, 103));
            while (!pending.isEmpty()) {
                JSONArray callback = receive();
                int id = callback.getInt(0);
                check(pending.remove(id) && callback.getInt(1) == 0, "expected bridge rejection");
                String error = new JSONObject(callback.getString(2)).getString("error");
                check(!error.isEmpty() && (id != 102 || error.contains("超时")), "wrong error");
            }
        } finally {
            server.stop(0);
            executor.shutdownNow();
        }
        System.out.println("Concurrent history reads, oversized reply, timeout and invalid query checks passed.");
    }

    public static void main(String[] args) throws Exception {
        StationPolicyTest.main(new String[0]);
        StationHistoryTest test = new StationHistoryTest();
        try {
            test.alarmChecks();
            test.orderPermissions();
            test.favoriteChecks();
            test.localChecks();
            if (Arrays.asList(args).contains("--session")) test.sessionChecks();
            if (Arrays.asList(args).contains("--live")) {
                System.out.println("Local demo station on port 18741:");
                test.histories(18741);
                test.send(18741, 400, StationPolicy.SESSION);
                test.expect(400, 200);
                test.send(18741, 401, StationPolicy.QUALITY);
                JSONObject quality = test.expect(401, 200);
                JSONArray channels = quality.getJSONArray("channels");
                check(channels.length() > 0 && channels.getJSONObject(0).getJSONArray("points").length() > 0,
                        "station coverage");
                test.send(18741, 402, StationPolicy.STATISTICS + "in1.p&days=1&hour=0");
                JSONObject stats = test.expect(402, 200);
                check(stats.getString("point").equals("in1.p") && stats.getLong("stepMs") == 60000
                        && stats.getJSONArray("buckets").length() <= 60, "hourly statistics");
                test.send(18741, 403, "/api/telemetry");
                String gateway = test.expect(403, 200).getJSONObject("delivery").getString("gatewayId");
                test.send(18741, 404, StationPolicy.EDGE_COLLECTION);
                JSONObject edge = test.expect(404, 200);
                check(gateway.equals(edge.getString("gatewayId")) && edge.has("backfill") && edge.has("outbox"),
                        "queue and telemetry must refer to the same station channel");
                System.out.println("Station minute coverage, hourly statistics and read-only queue passed.");
                test.send(18741, 595, StationPolicy.FEEDERS+"1");
                check(test.expect(595, 200).getJSONArray("devices").length()>0, "feeder evidence");
                test.send(18741, 596, StationPolicy.CIRCUIT+"in1&days=7");
                check("in1".equals(test.expect(596, 200).getString("device")), "selected circuit");
                test.send(18741, 505, StationPolicy.FIRE);
                JSONObject sensor = test.expect(505, 200).getJSONArray("sensors").getJSONObject(0);
                test.send(18741, 506, StationPolicy.FIRE + "?point=" + sensor.getString("id") + "&minutes=30");
                check(test.expect(506, 200).getJSONObject("trend").getString("id").equals(sensor.getString("id")),
                        "fire trend");
                test.send(18741, 507, StationPolicy.CAMERAS);
                JSONObject camera = test.expect(507, 200).getJSONArray("cameras").getJSONObject(0);
                String id = camera.getString("id");
                test.send(18741, 508, StationPolicy.VISION + "?camera=" + id);
                JSONObject track = test.expect(508, 200).getJSONObject("track");
                check(id.equals(track.getString("camera")) && track.getInt("frames") == camera.getInt("frames")
                        && test.bridge.patrolClip(id).length > 10000, "camera, track and clip must agree");
                test.bridge.clearSession();
                check(test.bridge.patrolClip(id) == null, "session cleared");
                System.out.println("Station fire trend, camera list, vision track and model media passed.");
            }
            check(test.callbacks.poll(200, TimeUnit.MILLISECONDS) == null, "duplicate callback");
        } finally {
            test.bridge.close();
        }
    }
}
