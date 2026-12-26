package cn.huinengkj.monitor;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;

import java.util.concurrent.TimeUnit;

/** User-started shift, never restarted. Only a changed cursor asks the bridge for fresh data.
 * A periodic read also catches dates rolling over and stations without event support. */
public final class DutyService extends Service {
    static final String CHANNEL = "station_duty";
    private static final int MESSAGE = 20836;
    private static final int REFRESH = 60_000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private AlarmWatch watch;
    private String ticket, cursor = "", status;
    private long deadline, checked;
    private int backoff;
    private boolean legacy;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String id = intent == null ? null : intent.getStringExtra("ticket");
        if (intent != null && "STOP".equals(intent.getAction())) {
            if (ticket == null || ticket.equals(id)) finish("");
            return START_NOT_STICKY;
        }
        handler.removeCallbacksAndMessages(null);
        watch = AlarmJob.owner();
        ticket = id;
        if (watch == null || !watch.onDuty(id)) {
            finish("");
            return START_NOT_STICKY;
        }
        deadline = SystemClock.elapsedRealtime() + TimeUnit.HOURS.toMillis(6);
        handler.postDelayed(() -> finish("在岗时段已结束"), TimeUnit.HOURS.toMillis(6));
        cursor = "";
        checked = backoff = 0;
        legacy = false;
        status = null;
        try {
            startForeground(MESSAGE, notification("正在连接站点"));
        } catch (RuntimeException restricted) {
            finish("系统限制了在岗提醒");
            return START_NOT_STICKY;
        }
        listen();
        return START_NOT_STICKY;
    }

    private Notification notification(String message) {
        Intent stop = new Intent(this, DutyService.class).setAction("STOP").putExtra("ticket", ticket);
        PendingIntent action = PendingIntent.getService(this, ticket.hashCode(), stop, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_alarm).setColor(0xff2378cd)
                .setContentTitle("汇能智能 · 在岗提醒").setContentText(message)
                .setContentIntent(watch.settingsIntent()).setOngoing(true).setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE).setVisibility(Notification.VISIBILITY_PRIVATE)
                .addAction(new Notification.Action.Builder(null, "停止提醒", action).build()).build();
    }

    private void update(String message) {
        if (message.equals(status)) return;
        status = message;
        watch.dutyStatus(ticket, status);
        getSystemService(NotificationManager.class).notify(MESSAGE, notification(message));
    }

    private boolean current(String id) {
        if (id == null || !id.equals(ticket)) return false;
        if (SystemClock.elapsedRealtime() < deadline && watch.onDuty(id)) return true;
        finish("在岗提醒已结束");
        return false;
    }

    private void listen() {
        String id = ticket;
        if (!current(id)) return;
        if (legacy) {
            refresh(id);
            return;
        }
        watch.listen(cursor, next -> handler.post(() -> {
            if (!current(id)) return;
            if (next == null) {
                backoff = backoff == 0 ? 3000 : Math.min(REFRESH, backoff * 2);
                update("订阅中断，定期检查并重试");
                if (checked == 0 || SystemClock.elapsedRealtime() - checked >= REFRESH) refresh(id);
                else handler.postDelayed(this::listen, backoff);
                return;
            }
            backoff = 0;
            legacy = next.isEmpty();
            update(legacy ? "站点未支持事件订阅，每分钟检查" : "已连接，等待站点事件");
            boolean changed = !next.equals(cursor);
            cursor = next;
            if (legacy || changed || checked == 0 || SystemClock.elapsedRealtime() - checked >= REFRESH) {
                refresh(id);
            } else {
                // Bound requests even if a server answers unchanged cursors immediately.
                handler.postDelayed(this::listen, 1000);
            }
        }));
    }

    private void refresh(String id) {
        checked = SystemClock.elapsedRealtime();
        watch.poll(true, () -> handler.post(() -> {
            if (current(id)) handler.postDelayed(this::listen, legacy ? REFRESH : Math.max(1000, backoff));
        }));
    }

    @Override public void onTimeout(int startId, int fgsType) {
        finish("系统后台时限已到");
    }

    private void finish(String reason) {
        handler.removeCallbacksAndMessages(null);
        if (watch != null) watch.dutyEnded(ticket, reason);
        ticket = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (watch != null) watch.dutyEnded(ticket, "");
        ticket = null;
        super.onDestroy();
    }
}
