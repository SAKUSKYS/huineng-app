package cn.huinengkj.monitor;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.widget.RemoteViews;

import java.text.DecimalFormat;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** No widget database, account name, saved URL, token or station request of its own. */
public final class StationWidget extends AppWidgetProvider {
    private static final String CHECK = "cn.huinengkj.monitor.CHECK_WIDGET";

    // A launcher retains RemoteViews after the OS reclaims the process. Ask for an
    // inexact, non-waking check independent of connectivity. No exact-alarm permission.
    static void scheduleCheck(Context context, long expires) {
        Intent intent = new Intent(context, StationWidget.class).setAction(CHECK);
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent check = PendingIntent.getBroadcast(context, 0, intent,
                PendingIntent.FLAG_IMMUTABLE | (expires == 0 ? PendingIntent.FLAG_NO_CREATE : 0));
        if (check == null) return;
        if (expires == 0) alarms.cancel(check);
        else alarms.set(AlarmManager.ELAPSED_REALTIME,
                Math.min(expires, SystemClock.elapsedRealtime() + 300_000), check);
    }

    @Override public void onReceive(Context context, Intent intent) {
        if (CHECK.equals(intent.getAction())) {
            AlarmWatch watch = AlarmJob.owner();
            if (watch == null) render(context, null, null);
            else watch.reviewWidget();
        } else super.onReceive(context, intent);
    }

    static boolean installed(Context context) {
        AppWidgetManager widgets = AppWidgetManager.getInstance(context);
        return widgets != null && widgets.getAppWidgetIds(new ComponentName(context, StationWidget.class)).length > 0;
    }

    static boolean pin(Context context) {
        AppWidgetManager widgets = AppWidgetManager.getInstance(context);
        return widgets != null && widgets.isRequestPinAppWidgetSupported()
                && widgets.requestPinAppWidget(new ComponentName(context, StationWidget.class), null, null);
    }

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        AlarmWatch watch = AlarmJob.owner();
        if (watch == null) render(context, null, null);
        else watch.widgetChanged();
    }

    @Override public void onDisabled(Context context) {
        AlarmWatch watch = AlarmJob.owner();
        if (watch != null) watch.widgetChanged();
    }

    static PendingIntent open(Context context, String nonce, String page) {
        Intent intent = new Intent(context, MainActivity.class)
                .setAction("cn.huinengkj.monitor." + page)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("session", nonce);
        return PendingIntent.getActivity(context, nonce == null ? 0 : nonce.hashCode(), intent,
                PendingIntent.FLAG_IMMUTABLE);
    }

    static void render(Context context, String nonce, WidgetSnapshot snapshot) {
        if (!installed(context)) return;
        RemoteViews view = new RemoteViews(context.getPackageName(), R.layout.station_widget);
        view.setOnClickPendingIntent(R.id.widget_panel, open(context, nonce, "HOME"));
        view.setOnClickPendingIntent(R.id.widget_alarm_panel, open(context, nonce,
                snapshot == null || snapshot.alarms == null ? "HOME" : "WIDGET_ALARMS"));
        if (snapshot == null) {
            // A launcher can reapply the new actions to the previous view hierarchy.
            view.setTextViewText(R.id.widget_site, "汇能智能");
            view.setTextViewText(R.id.widget_source, nonce == null ? "打开应用连接站点" : "请在「我的」开启显示");
            view.setTextViewText(R.id.widget_load, "—");
            view.setTextViewText(R.id.widget_alarms, "—");
            view.setTextViewText(R.id.widget_received, "等待数据");
            view.setTextViewText(R.id.widget_checked, "等待数据");
        } else {
            view.setTextViewText(R.id.widget_site, snapshot.site);
            view.setTextViewText(R.id.widget_source, snapshot.source + " · 快照");
            String value = snapshot.load == null ? "—" : new DecimalFormat("#,##0.##").format(snapshot.load);
            metric(view, R.id.widget_load, R.id.widget_received, value, snapshot.received, snapshot.loadUntil, false);
            boolean warning = snapshot.alarms != null && snapshot.alarms > 0;
            metric(view, R.id.widget_alarms, R.id.widget_checked, snapshot.alarms == null
                    ? "—" : snapshot.alarms.toString(), snapshot.checked, snapshot.alarmsUntil, warning);
        }
        AppWidgetManager.getInstance(context).updateAppWidget(new ComponentName(context, StationWidget.class), view);
    }

    private static void metric(RemoteViews view, int valueId, int labelId, String value, long at,
                               long until, boolean warning) {
        boolean valid = System.currentTimeMillis() < until;
        String pattern = System.currentTimeMillis() - at > 86_400_000 ? "MM-dd HH:mm" : "HH:mm:ss";
        String time = new SimpleDateFormat(pattern, Locale.CHINA).format(new Date(at));
        view.setTextViewText(valueId, value);
        view.setTextColor(valueId, valid ? warning ? 0xffffb96b : 0xfff3f7ff : 0xffb8cbde);
        view.setTextViewText(labelId, at == 0 ? "暂无数据" : (valid ? "接收 " : "失效 ") + time);
        view.setTextColor(labelId, at == 0 || valid ? 0xffb8cbde : 0xffffb96b);
    }
}
