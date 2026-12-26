package io.github.uninc0nnu.oledicon;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

public class NextClassWidget extends AppWidgetProvider {

    public static final String PREFS_NAME = "moodle_oled_widget";
    public static final String KEY_TITLE = "next_title";
    public static final String KEY_SUBTITLE = "next_subtitle";
    public static final String KEY_SLOTS_JSON = "slots_json";
    public static final String KEY_CONFIG_JSON = "widget_config_json";

    static final String[] DAY_NAMES = new String[]{
        "", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"
    };

    static final class WidgetStyle {
        String theme = "oled";
        int opacity = 100;
        int accentColor = Color.parseColor("#8AB4F8");
        int bgColor = Color.BLACK;
        int titleColor = Color.WHITE;
        int subtitleColor = Color.parseColor("#CCCCCC");
        boolean showCountdown = true;
        boolean showNextLine = true;
        String clickTarget = "calendar";
        boolean useUeColor = true;
        float textScale = 1.0f;
    }

    static final class SlotItem {
        int day;
        int start;
        int end;
        int offset;
        boolean inProgress;
        String startLabel;
        String endLabel;
        String title;
        String room;
        int courseId;
        int color;
    }

    static final class DayResult {
        String headerLabel;
        List<SlotItem> slots = new ArrayList<>();
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int appWidgetId : appWidgetIds) {
            updateAppWidget(context, appWidgetManager, appWidgetId);
        }
    }

    public static void updateAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, NextClassWidget.class));
        for (int id : ids) {
            updateAppWidget(context, manager, id);
        }
    }

    static int safeParseColor(String hex, int fallback) {
        if (hex == null || hex.isEmpty()) {
            return fallback;
        }
        try {
            return Color.parseColor(hex);
        } catch (Exception e) {
            return fallback;
        }
    }

    static WidgetStyle parseStyle(SharedPreferences prefs) {
        WidgetStyle st = new WidgetStyle();
        boolean appIsDark = true;
        String raw = prefs.getString(KEY_CONFIG_JSON, "");
        if (raw != null && !raw.isEmpty()) {
            try {
                JSONObject obj = new JSONObject(raw);
                st.theme = obj.optString("theme", "oled");
                st.opacity = Math.max(0, Math.min(100, obj.optInt("opacity", 100)));
                st.accentColor = safeParseColor(obj.optString("accent", ""), st.accentColor);
                st.showCountdown = obj.optBoolean("showCountdown", true);
                st.showNextLine = obj.optBoolean("showNextLine", true);
                st.clickTarget = obj.optString("clickTarget", "calendar");
                st.useUeColor = obj.optBoolean("useUeColor", true);
                appIsDark = obj.optBoolean("appIsDark", true);
                String ts = obj.optString("textSize", "normal");
                if ("compact".equals(ts)) {
                    st.textScale = 0.88f;
                } else if ("large".equals(ts)) {
                    st.textScale = 1.15f;
                } else {
                    st.textScale = 1.0f;
                }
            } catch (Exception ignored) {
                // Keep defaults.
            }
        }

        String resolved = "auto".equals(st.theme) ? (appIsDark ? "oled" : "light") : st.theme;
        int alpha = Math.round((st.opacity / 100f) * 255f);
        if ("light".equals(resolved)) {
            st.bgColor = Color.argb(alpha, 248, 249, 252);
            st.titleColor = Color.parseColor("#111318");
            st.subtitleColor = Color.parseColor("#4B5563");
        } else if ("dark".equals(resolved)) {
            st.bgColor = Color.argb(alpha, 20, 22, 28);
            st.titleColor = Color.WHITE;
            st.subtitleColor = Color.parseColor("#C7CDD6");
        } else {
            st.bgColor = Color.argb(alpha, 0, 0, 0);
            st.titleColor = Color.WHITE;
            st.subtitleColor = Color.parseColor("#CCCCCC");
        }
        return st;
    }

    static List<SlotItem> parseSlots(SharedPreferences prefs, int fallbackColor) {
        List<SlotItem> list = new ArrayList<>();
        String slotsJson = prefs.getString(KEY_SLOTS_JSON, "");
        if (slotsJson == null || slotsJson.isEmpty()) {
            return list;
        }
        try {
            JSONArray arr = new JSONArray(slotsJson);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null) {
                    continue;
                }
                SlotItem item = new SlotItem();
                item.day = obj.optInt("day", -1);
                item.start = obj.optInt("start", 0);
                item.end = obj.optInt("end", 0);
                item.startLabel = obj.optString("startLabel", "");
                item.endLabel = obj.optString("endLabel", "");
                item.title = obj.optString("title", "Cours");
                item.room = obj.optString("room", "");
                item.courseId = obj.optInt("courseId", 0);
                item.color = safeParseColor(obj.optString("color", ""), fallbackColor);
                list.add(item);
            }
        } catch (Exception ignored) {
            // Return empty list.
        }
        return list;
    }

    static int getTodayWeekday() {
        Calendar cal = Calendar.getInstance();
        int dow = cal.get(Calendar.DAY_OF_WEEK);
        return (dow == Calendar.SUNDAY) ? 7 : (dow - 1);
    }

    static int getNowMinutes() {
        Calendar cal = Calendar.getInstance();
        return cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
    }

    static List<SlotItem> findUpcomingSlots(List<SlotItem> all, int maxCount) {
        List<SlotItem> out = new ArrayList<>();
        if (all.isEmpty()) {
            return out;
        }
        int todayWeekday = getTodayWeekday();
        int nowMins = getNowMinutes();

        for (int offset = 0; offset <= 7 && out.size() < maxCount; offset++) {
            int targetDay = ((todayWeekday - 1 + offset) % 7) + 1;
            List<SlotItem> dayList = new ArrayList<>();
            for (SlotItem s : all) {
                if (s.day != targetDay) {
                    continue;
                }
                if (offset == 0 && s.end <= nowMins) {
                    continue;
                }
                dayList.add(s);
            }
            Collections.sort(dayList, Comparator.comparingInt(a -> a.start));
            for (SlotItem s : dayList) {
                SlotItem copy = new SlotItem();
                copy.day = s.day;
                copy.start = s.start;
                copy.end = s.end;
                copy.offset = offset;
                copy.inProgress = (offset == 0 && s.start <= nowMins && s.end > nowMins);
                copy.startLabel = s.startLabel;
                copy.endLabel = s.endLabel;
                copy.title = s.title;
                copy.room = s.room;
                copy.courseId = s.courseId;
                copy.color = s.color;
                out.add(copy);
                if (out.size() >= maxCount) {
                    break;
                }
            }
        }
        return out;
    }

    static DayResult findNextDaySlots(List<SlotItem> all, int maxCount) {
        DayResult res = new DayResult();
        res.headerLabel = "JOURNÉE";
        if (all.isEmpty()) {
            return res;
        }
        int todayWeekday = getTodayWeekday();
        int nowMins = getNowMinutes();
        for (int offset = 0; offset <= 7; offset++) {
            int targetDay = ((todayWeekday - 1 + offset) % 7) + 1;
            List<SlotItem> dayList = new ArrayList<>();
            for (SlotItem s : all) {
                if (s.day != targetDay) {
                    continue;
                }
                if (offset == 0 && s.end <= nowMins) {
                    continue;
                }
                dayList.add(s);
            }
            if (!dayList.isEmpty()) {
                Collections.sort(dayList, Comparator.comparingInt(a -> a.start));
                res.headerLabel = offset == 0
                    ? "AUJOURD'HUI · " + DAY_NAMES[targetDay].toUpperCase()
                    : (offset == 1 ? "DEMAIN · " + DAY_NAMES[targetDay].toUpperCase() : DAY_NAMES[targetDay].toUpperCase());
                for (int i = 0; i < Math.min(maxCount, dayList.size()); i++) {
                    SlotItem s = dayList.get(i);
                    s.offset = offset;
                    s.inProgress = (offset == 0 && s.start <= nowMins && s.end > nowMins);
                    res.slots.add(s);
                }
                return res;
            }
        }
        return res;
    }

    static String formatCountdown(SlotItem s, int nowMins) {
        int diffMins = s.inProgress ? Math.max(0, s.end - nowMins) : (s.offset * 1440 + (s.start - nowMins));
        if (diffMins <= 0) {
            return "";
        }
        if (diffMins < 60) {
            return s.inProgress ? ("Fin dans " + diffMins + " min") : ("Dans " + diffMins + " min");
        }
        int h = diffMins / 60;
        int m = diffMins % 60;
        if (h < 24) {
            String dur = m == 0 ? (h + "h") : (h + "h" + (m < 10 ? "0" : "") + m);
            return s.inProgress ? ("Fin dans " + dur) : ("Dans " + dur);
        }
        int days = diffMins / 1440;
        return "Dans " + days + " j";
    }

    static String dayPrefix(SlotItem s) {
        if (s.offset == 0) {
            return s.inProgress ? "En cours ·" : "Aujourd'hui";
        }
        if (s.offset == 1) {
            return "Demain";
        }
        return DAY_NAMES[Math.max(0, Math.min(7, s.day))];
    }

    static PendingIntent makeClickIntent(Context context, WidgetStyle st, int courseId, int requestCode) {
        Intent launchIntent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launchIntent == null) {
            return null;
        }
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        launchIntent.putExtra("oled_widget_target", st.clickTarget);
        launchIntent.putExtra("oled_widget_course_id", courseId);
        return PendingIntent.getActivity(
            context,
            requestCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    static void updateAppWidget(Context context, AppWidgetManager appWidgetManager, int appWidgetId) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        WidgetStyle st = parseStyle(prefs);
        List<SlotItem> allSlots = parseSlots(prefs, st.accentColor);
        List<SlotItem> upcoming = findUpcomingSlots(allSlots, 2);
        int nowMins = getNowMinutes();

        String header = "PROCHAIN COURS";
        String title = prefs.getString(KEY_TITLE, "Aucun cours à venir");
        String subtitle = prefs.getString(KEY_SUBTITLE, "Ouvre Moodle OLED pour charger ton EDT");
        String followingText = "";
        int barColor = st.accentColor;
        int courseId = 0;

        if (!upcoming.isEmpty()) {
            SlotItem cur = upcoming.get(0);
            header = cur.inProgress ? "EN COURS" : "PROCHAIN COURS";
            if (st.showCountdown) {
                String cd = formatCountdown(cur, nowMins);
                if (!cd.isEmpty()) {
                    header = header + " · " + cd.toUpperCase();
                }
            }
            title = cur.title;
            subtitle = dayPrefix(cur) + " " + cur.startLabel + "–" + cur.endLabel + (cur.room.isEmpty() ? "" : " · " + cur.room);
            barColor = st.useUeColor ? cur.color : st.accentColor;
            courseId = cur.courseId;

            if (st.showNextLine && upcoming.size() > 1) {
                SlotItem nxt = upcoming.get(1);
                followingText = "Ensuite : " + nxt.title + " · " + nxt.startLabel;
            }
        }

        String pkg = context.getPackageName();
        int layoutId = context.getResources().getIdentifier("widget_next_class", "layout", pkg);
        int rootId = context.getResources().getIdentifier("widget_next_root", "id", pkg);
        int barId = context.getResources().getIdentifier("widget_next_bar", "id", pkg);
        int headerId = context.getResources().getIdentifier("widget_next_header", "id", pkg);
        int titleId = context.getResources().getIdentifier("widget_next_title", "id", pkg);
        int subId = context.getResources().getIdentifier("widget_next_subtitle", "id", pkg);
        int followId = context.getResources().getIdentifier("widget_next_following", "id", pkg);
        if (layoutId == 0) {
            return;
        }

        RemoteViews views = new RemoteViews(pkg, layoutId);
        if (rootId != 0) {
            views.setInt(rootId, "setBackgroundColor", st.bgColor);
            PendingIntent pi = makeClickIntent(context, st, courseId, appWidgetId);
            if (pi != null) {
                views.setOnClickPendingIntent(rootId, pi);
            }
        }
        if (barId != 0) {
            views.setInt(barId, "setBackgroundColor", barColor);
        }
        if (headerId != 0) {
            views.setTextViewText(headerId, header);
            views.setTextColor(headerId, st.accentColor);
            views.setTextViewTextSize(headerId, TypedValue.COMPLEX_UNIT_SP, 11f * st.textScale);
        }
        if (titleId != 0) {
            views.setTextViewText(titleId, title);
            views.setTextColor(titleId, st.titleColor);
            views.setTextViewTextSize(titleId, TypedValue.COMPLEX_UNIT_SP, 17f * st.textScale);
        }
        if (subId != 0) {
            views.setTextViewText(subId, subtitle);
            views.setTextColor(subId, st.subtitleColor);
            views.setTextViewTextSize(subId, TypedValue.COMPLEX_UNIT_SP, 13f * st.textScale);
        }
        if (followId != 0) {
            if (!followingText.isEmpty()) {
                views.setViewVisibility(followId, View.VISIBLE);
                views.setTextViewText(followId, followingText);
                views.setTextColor(followId, st.subtitleColor);
                views.setTextViewTextSize(followId, TypedValue.COMPLEX_UNIT_SP, 11.5f * st.textScale);
            } else {
                views.setViewVisibility(followId, View.GONE);
            }
        }
        appWidgetManager.updateAppWidget(appWidgetId, views);
    }
}
