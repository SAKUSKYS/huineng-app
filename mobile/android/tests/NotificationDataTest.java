package cn.huinengkj.monitor;

import com.sun.net.httpserver.HttpServer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Host tests with synthetic API rows. They do not need a device, site or account. */
public final class NotificationDataTest {
    private static void check(boolean condition, String test) {
        if (!condition) throw new AssertionError(test);
    }

    private static JSONObject order(int id, int revision, String owner) throws JSONException {
        return new JSONObject().put("id", "WO-" + id).put("revision", revision)
                .put("assignee", owner).put("status", "pending");
    }

    private static JSONObject plan(int id, int revision, LocalDate day) throws JSONException {
        long due = day.atTime(17, 30).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        return new JSONObject().put("id", "IP-" + id).put("revision", revision)
                .put("nextDue", due).put("active", true);
    }

    private static void assignments() throws JSONException {
        AlarmTasks tasks = new AlarmTasks();
        JSONArray initial = new JSONArray().put(order(1, 1, " person ")).put(order(2, 1, "甲班"))
                .put(order(3, 1, "person").put("status", "completed")).put(order(4, 1, ""))
                .put(order(5, 1, "person2")).put(order(6, 1, "甲班2"));
        check(tasks.orders(initial, "person", "甲班") == 2, "only exact current user/name and open orders");
        check(tasks.orders(initial, "person", "甲班") == 0, "same list");
        check(tasks.orders(new JSONArray(), "person", "甲班") == 0, "temporary empty feed");
        check(tasks.orders(initial, "person", "甲班") == 0, "reconnect");
        JSONArray same = new JSONArray().put(order(1, 2, "person").put("status", "in_progress"));
        check(tasks.orders(same, "person", "甲班") == 0, "revision alone is not an assignment");
        check(tasks.orders(new JSONArray().put(order(1, 3, "other")), "person", "甲班") == 0, "reassigned");
        check(tasks.orders(same, "person", "甲班") == 0, "ignored older reply");
        check(tasks.orders(new JSONArray().put(order(1, 4, "person")), "person", "甲班") == 1, "assigned back");
        check(tasks.orders(new JSONArray().put(order(7, 1, "person")).put(false), "person", "") == -1,
                "reject incomplete order snapshot");
        check(tasks.orders(new JSONArray().put(order(7, 1, "person")), "person", "") == 1,
                "malformed snapshot did not consume assignment");
        check(new AlarmTasks().orders(initial, "person2", "") == 1, "separate account");
    }

    private static void inspections() throws JSONException {
        AlarmTasks tasks = new AlarmTasks();
        LocalDate day = LocalDate.of(2026, 12, 31);
        JSONArray list = new JSONArray().put(plan(1, 1, day)).put(plan(2, 1, day.minusDays(10)))
                .put(plan(3, 1, day.plusDays(1))).put(plan(4, 1, day).put("active", false));
        check(tasks.plans(list, day) == 2, "due today and overdue, excluding paused and future");
        check(tasks.plans(list, day) == 0, "once per due date");
        check(tasks.plans(list, day.plusDays(1)) == 1, "midnight with unchanged revision");
        check(tasks.plans(new JSONArray().put(plan(1, 2, day).put("active", false)), day) == 0, "pause");
        check(tasks.plans(new JSONArray().put(plan(1, 3, day)), day) == 0, "resume does not replay");
        check(tasks.plans(new JSONArray().put(plan(1, 4, day.plusDays(2))), day.plusDays(2)) == 1,
                "next occurrence");
        check(tasks.plans(new JSONArray().put(plan(5, 1, day)).put(new JSONObject()), day) == -1, "bad plan");
        check(tasks.plans(new JSONArray().put(plan(5, 1, day)), day) == 1, "atomic plan list validation");
    }

