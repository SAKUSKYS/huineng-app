package cn.huinengkj.monitor;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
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

    @Override public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager,
                                                    int id, Bundle options) {
        AlarmWatch watch = AlarmJob.owner();
        if (watch == null) render(context, null, null);
        else watch.reviewWidget();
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
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        WidgetSnapshot.Sample[] history = snapshot == null ? null : snapshot.trend(System.currentTimeMillis());
        RemoteViews small = null, large = null;
        for (int id : manager.getAppWidgetIds(new ComponentName(context, StationWidget.class))) {
            boolean expanded = history != null && history.length >= 2 &&
                    manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT) >= 196;
            if (expanded) {
                if (large == null) large = card(context, nonce, snapshot, history);
                manager.updateAppWidget(id, large);
            } else {
                if (small == null) small = card(context, nonce, snapshot, null);
                manager.updateAppWidget(id, small);
            }
        }
    }

    private static RemoteViews card(Context context, String nonce, WidgetSnapshot snapshot,
                                    WidgetSnapshot.Sample[] history) {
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
        view.setViewVisibility(R.id.widget_trend_panel, history == null ? View.GONE : View.VISIBLE);
        if (history == null) {
            view.setTextViewText(R.id.widget_trend_label, "");
            view.setImageViewBitmap(R.id.widget_trend, null);
        } else chart(view, history);
        return view;
    }

    private static void chart(RemoteViews view, WidgetSnapshot.Sample[] history) {
        int width = 520, height = 92;
        long start = history[0].at;
        long span = history[history.length - 1].at - start;
        double low = history[0].value, high = low;
        for (WidgetSnapshot.Sample sample : history) {
            low = Math.min(low, sample.value);
            high = Math.max(high, sample.value);
        }
        DecimalFormat format = new DecimalFormat("#,##0.##");
        String range = format.format(low) + (low < high ? " – " + format.format(high) : "");
        view.setTextViewText(R.id.widget_trend_label, "负荷 · 最近 " + history.length + " 次   " + range + " kW");
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(0xff315578);
        paint.setStrokeWidth(1);
        for (int y = 6; y < height; y += 40) canvas.drawLine(0, y, width, y, paint);
        paint.setColor(0xff56d8bd);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeWidth(4);
        float x = 0, y = 0;
        for (int i = 0; i < history.length; i++) {
            WidgetSnapshot.Sample sample = history[i];
            float nextX = 6 + (width - 12) * (float)(sample.at - start) / span;
            float nextY = high == low ? height / 2f : 6 + (height - 12) * (float)((high - sample.value) / (high - low));
            if (i > 0) canvas.drawLine(x, y, nextX, nextY, paint);
            x = nextX;
            y = nextY;
        }
        canvas.drawCircle(x, y, 6, paint);
        view.setImageViewBitmap(R.id.widget_trend, bitmap);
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
