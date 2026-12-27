package cn.huinengkj.monitor;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

import static cn.huinengkj.monitor.StationPolicy.*;
import static cn.huinengkj.monitor.WidgetSnapshot.TELEMETRY;

/** Independent opt-ins per account and site. The bridge remains the only source of station data. */
public final class AlarmWatch implements StationBridge.AlertSink {
    private static final String CHANNEL = "station_events", WORK = "station_orders", VISIT = "station_plans";
    private static final int PERMISSION = 821;
    private static final int INDIVIDUAL_LIMIT = 4;
    private static final String[] LEVEL = {"", "普通", "严重", "紧急"};
    private final Activity activity;
    private final NotificationManager messages;
    private final SharedPreferences preferences;
    private final BiConsumer<Boolean, Runnable> request;
    private final BiConsumer<String, Consumer<String>> events;
    private final Consumer<String> deliver;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<String> unavailable = new HashSet<>();
    private AlarmReminders reminders = new AlarmReminders();
    private AlarmTasks jobs = new AlarmTasks(), visits = new AlarmTasks();
    private WidgetSnapshot snapshot = new WidgetSnapshot();
    private String scope, nonce, username = "", name = "", duty, dutyMessage = "";
    private boolean visible, scheduled, closed, denied, canAlarm, canOrder, canPlan, canPower;
    private boolean orders, plans, share, widget;
    private int minimum, sequence, pendingLevel;
    private String pending;
    private long lastCheck, expires;

    AlarmWatch(Activity activity, BiConsumer<Boolean, Runnable> poll,
               BiConsumer<String, Consumer<String>> events, Consumer<String> deliver) {
        this.activity = activity;
        this.request = poll;
        this.events = events;
        this.deliver = deliver;
        preferences = activity.getSharedPreferences("site_binding", Context.MODE_PRIVATE);
        messages = activity.getSystemService(NotificationManager.class);
        AlarmJob.attach(activity, this);
        channel(CHANNEL, "站点告警", NotificationManager.IMPORTANCE_HIGH);
        channel(WORK, "工单指派", NotificationManager.IMPORTANCE_DEFAULT);
        channel(VISIT, "巡检到期", NotificationManager.IMPORTANCE_DEFAULT);
        channel(DutyService.CHANNEL, "在岗状态", NotificationManager.IMPORTANCE_LOW);
        dismiss(null);
        widget = StationWidget.installed(activity);
        renderWidget();
    }

    private void channel(String id, String name, int importance) {
        NotificationChannel channel = new NotificationChannel(id, name, importance);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        messages.createNotificationChannel(channel);
    }

    private void dismiss(String channel) {
        if (!AlarmJob.current(this)) return;
        for (StatusBarNotification item : messages.getActiveNotifications()) {
            String tag = item.getTag();
            if (channel != null ? channel.equals(tag) : CHANNEL.equals(tag) || WORK.equals(tag) || VISIT.equals(tag))
                messages.cancel(tag, item.getId());
        }
    }

    private boolean needsPermission() {
        return Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED;
    }

