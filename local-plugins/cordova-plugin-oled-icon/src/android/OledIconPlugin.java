package io.github.uninc0nnu.oledicon;

import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Display;
import android.view.WindowManager;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

public class OledIconPlugin extends CordovaPlugin {

    private static final List<String> PRESETS = Arrays.asList(
        "orange", "sorbonne", "cyan", "violet", "emerald", "rose"
    );

    private String pendingWidgetPayload = "";

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent == null) {
            return;
        }
        String payload = extractWidgetPayload(intent);
        if (!payload.isEmpty()) {
            pendingWidgetPayload = payload;
            final String safeJson = payload;
            cordova.getActivity().runOnUiThread(() -> {
                if (webView != null) {
                    webView.loadUrl("javascript:window.dispatchEvent(new CustomEvent('oled-widget-open',{detail:" + safeJson + "}));");
                }
            });
        }
    }

    private String extractWidgetPayload(Intent intent) {
        if (intent == null || !intent.hasExtra("oled_widget_target")) {
            return "";
        }
        String target = intent.getStringExtra("oled_widget_target");
        int courseId = intent.getIntExtra("oled_widget_course_id", 0);
        intent.removeExtra("oled_widget_target");
        intent.removeExtra("oled_widget_course_id");
        if (target == null || target.isEmpty()) {
            return "";
        }
        try {
            JSONObject obj = new JSONObject();
            obj.put("target", target);
            obj.put("courseId", courseId);
            return obj.toString();
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public boolean execute(String action, JSONArray args, CallbackContext callbackContext) throws JSONException {
        if ("setIcon".equals(action)) {
            String preset = args.optString(0, "orange");
            if (!PRESETS.contains(preset)) {
                preset = "orange";
            }
            setActiveAlias(preset);
            callbackContext.success();
            return true;
        }
        if ("updateWidget".equals(action)) {
            String title = args.optString(0, "Aucun cours à venir");
            String subtitle = args.optString(1, "Ouvre Moodle OLED pour charger ton EDT");
            String slotsJson = args.optString(2, "");
            String configJson = args.optString(3, "");
            Context context = cordova.getActivity().getApplicationContext();
            context.getSharedPreferences(NextClassWidget.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(NextClassWidget.KEY_TITLE, title)
                .putString(NextClassWidget.KEY_SUBTITLE, subtitle)
                .putString(NextClassWidget.KEY_SLOTS_JSON, slotsJson)
                .putString(NextClassWidget.KEY_CONFIG_JSON, configJson)
                .commit();
            NextClassWidget.updateAll(context);
            DayScheduleWidget.updateAll(context);
            MiniClassWidget.updateAll(context);
            callbackContext.success();
            return true;
        }
        if ("consumePendingWidgetTarget".equals(action)) {
            String out = pendingWidgetPayload;
            pendingWidgetPayload = "";
            if (out.isEmpty() && cordova.getActivity() != null) {
                out = extractWidgetPayload(cordova.getActivity().getIntent());
            }
            callbackContext.success(out);
            return true;
        }
        if ("getDisplayRefreshRate".equals(action)) {
            try {
                float currentHz = 60f;
                float maxHz = 60f;
                Display display = null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && cordova.getActivity() != null) {
                    display = cordova.getActivity().getDisplay();
                } else if (cordova.getActivity() != null) {
                    WindowManager wm = (WindowManager) cordova.getActivity().getSystemService(Context.WINDOW_SERVICE);
                    if (wm != null) {
                        display = wm.getDefaultDisplay();
                    }
                }
                if (display != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        Display.Mode currentMode = display.getMode();
                        if (currentMode != null) {
                            currentHz = currentMode.getRefreshRate();
                            maxHz = currentHz;
                        }
                        Display.Mode[] modes = display.getSupportedModes();
                        if (modes != null) {
                            for (Display.Mode m : modes) {
                                if (m.getRefreshRate() > maxHz) {
                                    maxHz = m.getRefreshRate();
                                }
                            }
                        }
                    } else {
                        currentHz = display.getRefreshRate();
                        maxHz = currentHz;
                    }
                }
                JSONObject res = new JSONObject();
                res.put("currentHz", currentHz);
                res.put("maxHz", maxHz);
                callbackContext.success(res);
            } catch (Exception e) {
                callbackContext.error(e.getMessage() != null ? e.getMessage() : "Refresh rate query failed");
            }
            return true;
        }
        if ("saveToDownloads".equals(action)) {
            final String filename = args.optString(0, "moodle-oled-backup.json");
            final String content = args.optString(1, "");
            final String mimeType = args.optString(2, "application/json");
            cordova.getThreadPool().execute(() -> {
                try {
                    String savedPath = saveFileToDownloads(filename, content, mimeType);
                    callbackContext.success(savedPath);
                } catch (Exception e) {
                    callbackContext.error(e.getMessage() != null ? e.getMessage() : "Save failed");
                }
            });
            return true;
        }
        return false;
    }

    private String saveFileToDownloads(String filename, String content, String mimeType) throws Exception {
        Context context = cordova.getActivity().getApplicationContext();
        byte[] bytes = content.getBytes(StandardCharsets.UTF_8);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new Exception("Impossible de créer le fichier dans Téléchargements");
            }
            try (OutputStream os = resolver.openOutputStream(uri)) {
                if (os == null) {
                    throw new Exception("Impossible d'écrire dans Téléchargements");
                }
                os.write(bytes);
                os.flush();
            }
            return "Téléchargements/" + filename;
        } else {
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!dir.exists()) {
                dir.mkdirs();
            }
            File outFile = new File(dir, filename);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
                fos.flush();
            }
            return outFile.getAbsolutePath();
        }
    }

    private void setActiveAlias(String activePreset) {
        Context context = cordova.getActivity().getApplicationContext();
        PackageManager pm = context.getPackageManager();
        String pkg = context.getPackageName();

        for (String preset : PRESETS) {
            String aliasName = pkg + ".MainActivity" + capitalize(preset);
            ComponentName cn = new ComponentName(pkg, aliasName);
            int state = preset.equals(activePreset)
                ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                : PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
            if (pm.getComponentEnabledSetting(cn) != state) {
                pm.setComponentEnabledSetting(cn, state, PackageManager.DONT_KILL_APP);
            }
        }
    }

    private String capitalize(String s) {
        if (s == null || s.isEmpty()) {
            return s;
        }
        StringBuilder sb = new StringBuilder();
        for (String part : s.split("_")) {
            if (!part.isEmpty()) {
                sb.append(Character.toUpperCase(part.charAt(0))).append(part.substring(1));
            }
        }
        return sb.toString();
    }
}