    private static void widget() throws JSONException {
        WidgetSnapshot card = new WidgetSnapshot();
        long now = 1_800_000_000_000L;
        JSONObject p = new JSONObject().put("id", "in1.p").put("unit", "kW").put("quality", "good")
                .put("value", 0).put("time", now - 500).put("gatewayId", "left");
        JSONObject link = new JSONObject().put("sentAt", now - 500).put("connected", true)
                .put("gatewayId", "left").put("lastReceivedAt", now - 300).put("staleMs", 8000);
        JSONObject data = new JSONObject().put("points", new JSONArray().put(p)).put("delivery", link)
                .put("source", "simulation").put("site", new JSONObject().put("name", "样站"));
        card.telemetry(data, now);
        check(card.load == 0 && card.received == now - 300 && card.loadUntil == now + 7500,
                "zero is numeric, freshness follows gateway watchdog");
        check("样站".equals(card.site) && "网关上报".equals(card.source), "site and source");
        card.alarms(3, now);
        card.fail(WidgetSnapshot.TELEMETRY, false);
        check(card.loadUntil == 0 && card.load == 0 && card.received == now - 300 && card.alarms == 3,
                "disconnect preserves time/value and independent alarm state");
        p.put("value", JSONObject.NULL).put("quality", "stale").put("lastValid",
                new JSONObject().put("value", 42.6).put("time", now - 90000));
        card.telemetry(data, now);
        check(card.load == 42.6 && card.loadUntil == 0, "last valid value is stale");
        p.put("quality", "good").put("value", 8);
        JSONObject group = new JSONObject().put("connected", true).put("channels",
                new JSONArray().put(link.put("connected", false)));
        card.telemetry(data.put("delivery", group), now);
        check(card.loadUntil == 0, "another online channel cannot restore the stopped feeder");
        card.telemetry(data.put("delivery", link.put("connected", true)), now + 10000);
        check(card.loadUntil == 0, "old frame");
        card.telemetry(data.put("energy", new JSONObject().put("loadKw", 19.4).put("timestamp", now)), now);
        check(card.load == 19.4 && card.loadUntil > now, "explicit site load takes priority");
        data.remove("energy");
        data.put("points", new JSONArray()).put("delivery", link.put("connected", false));
        card.telemetry(data, now + 2000);
        check(card.load == 19.4 && card.loadUntil == 0 && card.received == now - 300,
                "offline gateway retains last authorized load and receipt time");
        link.put("connected", true);
        card.telemetry(data.put("points", new JSONArray().put(p.put("id", "pv1.p"))), now);
        check(card.load == null && card.loadUntil == 0, "do not substitute generator output");
        card.fail(StationPolicy.ALARMS, false);
        check(card.alarmsUntil == 0 && card.alarms == 3 && card.checked == now, "stale alarm count");
        card.fail(StationPolicy.ALARMS, true);
        card.fail(WidgetSnapshot.TELEMETRY, true);
        check(card.alarms == null && card.load == null && card.checked == 0 && card.received == 0
                && !"样站".equals(card.site), "revocation clears the card");
    }

    private static void widgetHistory() throws JSONException {
        WidgetSnapshot card = new WidgetSnapshot();
        long now = 1_800_000_000_000L;
        JSONObject site = new JSONObject().put("name", "样站").put("instanceId", "one");
        JSONObject point = new JSONObject().put("id", "in1.p").put("unit", "kW").put("quality", "good")
                .put("gatewayId", "left");
        JSONObject data = new JSONObject().put("points", new JSONArray().put(point))
                .put("source", "simulation").put("site", site);
        for (int i = 0; i < 40; i++) {
            now += 1000;
            point.put("time", now).put("value", 40 - i);
            card.telemetry(data, now);
        }
        card.telemetry(data, now);
        WidgetSnapshot.Sample[] history = card.trend(now);
        check(history.length == 30 && history[0].value == 30 && history[29].at == now,
                "desktop trend is bounded and repeated frames do not add history");
        point.put("value", 0);
        card.telemetry(data, now);
        check(card.trend(now)[29].value == 0, "same timestamp replaces value");
        point.put("gatewayId", "right").put("time", ++now);
        card.telemetry(data, now);
        check(card.trend(now).length == 1, "gateway change clears history");
        point.put("time", ++now);
        card.telemetry(data.put("source", "ingest"), now);
        check(card.trend(now).length == 1, "source change clears history");
        site.put("instanceId", "two");
        point.put("time", ++now);
        card.telemetry(data, now);
        check(card.trend(now).length == 1, "station ID isolates identical display names");
        card.telemetry(data.put("energy", new JSONObject().put("loadKw", 19.4).put("timestamp", ++now)), now);
        check(card.trend(now).length == 1, "do not connect different meters");
        card.fail(WidgetSnapshot.TELEMETRY, false);
        check(card.trend(now).length == 0 && card.load == 19.4, "disconnect hides chart but keeps previous load");
        card.telemetry(data, now);
        check(card.trend(now).length == 1 && card.trend(now + 60_000).length == 0, "history expires with load");
        card.telemetry(data, now);
        card.fail(WidgetSnapshot.TELEMETRY, true);
        check(card.trend(now).length == 0 && card.load == null, "revocation clears history and load");
    }

    private static void activeAlarms() throws JSONException {
        AlarmDelta delta = new AlarmDelta();
        JSONObject active = new JSONObject().put("id", "one").put("start", 9)
                .put("end", JSONObject.NULL).put("level", 1);
        JSONObject ended = new JSONObject(active.toString()).put("id", "two").put("end", 10);
        JSONArray list = new JSONArray().put(active).put(active).put(ended);
        check(delta.update(list, 3).isEmpty() && delta.activeCount() == 1, "active count ignores minimum and duplicates");
        check(delta.update(list.put(false), 1) == null && delta.activeCount() == 1, "invalid list preserves count");
        check(delta.update(new JSONArray(), 1).isEmpty() && delta.activeCount() == 0, "confirmed zero alarms");
    }

