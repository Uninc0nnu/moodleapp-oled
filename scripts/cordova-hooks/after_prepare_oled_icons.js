#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const PRESETS = ['sorbonne', 'cyan', 'violet', 'emerald', 'rose'];
const ALL_PRESETS = ['orange', ...PRESETS];
const DENSITIES = ['ldpi', 'mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

function capitalize(s) {
    return s.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
}

module.exports = function (context) {
    const root = context.opts.projectRoot;
    const androidRes = path.join(root, 'platforms/android/app/src/main/res');
    const manifestPath = path.join(root, 'platforms/android/app/src/main/AndroidManifest.xml');

    if (!fs.existsSync(androidRes) || !fs.existsSync(manifestPath)) {
        return;
    }

    // 1. Copy mipmap icon variants and adaptive icon XMLs (white background + accent color)
    const anydpiDir = path.join(androidRes, 'mipmap-anydpi-v26');
    fs.mkdirSync(anydpiDir, { recursive: true });

    const defaultOrangeXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`;
    fs.writeFileSync(path.join(anydpiDir, 'ic_launcher.xml'), defaultOrangeXml, 'utf8');

    for (const preset of PRESETS) {
        const variantDir = path.join(root, 'resources/android/icon-variants', preset);
        if (!fs.existsSync(variantDir)) continue;

        for (const density of DENSITIES) {
            const mipmapDir = path.join(androidRes, `mipmap-${density}`);
            fs.mkdirSync(mipmapDir, { recursive: true });

            const srcIcon = path.join(variantDir, `${density}-icon.png`);
            const srcFg = path.join(variantDir, `${density}-foreground.png`);
            if (fs.existsSync(srcIcon)) {
                fs.copyFileSync(srcIcon, path.join(mipmapDir, `ic_launcher_${preset}.png`));
            }
            if (fs.existsSync(srcFg)) {
                fs.copyFileSync(srcFg, path.join(mipmapDir, `ic_launcher_${preset}_foreground.png`));
            }
        }

        const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground android:drawable="@mipmap/ic_launcher_${preset}_foreground" />
</adaptive-icon>
`;
        fs.writeFileSync(path.join(anydpiDir, `ic_launcher_${preset}.xml`), adaptiveXml, 'utf8');
    }

    // 2. Generate per-preset splash screen themes (Android 12+ windowSplashScreenAnimatedIcon)
    const valuesDir = path.join(androidRes, 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    const splashStyles = PRESETS.map((preset) => `    <style name="Theme.App.SplashScreen.${capitalize(preset)}" parent="Theme.App.SplashScreen">
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_${preset}</item>
    </style>`).join('\n');
    fs.writeFileSync(
        path.join(valuesDir, 'oled_splash_themes.xml'),
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${splashStyles}\n</resources>\n`,
        'utf8'
    );

    // 2b. Generate OLED Home Screen Widget resources
    const layoutDir = path.join(androidRes, 'layout');
    const xmlDir = path.join(androidRes, 'xml');
    fs.mkdirSync(layoutDir, { recursive: true });
    fs.mkdirSync(xmlDir, { recursive: true });

    const widgetLayout = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_next_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="#000000"
    android:gravity="center_vertical"
    android:orientation="horizontal"
    android:padding="14dp">
    <FrameLayout
        android:id="@+id/widget_next_bar"
        android:layout_width="4dp"
        android:layout_height="match_parent"
        android:layout_marginEnd="12dp"
        android:background="#8AB4F8" />
    <LinearLayout
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_weight="1"
        android:orientation="vertical">
        <TextView
            android:id="@+id/widget_next_header"
            android:layout_width="wrap_content"
            android:layout_height="wrap_content"
            android:letterSpacing="0.06"
            android:text="PROCHAIN COURS"
            android:textColor="#8AB4F8"
            android:textSize="11sp"
            android:textStyle="bold" />
        <TextView
            android:id="@+id/widget_next_title"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:ellipsize="end"
            android:maxLines="2"
            android:text="Aucun cours à venir"
            android:textColor="#FFFFFF"
            android:textSize="17sp"
            android:textStyle="bold" />
        <TextView
            android:id="@+id/widget_next_subtitle"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="3dp"
            android:ellipsize="end"
            android:maxLines="2"
            android:text="Ouvre Moodle OLED pour charger ton EDT"
            android:textColor="#CCCCCC"
            android:textSize="13sp" />
        <TextView
            android:id="@+id/widget_next_following"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="4dp"
            android:ellipsize="end"
            android:maxLines="1"
            android:textColor="#9AA0A6"
            android:textSize="11sp"
            android:visibility="gone" />
    </LinearLayout>
</LinearLayout>
`;
    fs.writeFileSync(path.join(layoutDir, 'widget_next_class.xml'), widgetLayout, 'utf8');

    const dayRowsXml = [0, 1, 2, 3].map((i) => `    <LinearLayout
        android:id="@+id/widget_day_row_${i}"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="6dp"
        android:gravity="center_vertical"
        android:orientation="horizontal"
        android:visibility="gone">
        <FrameLayout
            android:id="@+id/widget_day_bar_${i}"
            android:layout_width="3dp"
            android:layout_height="28dp"
            android:layout_marginEnd="8dp"
            android:background="#8AB4F8" />
        <TextView
            android:id="@+id/widget_day_time_${i}"
            android:layout_width="44dp"
            android:layout_height="wrap_content"
            android:textColor="#8AB4F8"
            android:textSize="12sp"
            android:textStyle="bold" />
        <LinearLayout
            android:layout_width="0dp"
            android:layout_height="wrap_content"
            android:layout_weight="1"
            android:orientation="vertical">
            <TextView
                android:id="@+id/widget_day_title_${i}"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#FFFFFF"
                android:textSize="13sp"
                android:textStyle="bold" />
            <TextView
                android:id="@+id/widget_day_room_${i}"
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:ellipsize="end"
                android:maxLines="1"
                android:textColor="#CCCCCC"
                android:textSize="11sp" />
        </LinearLayout>
    </LinearLayout>`).join('\n');

    const dayLayout = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_day_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="#000000"
    android:orientation="vertical"
    android:padding="14dp">
    <TextView
        android:id="@+id/widget_day_header"
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:letterSpacing="0.06"
        android:text="JOURNÉE COMPLÈTE"
        android:textColor="#8AB4F8"
        android:textSize="11sp"
        android:textStyle="bold" />
    <TextView
        android:id="@+id/widget_day_empty"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:text="Aucun cours à venir"
        android:textColor="#CCCCCC"
        android:textSize="13sp" />
${dayRowsXml}
</LinearLayout>
`;
    fs.writeFileSync(path.join(layoutDir, 'widget_day_schedule.xml'), dayLayout, 'utf8');

    const dayInfo = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="250dp"
    android:minHeight="140dp"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/widget_day_schedule"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
`;
    fs.writeFileSync(path.join(xmlDir, 'widget_day_schedule_info.xml'), dayInfo, 'utf8');

    const miniLayout = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_mini_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="#000000"
    android:gravity="center_vertical"
    android:orientation="horizontal"
    android:padding="10dp">
    <FrameLayout
        android:id="@+id/widget_mini_bar"
        android:layout_width="3dp"
        android:layout_height="match_parent"
        android:layout_marginEnd="8dp"
        android:background="#8AB4F8" />
    <LinearLayout
        android:layout_width="0dp"
        android:layout_height="wrap_content"
        android:layout_weight="1"
        android:orientation="vertical">
        <TextView
            android:id="@+id/widget_mini_title"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="Aucun cours"
            android:textColor="#FFFFFF"
            android:textSize="12sp"
            android:textStyle="bold" />
        <TextView
            android:id="@+id/widget_mini_subtitle"
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:layout_marginTop="2dp"
            android:ellipsize="end"
            android:maxLines="1"
            android:text="Ouvre l'app"
            android:textColor="#CCCCCC"
            android:textSize="11sp" />
    </LinearLayout>
</LinearLayout>
`;
    fs.writeFileSync(path.join(layoutDir, 'widget_mini_class.xml'), miniLayout, 'utf8');

    const miniInfo = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="110dp"
    android:minHeight="50dp"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/widget_mini_class"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
`;
    fs.writeFileSync(path.join(xmlDir, 'widget_mini_class_info.xml'), miniInfo, 'utf8');

    const widgetInfo = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:minWidth="220dp"
    android:minHeight="60dp"
    android:updatePeriodMillis="1800000"
    android:initialLayout="@layout/widget_next_class"
    android:resizeMode="horizontal|vertical"
    android:widgetCategory="home_screen" />
`;
    fs.writeFileSync(path.join(xmlDir, 'widget_next_class_info.xml'), widgetInfo, 'utf8');

    // 3. Patch AndroidManifest.xml with <activity-alias> entries
    let manifest = fs.readFileSync(manifestPath, 'utf8');
    if (manifest.includes('MainActivityOrange')) {
        return; // Already patched
    }

    const launcherFilterRegex = /<intent-filter[^>]*>\s*<action android:name="android\.intent\.action\.MAIN"\s*\/>\s*<category android:name="android\.intent\.category\.LAUNCHER"\s*\/>\s*<\/intent-filter>/m;
    if (!launcherFilterRegex.test(manifest)) {
        console.warn('[after_prepare_oled_icons] Could not find MAIN/LAUNCHER intent-filter in AndroidManifest.xml');
        return;
    }

    // Remove MAIN/LAUNCHER from MainActivity (keep other intent-filters like deep links)
    manifest = manifest.replace(launcherFilterRegex, '');

    const aliases = ALL_PRESETS.map((preset) => {
        const enabled = preset === 'sorbonne' ? 'true' : 'false';
        const icon = preset === 'orange' ? '@mipmap/ic_launcher' : `@mipmap/ic_launcher_${preset}`;
        const themeAttr = preset === 'orange' ? '' : `\n            android:theme="@style/Theme.App.SplashScreen.${capitalize(preset)}"`;
        return `        <activity-alias
            android:name=".MainActivity${capitalize(preset)}"
            android:enabled="${enabled}"
            android:exported="true"
            android:icon="${icon}"
            android:label="@string/app_name"${themeAttr}
            android:targetActivity=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity-alias>`;
    }).join('\n');

    const widgetReceiver = `        <receiver
            android:name="io.github.uninc0nnu.oledicon.NextClassWidget"
            android:exported="true"
            android:label="Prochain cours (Moodle OLED)">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_next_class_info" />
        </receiver>
        <receiver
            android:name="io.github.uninc0nnu.oledicon.DayScheduleWidget"
            android:exported="true"
            android:label="Journée complète (Moodle OLED)">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_day_schedule_info" />
        </receiver>
        <receiver
            android:name="io.github.uninc0nnu.oledicon.MiniClassWidget"
            android:exported="true"
            android:label="Mini cours 2×1 (Moodle OLED)">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data
                android:name="android.appwidget.provider"
                android:resource="@xml/widget_mini_class_info" />
        </receiver>`;

    manifest = manifest.replace('</application>', `${aliases}\n${widgetReceiver}\n    </application>`);
    fs.writeFileSync(manifestPath, manifest, 'utf8');
    console.log('[after_prepare_oled_icons] Patched AndroidManifest.xml with OLED icon aliases.');
};
