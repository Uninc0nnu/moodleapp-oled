package io.github.uninc0nnu.oledicon;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;
import org.json.JSONException;

import java.util.Arrays;
import java.util.List;

public class OledIconPlugin extends CordovaPlugin {

    private static final List<String> PRESETS = Arrays.asList(
        "orange", "sorbonne", "cyan", "violet", "emerald", "rose"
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
        return false;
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
            pm.setComponentEnabledSetting(cn, state, PackageManager.DONT_KILL_APP);
        }
    }

    private String capitalize(String s) {
        if (s == null || s.isEmpty()) {
            return s;
        }
        return Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }
}