    private boolean allowed(String channel) {
        if (needsPermission() || !messages.areNotificationsEnabled()) return false;
        NotificationChannel info = messages.getNotificationChannel(channel);
        return info != null && info.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    private boolean hasAlerts() {
        return (minimum > 0 && allowed(CHANNEL)) || (orders && allowed(WORK)) || (plans && allowed(VISIT));
    }

    private boolean live() {
        return !closed && AlarmJob.current(this) && scope != null && expires > SystemClock.elapsedRealtime();
    }

    private void changed() {
        if (!closed && visible) deliver.accept("window.onHuinengAlerts && window.onHuinengAlerts()");
    }

    @JavascriptInterface public synchronized String status() {
        boolean enabled = hasAlerts();
        boolean blocked = denied && needsPermission() || !needsPermission() &&
                (!messages.areNotificationsEnabled() || canAlarm && !allowed(CHANNEL)
                || canOrder && !allowed(WORK) || canPlan && !allowed(VISIT) || !allowed(DutyService.CHANNEL));
        try {
            return new JSONObject().put("ready", live()).put("level", minimum)
                    .put("alarm", canAlarm && live() ? reminders.status(System.currentTimeMillis())
                            .put("offline", unavailable.contains(ALARMS)) : null)
                    .put("canAlarm", canAlarm).put("canOrder", canOrder).put("canPlan", canPlan)
                    .put("orders", orders).put("plans", plans).put("enabled", enabled)
                    .put("allowed", allowed(CHANNEL)).put("blocked", blocked)
                    .put("scheduled", scheduled).put("pending", pending != null)
                    .put("lastCheck", lastCheck).put("offline", !unavailable.isEmpty())
                    .put("widget", share).put("installed", widget)
                    .put("dutyAllowed", enabled && allowed(DutyService.CHANNEL))
                    .put("duty", duty != null).put("dutyMessage", dutyMessage).toString();
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
    }

    @JavascriptInterface public synchronized void configure(int level) {
        if (level >= 0 && level <= 3) chooseLater(CHANNEL, level);
    }

    @JavascriptInterface public synchronized void configureQuiet(boolean enabled, int start, int end, boolean urgent) {
        if (!live() || !visible || !canAlarm || pending != null || minimum == 0) return;
        if (reminders.configure(enabled, start, end, urgent)) {
            preferences.edit().putBoolean("quiet." + scope, enabled)
                    .putInt("quietStart." + scope, start).putInt("quietEnd." + scope, end)
                    .putBoolean("quietUrgent." + scope, urgent).apply();
        }
        changed();
    }

    @JavascriptInterface public synchronized void configureTask(String kind, boolean enabled) {
        if ("orders".equals(kind)) chooseLater(WORK, enabled ? 1 : 0);
        if ("plans".equals(kind)) chooseLater(VISIT, enabled ? 1 : 0);
    }

    private void chooseLater(String channel, int level) {
        if (!live() || !visible || pending != null) return;
        String session = nonce;
        main.post(() -> choose(session, channel, level));
    }

    private synchronized void choose(String session, String channel, int level) {
        if (!session.equals(nonce) || !live() || !visible || pending != null
                || CHANNEL.equals(channel) && !canAlarm || WORK.equals(channel) && !canOrder
                || VISIT.equals(channel) && !canPlan) return;
        if (level > 0 && needsPermission()) {
            pending = channel;
            pendingLevel = level;
            activity.requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, PERMISSION);
            changed();
            return;
        }
        if (level == 0 || allowed(channel)) {
            String key;
            if (CHANNEL.equals(channel)) {
                minimum = level;
                key = "alertLevel.";
            } else if (WORK.equals(channel)) {
                orders = level != 0;
                key = "orderAlerts.";
                if (!orders) jobs = new AlarmTasks();
            } else {
                plans = level != 0;
                key = "planAlerts.";
                if (!plans) visits = new AlarmTasks();
            }
            if (level == 0) {
                preferences.edit().remove(key + scope).apply();
                dismiss(channel);
            } else preferences.edit().putInt(key + scope, level).apply();
        }
        reconcile();
        changed();
    }

    synchronized void permissions(int code) {
        if (code != PERMISSION || pending == null) return;
        String channel = pending;
        pending = null;
        denied = needsPermission();
        if (!denied && live()) choose(nonce, channel, pendingLevel);
        else changed();
    }

    @JavascriptInterface public synchronized void settings() {
        if (!live() || !visible) return;
        main.post(() -> {
            try {
                activity.startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()));
            } catch (ActivityNotFoundException unsupported) {
                // A vendor ROM without this settings page can still use the in-app off switch.
            }
        });
    }

    @Override public synchronized void session(String key, JSONObject user, boolean alarms,
                                                boolean work, boolean inspections, long until) {
        if (closed || !AlarmJob.current(this)) return;
        if (key == null || until <= SystemClock.elapsedRealtime()) { clear(); return; }
        if (!key.equals(scope)) {
            clear();
            scope = key;
            nonce = UUID.randomUUID().toString();
        }
        expires = until;
        main.removeCallbacks(expire);
        if (until != Long.MAX_VALUE) main.postDelayed(expire, until - SystemClock.elapsedRealtime());
        username = user == null ? "" : user.optString("username", "").trim();
        name = user == null || !(user.opt("name") instanceof String) ? "" : user.optString("name").trim();
        canAlarm = alarms;
        canOrder = work && !username.isEmpty();
        canPlan = inspections;
        canPower = true;
        int stored = preferences.getInt("alertLevel." + scope, 0);
        minimum = canAlarm && stored >= 1 && stored <= 3 ? stored : 0;
        orders = canOrder && preferences.getInt("orderAlerts." + scope, 0) == 1;
        plans = canPlan && preferences.getInt("planAlerts." + scope, 0) == 1;
        share = preferences.getBoolean("widget." + scope, false);
        if (!canAlarm) revoke(ALARMS);
        else reminders.configure(preferences.getBoolean("quiet." + scope, false),
                preferences.getInt("quietStart." + scope, reminders.start),
                preferences.getInt("quietEnd." + scope, reminders.end),
                preferences.getBoolean("quietUrgent." + scope, true));
        if (!canOrder) revoke(ORDERS);
        if (!canPlan) revoke(PLANS);
        renderWidget();
        reconcile();
        changed();
    }

    private void revoke(String path) {
        if (ALARMS.equals(path)) {
            canAlarm = false;
            minimum = 0;
            reminders = new AlarmReminders();
            dismiss(CHANNEL);
        } else if (ORDERS.equals(path)) {
            canOrder = orders = false;
            jobs = new AlarmTasks();
            dismiss(WORK);
        } else if (PLANS.equals(path)) {
            canPlan = plans = false;
            visits = new AlarmTasks();
            dismiss(VISIT);
        } else if (TELEMETRY.equals(path)) canPower = false;
        unavailable.remove(path);
        snapshot.fail(path, true);
    }

    @Override public synchronized boolean wants(String path, boolean background) {
        if (!live()) return false;
        if (ORDERS.equals(path)) return orders && allowed(WORK);
        if (PLANS.equals(path)) return plans && allowed(VISIT);
        if (background && ALARMS.equals(path)) return canAlarm && (share && widget || minimum > 0 && allowed(CHANNEL));
        return background && TELEMETRY.equals(path) && canPower && widget && share;
    }

    @Override public synchronized void accept(String key, JSONArray events) {
        if (!live() || !scope.equals(key) || !canAlarm) return;
        long now = System.currentTimeMillis();
        List<AlarmDelta.Event> eventsToShow = reminders.update(events, minimum, minimum > 0 && allowed(CHANNEL), now);
        if (eventsToShow == null) {
            feed(key, ALARMS, null, 0);
            return;
        }
        lastCheck = now;
        unavailable.remove(ALARMS);
        if (share && widget) {
            snapshot.alarms(reminders.activeCount(), lastCheck);
            queueWidget();
        }
        if (!eventsToShow.isEmpty()) notifyEvents(eventsToShow);
        if (minimum > 0) changed();
    }

    @Override public synchronized void feed(String key, String path, JSONObject data, int status) {
        if (!live() || !scope.equals(key)) return;
        boolean ok = status == 200 && data != null && !ALARMS.equals(path);
        if (status == 403 || status == 404) {
            if (ALARMS.equals(path) && !canAlarm || ORDERS.equals(path) && !canOrder
                    || PLANS.equals(path) && !canPlan || TELEMETRY.equals(path) && !canPower) return;
            revoke(path);
            reconcile();
            changed();
        } else if (ok && ORDERS.equals(path) && orders && allowed(WORK)) {
            int count = jobs.orders(data.optJSONArray("orders"), username, name);
            ok = count >= 0;
            if (count > 0) post(WORK, "ORDERS", "有 " + count + " 项工单指派给你", "点按查看站点工单", System.currentTimeMillis());
        } else if (ok && PLANS.equals(path) && plans && allowed(VISIT)) {
            int count = visits.plans(data.optJSONArray("plans"), LocalDate.now());
            ok = count >= 0;
            if (count > 0) post(VISIT, "PLANS", "有 " + count + " 项巡检到期", "点按查看巡检计划", System.currentTimeMillis());
        } else if (ok && TELEMETRY.equals(path) && share && widget) {
            canPower = true;
            snapshot.telemetry(data, System.currentTimeMillis());
        }
        if (ok) {
            unavailable.remove(path);
            if (ORDERS.equals(path) || PLANS.equals(path)) lastCheck = System.currentTimeMillis();
        } else if (status != 403 && status != 404) {
            unavailable.add(path);
            if (ALARMS.equals(path)) changed();
            snapshot.fail(path, status >= 400 && status < 500);
        }
        if (share && widget && (TELEMETRY.equals(path) || ALARMS.equals(path))) {
            if (ok) queueWidget();
            else renderWidget();
        }
    }

    private void notifyEvents(List<AlarmDelta.Event> batch) {
        // Bound binder calls after an outage. The full list stays available in the app.
        batch.sort((left, right) -> left.level != right.level
                ? Integer.compare(right.level, left.level) : Long.compare(right.start, left.start));
        int count = Math.min(batch.size(), INDIVIDUAL_LIMIT);
        boolean submitted = false;
        for (int i = 0; i < count; i++) {
            AlarmDelta.Event alarm = batch.get(i);
            boolean ok = notifyItem(CHANNEL, "ALARMS", LEVEL[alarm.level] + "告警", "点按查看站点告警记录", alarm.start, false);
            submitted |= ok;
            reminders.record(1, ok);
        }
        if (batch.size() > count) {
            int[] more = new int[4];
            for (int i = count; i < batch.size(); i++) more[batch.get(i).level]++;
            boolean ok = notifyItem(CHANNEL, "ALARMS", "另有 " + (batch.size() - count) + " 条新告警",
                    "紧急 " + more[3] + " · 严重 " + more[2] + " · 普通 " + more[1], lastCheck, false);
            submitted |= ok;
            reminders.record(batch.size() - count, ok);
        }
        if (submitted) group(CHANNEL, "ALARMS", lastCheck);
    }

    @JavascriptInterface public synchronized void preview() {
        if (!live() || !visible) return;
        long now = System.currentTimeMillis();
        if (minimum > 0 && allowed(CHANNEL)) post(CHANNEL, "ALARMS", "告警通知预览", "点按打开告警列表", now);
        else if (orders && allowed(WORK)) post(WORK, "ORDERS", "工单通知预览", "点按打开工单列表", now);
        else if (plans && allowed(VISIT)) post(VISIT, "PLANS", "巡检通知预览", "点按打开巡检计划", now);
    }

    private void post(String channel, String page, String title, String message, long time) {
        if (notifyItem(channel, page, title, message, time, false)) group(channel, page, time);
    }

    private void group(String channel, String page, long time) {
        // Use one silent, replaceable summary for the channel. No cached unread count
        // survives the user dismissing an individual notification in the system tray.
        String title = CHANNEL.equals(channel) ? "站点告警" : WORK.equals(channel) ? "工单指派" : "巡检到期";
        notifyItem(channel, page, title, "点按查看全部记录", time, true);
    }

    private boolean notifyItem(String channel, String page, String title, String message, long time, boolean summary) {
        if (!live()) return false;
        // The OS receives no credentials, record IDs, free text or arbitrary destination.
        Notification notification = new Notification.Builder(activity, channel)
                .setSmallIcon(R.drawable.ic_alarm).setColor(0xff2378cd)
                .setWhen(time).setShowWhen(true).setContentTitle(title).setContentText(message)
                .setGroup("huineng." + channel).setGroupSummary(summary).setOnlyAlertOnce(summary)
                .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_EVENT)
                .setTimeoutAfter(Math.min(86_400_000, Math.max(1, expires - SystemClock.elapsedRealtime())))
                .setContentIntent(StationWidget.open(activity, nonce, page)).setAutoCancel(true).build();
        try {
            messages.notify(channel, summary ? 0 : ++sequence, notification);
            return true;
        } catch (SecurityException revoked) {
            reconcile();
            return false;
        }
    }

    synchronized PendingIntent settingsIntent() {
        return StationWidget.open(activity, nonce, "PROFILE");
    }

    synchronized void open(Intent intent) {
        if (!live() || intent == null || !nonce.equals(intent.getStringExtra("session"))) return;
        String action = intent.getAction();
        String page;
        if ("cn.huinengkj.monitor.ALARMS".equals(action) && minimum > 0
                || "cn.huinengkj.monitor.WIDGET_ALARMS".equals(action) && canAlarm && share) page = "alarms";
        else if ("cn.huinengkj.monitor.ORDERS".equals(action) && orders) page = "orders";
        else if ("cn.huinengkj.monitor.PLANS".equals(action) && plans) page = "plans";
        else if ("cn.huinengkj.monitor.PROFILE".equals(action) && duty != null) page = "profile";
        else if ("cn.huinengkj.monitor.HOME".equals(action)) page = share ? "overview" : "profile";
        else return;
        deliver.accept("window.onHuinengReminder && window.onHuinengReminder('" + page + "')");
    }

    @JavascriptInterface public synchronized void showWidget(boolean value) {
        if (!live() || !visible) return;
        share = value;
        preferences.edit().putBoolean("widget." + scope, value).apply();
        widgetChanged();
    }

    @JavascriptInterface public synchronized void pinWidget() {
        if (!live() || !visible || !share) return;
        String id = nonce;
        main.post(() -> {
            synchronized (AlarmWatch.this) {
                if (!id.equals(nonce) || !live() || !visible || !share) return;
                try {
                    if (StationWidget.pin(activity)) return;
                } catch (RuntimeException unavailable) {
                    // Some launchers expose the API and refuse the request.
                }
                deliver.accept("window.onHuinengPinUnavailable && window.onHuinengPinUnavailable()");
            }
        });
    }

    synchronized void widgetChanged() {
        if (!AlarmJob.current(this)) return;
        widget = StationWidget.installed(activity);
        if (!widget || !share) snapshot = new WidgetSnapshot();
        renderWidget();
        reconcile();
        changed();
        if (widget && share && live()) main.post(() -> poll(true, () -> {}));
    }

    private final Runnable redraw = this::renderWidget;

    // The telemetry and alarm GETs usually finish together. Publish a single
    // RemoteViews update when possible. Revocations and failures bypass this delay.
    private void queueWidget() {
        main.removeCallbacks(redraw);
        main.postDelayed(redraw, 120);
    }

    synchronized void reviewWidget() {
        expireSession();
        renderWidget();
        scheduleWidgetCheck();
    }

    private void scheduleWidgetCheck() {
        if (AlarmJob.current(this)) StationWidget.scheduleCheck(activity, live() && widget && share ? expires : 0);
    }

    private synchronized void renderWidget() {
        main.removeCallbacks(redraw);
        if (!widget || !AlarmJob.current(this)) return;
        boolean enabled = live() && share;
        StationWidget.render(activity, live() ? nonce : null, enabled ? snapshot : null);
        if (!enabled) return;
        long now = System.currentTimeMillis(), next = Long.MAX_VALUE;
        if (snapshot.loadUntil > now) next = snapshot.loadUntil;
        if (snapshot.alarmsUntil > now) next = Math.min(next, snapshot.alarmsUntil);
        if (next < Long.MAX_VALUE) main.postDelayed(redraw, next - now);
    }

    @JavascriptInterface public synchronized void duty(boolean value) {
        if (!live() || !visible) return;
        String id = nonce;
        main.post(() -> setDuty(id, value));
    }

    private synchronized void setDuty(String id, boolean value) {
        if (!id.equals(nonce) || !live() || !visible) return;
        if (!value) stopDuty();
        else if (duty == null && hasAlerts() && allowed(DutyService.CHANNEL)) {
            duty = UUID.randomUUID().toString();
            dutyMessage = "正在连接站点";
            try {
                activity.startForegroundService(new Intent(activity, DutyService.class).putExtra("ticket", duty));
            } catch (RuntimeException restricted) {
                duty = null;
                dutyMessage = "系统限制了在岗提醒";
            }
        }
        reconcile();
        changed();
    }

    private void stopDuty() {
        if (duty == null) return;
        duty = null;
        dutyMessage = "";
        main.post(this::cancelEvents);
        if (AlarmJob.current(this)) activity.stopService(new Intent(activity, DutyService.class));
    }

    synchronized boolean onDuty(String id) {
        return id != null && id.equals(duty) && live() && hasAlerts() && allowed(DutyService.CHANNEL);
    }

    synchronized void dutyStatus(String id, String status) {
        if (id == null || !id.equals(duty)) return;
        dutyMessage = status;
        changed();
    }

    synchronized void dutyEnded(String id, String reason) {
        if (id == null || !id.equals(duty)) return;
        duty = null;
        dutyMessage = reason;
        main.post(this::cancelEvents);
        reconcile();
        changed();
    }

    // Never invoke the synchronized bridge while holding this monitor. The bridge can
    // revoke this watch from a worker thread while a service is waiting for a response.
    void listen(String cursor, Consumer<String> done) {
        events.accept(cursor, done);
    }

    private void cancelEvents() {
        synchronized (this) {
            if (duty != null) return;
        }
        events.accept(null, ignored -> {});
    }

    void poll(boolean background, Runnable done) {
        synchronized (this) {
            if (!live() || !(hasAlerts() || share && widget)) {
                done.run();
                return;
            }
        }
        request.accept(background, done);
    }

    private final Runnable tick = this::foregroundCheck;
    private final Runnable catchUp = () -> check(() -> {});
    private final Runnable expire = this::expireSession;

    private synchronized void expireSession() {
        if (scope != null && !live()) clear();
    }

    private void foregroundCheck() {
        synchronized (this) {
            if (!live() || !visible || duty != null || !(orders || plans)) return;
            main.postDelayed(tick, 60_000);
        }
        poll(false, this::changedAfterCheck);
    }

    private synchronized void changedAfterCheck() {
        changed();
    }

    private void reconcile() {
        main.removeCallbacks(tick);
        main.removeCallbacks(catchUp);
        scheduleWidgetCheck();
        if (!live() || !hasAlerts() && !(share && widget)) {
            if (scheduled) AlarmJob.stop(activity, this);
            scheduled = false;
        } else if (!scheduled) scheduled = AlarmJob.schedule(activity, this);
        if (duty != null && !onDuty(duty)) stopDuty();
        if (live() && duty == null) {
            if (visible && (orders || plans)) main.postDelayed(tick, 500);
            else if (!visible && scheduled) main.postDelayed(catchUp, 30_000);
        }
    }

    synchronized void resume() {
        visible = true;
        expireSession();
        reconcile();
        changed();
    }

    synchronized void background() {
        visible = false;
        reconcile();
    }

    void check(Runnable done) {
        synchronized (this) {
            expireSession();
            if (closed || visible || !scheduled) {
                done.run();
                return;
            }
        }
        poll(true, done);
    }

    @Override public synchronized void clear() {
        main.removeCallbacksAndMessages(null);
        stopDuty();
        scope = nonce = pending = null;
        username = name = dutyMessage = "";
        minimum = pendingLevel = 0;
        expires = lastCheck = 0;
        canAlarm = canOrder = canPlan = canPower = orders = plans = share = false;
        unavailable.clear();
        reminders = new AlarmReminders();
        jobs = new AlarmTasks();
        visits = new AlarmTasks();
        snapshot = new WidgetSnapshot();
        reconcile();
        dismiss(null);
        renderWidget();
        changed();
    }

    synchronized void close() {
        closed = true;
        clear();
    }
}
