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

    // 1. Copy mipmap icon variants and adaptive icon XMLs
    const anydpiDir = path.join(androidRes, 'mipmap-anydpi-v26');
    fs.mkdirSync(anydpiDir, { recursive: true });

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
    <background android:drawable="@color/background" />
    <foreground android:drawable="@mipmap/ic_launcher_${preset}_foreground" />
</adaptive-icon>
`;
        fs.writeFileSync(path.join(anydpiDir, `ic_launcher_${preset}.xml`), adaptiveXml, 'utf8');
    }

    // 1b. Generate light-mode (white background) adaptive icon XMLs for all presets
    for (const preset of ALL_PRESETS) {
        const fg = preset === 'orange' ? '@mipmap/ic_launcher_foreground' : `@mipmap/ic_launcher_${preset}_foreground`;
        const lightXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@android:color/white" />
    <foreground android:drawable="${fg}" />
</adaptive-icon>
`;
        fs.writeFileSync(path.join(anydpiDir, `ic_launcher_${preset}_light.xml`), lightXml, 'utf8');
    }

    // 2. Generate per-preset splash screen themes (Android 12+ windowSplashScreenAnimatedIcon)
    const valuesDir = path.join(androidRes, 'values');
    fs.mkdirSync(valuesDir, { recursive: true });
    const splashStyles = [
        ...PRESETS.map((preset) => `    <style name="Theme.App.SplashScreen.${capitalize(preset)}" parent="Theme.App.SplashScreen">
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_${preset}</item>
    </style>`),
        ...ALL_PRESETS.map((preset) => `    <style name="Theme.App.SplashScreen.${capitalize(preset)}Light" parent="Theme.App.SplashScreen">
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_${preset}_light</item>
    </style>`),
    ].join('\n');
    fs.writeFileSync(
        path.join(valuesDir, 'oled_splash_themes.xml'),
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${splashStyles}\n</resources>\n`,
        'utf8'
    );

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

    const ALL_ALIASES = [
        ...ALL_PRESETS,
        ...ALL_PRESETS.map((p) => `${p}_light`),
    ];

    const aliases = ALL_ALIASES.map((preset) => {
        const enabled = preset === 'orange' ? 'true' : 'false';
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

    manifest = manifest.replace('</application>', `${aliases}\n    </application>`);
    fs.writeFileSync(manifestPath, manifest, 'utf8');
    console.log('[after_prepare_oled_icons] Patched AndroidManifest.xml with OLED icon aliases.');
};
