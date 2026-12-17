package io.github.uninc0nnu.oledicon;

import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;
import org.json.JSONException;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;

public class OledIconPlugin extends CordovaPlugin {

    private static final List<String> PRESETS = Arrays.asList(
        "orange", "sorbonne", "cyan", "violet", "emerald", "rose",
        "orange_light", "sorbonne_light", "cyan_light", "violet_light", "emerald_light", "rose_light"
    );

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
