package io.github.uninc0nnu.oledicon;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.TypedValue;
import android.widget.RemoteViews;

import java.util.List;

public class MiniClassWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, id);
        }
    }

    public static void updateAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, MiniClassWidget.class));
        for (int id : ids) {
            updateAppWidget(context, manager, id);
        }
    }

    static void updateAppWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
        SharedPreferences prefs = context.getSharedPreferences(NextClassWidget.PREFS_NAME, Context.MODE_PRIVATE);
        NextClassWidget.WidgetStyle st = NextClassWidget.parseStyle(prefs);
        List<NextClassWidget.SlotItem> upcoming = NextClassWidget.findUpcomingSlots(
            NextClassWidget.parseSlots(prefs, st.accentColor),
            1
        );
        int nowMins = NextClassWidget.getNowMinutes();

        String topLine = "Aucun cours";
        String bottomLine = "Ouvre l'app";
        int barColor = st.accentColor;
        int courseId = 0;

        if (!upcoming.isEmpty()) {
            NextClassWidget.SlotItem cur = upcoming.get(0);
            topLine = cur.startLabel + " · " + cur.title;
            String cd = st.showCountdown ? NextClassWidget.formatCountdown(cur, nowMins) : "";
            bottomLine = cur.room.isEmpty() ? cd : (cd.isEmpty() ? cur.room : (cur.room + " · " + cd));
            if (bottomLine.isEmpty()) {
                bottomLine = NextClassWidget.dayPrefix(cur);
            }
            barColor = st.useUeColor ? cur.color : st.accentColor;
            courseId = cur.courseId;
        }

        String pkg = context.getPackageName();
        int layoutId = context.getResources().getIdentifier("widget_mini_class", "layout", pkg);
        int rootId = context.getResources().getIdentifier("widget_mini_root", "id", pkg);
        int barId = context.getResources().getIdentifier("widget_mini_bar", "id", pkg);
        int titleId = context.getResources().getIdentifier("widget_mini_title", "id", pkg);
        int subId = context.getResources().getIdentifier("widget_mini_subtitle", "id", pkg);
        if (layoutId == 0) {
            return;
        }

        RemoteViews views = new RemoteViews(pkg, layoutId);
        if (rootId != 0) {
            views.setInt(rootId, "setBackgroundColor", st.bgColor);
            PendingIntent pi = NextClassWidget.makeClickIntent(context, st, courseId, 20000 + appWidgetId);
            if (pi != null) {
                views.setOnClickPendingIntent(rootId, pi);
            }
        }
        if (barId != 0) {
            views.setInt(barId, "setBackgroundColor", barColor);
        }
        if (titleId != 0) {
            views.setTextViewText(titleId, topLine);
            views.setTextColor(titleId, st.titleColor);
            views.setTextViewTextSize(titleId, TypedValue.COMPLEX_UNIT_SP, 12.5f * st.textScale);
        }
        if (subId != 0) {
            views.setTextViewText(subId, bottomLine);
            views.setTextColor(subId, st.subtitleColor);
            views.setTextViewTextSize(subId, TypedValue.COMPLEX_UNIT_SP, 11f * st.textScale);
        }
        appWidgetManager.updateAppWidget(appWidgetId, views);
    }
}