    private static void bridge(String version, String expectedHeader) throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        String cursor = "1234567890abcdef1234567890abcdef";
        AtomicInteger status = new AtomicInteger(200), requests = new AtomicInteger();
        AtomicInteger identified = new AtomicInteger();
        server.createContext("/api/", exchange -> {
            requests.incrementAndGet();
            com.sun.net.httpserver.Headers headers = exchange.getRequestHeaders();
            if ("Huineng-Android".equals(headers.getFirst("User-Agent"))
                    && (expectedHeader == null ? !headers.containsKey("X-Huineng-App")
                        : java.util.Collections.singletonList(expectedHeader).equals(headers.get("X-Huineng-App"))))
                identified.incrementAndGet();
            int code = 200;
            String response;
            switch (exchange.getRequestURI().getPath()) {
                case "/api/session": response = "{\"mode\":\"demo\"}"; break;
                case "/api/alarms": response = "{\"events\":[{\"id\":\"simulation-1\"}]}"; break;
                case "/api/workorders": response = "{\"orders\":[],\"devices\":[]}"; break;
                case "/api/inspections": response = "{\"plans\":[],\"devices\":[]}"; break;
                case "/api/telemetry": response = "{\"points\":[{\"id\":\"in1.p\"}]}"; break;
                case "/api/field-events":
                    code = status.get();
                    response = "{\"cursor\":\"" + cursor + "\"}";
                    break;
                default: code = 500; response = "{}";
            }
            byte[] body = response.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(code, body.length);
            try (OutputStream stream = exchange.getResponseBody()) { stream.write(body); }
        });
        server.start();
        BlockingQueue<String> callbacks = new LinkedBlockingQueue<>();
        AtomicReference<String> account = new AtomicReference<>();
        Set<String> reads = new HashSet<>();
        StationBridge bridge = new StationBridge(true, version, callbacks::add, null, ignored -> {});
        bridge.watch = new StationBridge.AlertSink() {
            @Override public void session(String key, JSONObject user, boolean alarms, boolean work,
                                          boolean plans, long expires) {
                account.set(key);
            }
            @Override public void clear() { account.set(null); }
            @Override public boolean wants(String path, boolean background) {
                return background || StationPolicy.ORDERS.equals(path) || StationPolicy.PLANS.equals(path);
            }
            @Override public void accept(String key, JSONArray events) {
                if (key.equals(account.get()) && events.length() == 1) reads.add(StationPolicy.ALARMS);
            }
            @Override public void feed(String key, String path, JSONObject data, int code) {
                if (key.equals(account.get()) && code == 200) reads.add(path);
            }
        };
        try {
            JSONObject get = new JSONObject().put("method", "GET").put("body", JSONObject.NULL)
                    .put("origin", "http://127.0.0.1:" + server.getAddress().getPort());
            bridge.request(get.put("id", 1).put("path", StationPolicy.SESSION).toString());
            check(callbacks.poll(5, TimeUnit.SECONDS) != null && account.get() != null, "verified subscription");
            for (boolean background : new boolean[]{false, true}) {
                reads.clear();
                CompletableFuture<Boolean> finished = new CompletableFuture<>();
                bridge.pollAlarms(background, () -> finished.complete(true));
                finished.get(5, TimeUnit.SECONDS);
                Set<String> expected = new HashSet<>(Arrays.asList(StationPolicy.ORDERS, StationPolicy.PLANS));
                if (background) expected.addAll(Arrays.asList(StationPolicy.ALARMS, WidgetSnapshot.TELEMETRY));
                check(expected.equals(reads) && callbacks.isEmpty(), "native-only foreground/background reads");
            }
            bridge.request(get.put("id", 2).put("path", StationPolicy.DETAIL + "simulation-1").toString());
            String reply = callbacks.poll(5, TimeUnit.SECONDS);
            check(reply != null && reply.startsWith("window.onHuinengResponse(2,403,"),
                    "background reads must not change interactive access");
            CompletableFuture<String> first = new CompletableFuture<>(), old = new CompletableFuture<>();
            bridge.waitEvents("", first::complete);
            check(cursor.equals(first.get(5, TimeUnit.SECONDS)), "initial cursor");
            status.set(404);
            bridge.waitEvents(cursor, old::complete);
            check("".equals(old.get(5, TimeUnit.SECONDS)), "legacy station fallback");
            status.set(401);
            bridge.waitEvents(cursor, ignored -> {});
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (account.get() != null && System.nanoTime() < deadline) Thread.sleep(10);
            check(account.get() == null, "unauthorized event stream clears the session");
            check(identified.get() == requests.get(), "station version header on session, polling and event requests");
            int before = requests.get();
            CompletableFuture<Boolean> empty = new CompletableFuture<>();
            bridge.pollAlarms(true, () -> empty.complete(true));
            check(empty.get(5, TimeUnit.SECONDS) && requests.get() == before, "no automatic login");
        } finally {
            bridge.close();
            server.stop(0);
        }
    }

    public static void main(String[] args) throws Exception {
        assignments();
        inspections();
        widget();
        widgetHistory();
        activeAlarms();
        bridge("12.4.68", "android/12.4.68");
        bridge(null, null);
        bridge("1.2.3\r\nDevice: private", null);
        System.out.println("Reminders: assignments, dates, widget, background reads and subscription passed.");
    }
}
