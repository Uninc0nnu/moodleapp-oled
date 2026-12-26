package io.github.uninc0nnu.oledicon;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import java.util.List;

public class DayScheduleWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, id);
        }
    }

    public static void updateAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, DayScheduleWidget.class));
        for (int id : ids) {
            updateAppWidget(context, manager, id);
        }
    }

    static void updateAppWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
        SharedPreferences prefs = context.getSharedPreferences(NextClassWidget.PREFS_NAME, Context.MODE_PRIVATE);
        NextClassWidget.WidgetStyle st = NextClassWidget.parseStyle(prefs);
        List<NextClassWidget.SlotItem> allSlots = NextClassWidget.parseSlots(prefs, st.accentColor);
        NextClassWidget.DayResult day = NextClassWidget.findNextDaySlots(allSlots, 4);

        String pkg = context.getPackageName();
        int layoutId = context.getResources().getIdentifier("widget_day_schedule", "layout", pkg);
        int rootId = context.getResources().getIdentifier("widget_day_root", "id", pkg);
        int headerId = context.getResources().getIdentifier("widget_day_header", "id", pkg);
        int emptyId = context.getResources().getIdentifier("widget_day_empty", "id", pkg);
        if (layoutId == 0) {
            return;
        }

        RemoteViews views = new RemoteViews(pkg, layoutId);
        if (rootId != 0) {
            views.setInt(rootId, "setBackgroundColor", st.bgColor);
            int firstCourseId = day.slots.isEmpty() ? 0 : day.slots.get(0).courseId;
            PendingIntent pi = NextClassWidget.makeClickIntent(context, st, firstCourseId, 10000 + appWidgetId);
            if (pi != null) {
                views.setOnClickPendingIntent(rootId, pi);
            }
        }
        if (headerId != 0) {
            views.setTextViewText(headerId, day.headerLabel);
            views.setTextColor(headerId, st.accentColor);
            views.setTextViewTextSize(headerId, TypedValue.COMPLEX_UNIT_SP, 11f * st.textScale);
        }
        if (emptyId != 0) {
            views.setViewVisibility(emptyId, day.slots.isEmpty() ? View.VISIBLE : View.GONE);
            views.setTextColor(emptyId, st.subtitleColor);
        }

        for (int i = 0; i < 4; i++) {
            int rowId = context.getResources().getIdentifier("widget_day_row_" + i, "id", pkg);
            int barId = context.getResources().getIdentifier("widget_day_bar_" + i, "id", pkg);
            int timeId = context.getResources().getIdentifier("widget_day_time_" + i, "id", pkg);
            int titleId = context.getResources().getIdentifier("widget_day_title_" + i, "id", pkg);
            int roomId = context.getResources().getIdentifier("widget_day_room_" + i, "id", pkg);
            if (rowId == 0) {
                continue;
            }
            if (i < day.slots.size()) {
                NextClassWidget.SlotItem s = day.slots.get(i);
                views.setViewVisibility(rowId, View.VISIBLE);
                if (barId != 0) {
                    views.setInt(barId, "setBackgroundColor", st.useUeColor ? s.color : st.accentColor);
                }
                if (timeId != 0) {
                    views.setTextViewText(timeId, s.startLabel);
                    views.setTextColor(timeId, st.accentColor);
                    views.setTextViewTextSize(timeId, TypedValue.COMPLEX_UNIT_SP, 12f * st.textScale);
                }
                if (titleId != 0) {
                    views.setTextViewText(titleId, s.title);
                    views.setTextColor(titleId, st.titleColor);
                    views.setTextViewTextSize(titleId, TypedValue.COMPLEX_UNIT_SP, 13f * st.textScale);
                }
                if (roomId != 0) {
                    views.setTextViewText(roomId, s.room);
                    views.setTextColor(roomId, st.subtitleColor);
                    views.setTextViewTextSize(roomId, TypedValue.COMPLEX_UNIT_SP, 11f * st.textScale);
                }
            } else {
                views.setViewVisibility(rowId, View.GONE);
            }
        }

        appWidgetManager.updateAppWidget(appWidgetId, views);
    }
}
