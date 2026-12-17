// (C) Copyright 2015 Moodle Pty Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { Component, signal, Type } from '@angular/core';
import { CoreConstants, CoreConfigSettingKey } from '@/core/constants';
import { CoreConfig } from '@services/config';
import { CoreLang } from '@services/lang';
import {
    CoreSettingsHelper,
    CoreColorScheme,
    CoreZoomLevel,
    CORE_OLED_ACCENT_COLORS,
    CoreOledHapticLevel,
    CoreOledDockStyle,
    CoreOledFontChoice,
    CoreOledCardRadius,
    CoreOledDensity,
    CoreOledBlurIntensity,
    CoreOledRuntimePrefs,
} from '../../services/settings-helper';
import { CoreIframe } from '@static/iframe';
import { Translate } from '@singletons';
import { CoreSites } from '@services/sites';
import { CorePromiseUtils } from '@static/promise-utils';
import { AlertButton } from '@ionic/angular';
import { CoreNavigator } from '@services/navigator';
import { CorePlatform } from '@services/platform';
import { CoreAnalytics } from '@services/analytics';
import { CoreNative } from '@features/native/services/native';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreSharedModule } from '@/core/shared.module';
import { CoreEditorService } from '@features/editor/services/editor';

/**
 * Page that displays the general settings.
 */
@Component({
    selector: 'page-core-app-settings-general',
    templateUrl: 'general.html',
    styleUrl: 'general.scss',
    imports: [
        CoreSharedModule,
    ],
})
export default class CoreSettingsGeneralPage {

    languages: { code: string; name: string }[] = [];
    selectedLanguage = '';
    zoomLevels: { value: CoreZoomLevel; style: number; selected: boolean }[] = [];
    selectedZoomLevel = CoreZoomLevel.NONE;
    pinchToZoom = false;
    debugDisplay = false;
    analyticsAvailable = false;
    readonly analyticsSettingVisible = signal(false);
    analyticsEnabled = false;
    colorSchemes: CoreColorScheme[] = [];
    selectedScheme: CoreColorScheme = CoreColorScheme.LIGHT;
    colorSchemeDisabled = false;
    accentColors = CORE_OLED_ACCENT_COLORS;
    selectedAccentColor = 'orange';
    hapticLevel: CoreOledHapticLevel = 'normal';
    dockAutoHide = true;
    headerAutoHide = true;
    dockStyle: CoreOledDockStyle = 'glass';
    startTab = 'courses';
    fontChoice: CoreOledFontChoice = 'app';
    cardRadius: CoreOledCardRadius = 'normal';
    density: CoreOledDensity = 'normal';
    blurIntensity: CoreOledBlurIntensity = 'medium';
    showCategoryBadges = true;
    swipeTabs = true;
    scrollToTopButton = true;
    isAndroid = false;
    readonly isDesktop = CoreSettingsHelper.isDesktopApp();
    displayIframeHelp = false;

    protected editorSettingsComponentClass?: Type<unknown>;

    constructor() {
        this.asyncInit();
    }

    /**
     * Async part of the constructor.
     */
    protected async asyncInit(): Promise<void> {

        // Get the supported languages.
        const languages = CoreConstants.CONFIG.languages;
        for (const code in languages) {
            this.languages.push({
                code: code,
                name: languages[code],
            });
        }
        // Sort them by name.
        this.languages.sort((a, b) => a.name.localeCompare(b.name));
        this.selectedLanguage = await CoreLang.getCurrentLanguage();

        // Configure color schemes.
        if (!CoreConstants.CONFIG.forceColorScheme) {
            this.colorSchemeDisabled = CoreSettingsHelper.isColorSchemeDisabledInSite();

            if (this.colorSchemeDisabled) {
                this.colorSchemes.push(CoreColorScheme.LIGHT);
                this.selectedScheme = this.colorSchemes[0];
            } else {
                this.isAndroid = CorePlatform.isAndroid();
                this.colorSchemes = CoreSettingsHelper.getAllowedColorSchemes();
                this.selectedScheme = await CoreConfig.get(CoreConfigSettingKey.COLOR_SCHEME, CoreColorScheme.LIGHT);
            }
        }

        this.selectedZoomLevel = await CoreSettingsHelper.getZoomLevel();
        this.selectedAccentColor = await CoreSettingsHelper.getAccentColor();
        await CoreSettingsHelper.loadOledPreferences();
        this.hapticLevel = CoreOledRuntimePrefs.hapticLevel;
        this.dockAutoHide = CoreOledRuntimePrefs.dockAutoHide;
        this.headerAutoHide = CoreOledRuntimePrefs.headerAutoHide;
        this.dockStyle = CoreOledRuntimePrefs.dockStyle;
        this.startTab = CoreOledRuntimePrefs.startTab;
        this.fontChoice = CoreOledRuntimePrefs.fontChoice;
        this.cardRadius = CoreOledRuntimePrefs.cardRadius;
        this.density = CoreOledRuntimePrefs.density;
        this.blurIntensity = CoreOledRuntimePrefs.blurIntensity;
        this.showCategoryBadges = CoreOledRuntimePrefs.showCategoryBadges;
        this.swipeTabs = CoreOledRuntimePrefs.swipeTabs;
        this.scrollToTopButton = CoreOledRuntimePrefs.scrollToTopButton;

        this.zoomLevels = Object.keys(CoreConstants.CONFIG.zoomlevels).map((value: CoreZoomLevel) =>
            ({
                value,
                // Absolute pixel size based on 1.4rem body text when this size is selected.
                style: Math.round(CoreConstants.CONFIG.zoomlevels[value] * 16 / 100),
                selected: value === this.selectedZoomLevel,
            }));

        this.pinchToZoom = await CoreSettingsHelper.getPinchToZoom();

        this.editorSettingsComponentClass = await CoreEditorService.getSettingsComponentClass();

        this.debugDisplay = await CoreConfig.get(CoreConfigSettingKey.DEBUG_DISPLAY, false);

        this.analyticsAvailable = await CoreAnalytics.isAnalyticsAvailable();
        this.analyticsSettingVisible.set(this.analyticsAvailable && (CoreAnalytics.enabledByDefault() || CoreSites.isLoggedIn()));
        if (this.analyticsSettingVisible()) {
            this.analyticsEnabled = await CoreAnalytics.isAnalyticsEnabled();
        }

        this.displayIframeHelp = CoreIframe.shouldDisplayHelp();
    }

    /**
     * Called when a new language is selected.
     *
     * @param ev Event
     */
    async languageChanged(ev: Event): Promise<void> {
        ev.stopPropagation();
        ev.preventDefault();

        const previousLanguage = await CoreLang.getCurrentLanguage();
        if (this.selectedLanguage === previousLanguage) {
            // Prevent opening again.

            return;
        }

        const previousLanguageCancel = Translate.instant('core.cancel');

        try {
            await CoreLang.changeCurrentLanguage(this.selectedLanguage);
        } finally {
            const langName = this.languages.find((lang) => lang.code === this.selectedLanguage)?.name;

            const buttons: AlertButton[] = [
                {
                    text: previousLanguageCancel,
                    role: 'cancel',
                    handler: (): void => {
                        clearTimeout(timeout);
                        this.selectedLanguage = previousLanguage;
                        CoreLang.changeCurrentLanguage(this.selectedLanguage);
                    },
                },
                {
                    text: Translate.instant('core.settings.changelanguage', { $a: langName }),
                    cssClass: 'timed-button',
                    handler: (): void => {
                        clearTimeout(timeout);
                        this.applyLanguageAndRestart();
                    },
                },
            ];

            const alert = await CoreAlerts.show(
                {
                    message: Translate.instant('core.settings.changelanguagealert'),
                    buttons,
                },
            );
            const timeout = window.setTimeout(async () => {
                await alert.dismiss();
                this.applyLanguageAndRestart();
            }, 10000);
        }
    }

    /**
     * Apply language changes and restart the app.
     *
     * IMPORTANT NOTE: If for any reason we decide to remove this method,
     * we'll need to listen to lang change on Slides to change direction.
     */
    protected async applyLanguageAndRestart(): Promise<void> {
        // Invalidate cache for all sites to get the content in the right language.
        const sites = await CoreSites.getSitesInstances();
        await CorePromiseUtils.ignoreErrors(Promise.all(sites.map((site) => site.invalidateWsCache())));

        CoreNavigator.navigate('/reload', {
            reset: true,
        });
    }

    /**
     * Called when a new zoom level is selected.
     *
     * @param ev Event
     * @param value New value
     */
    zoomLevelChanged(ev: Event, value: CoreZoomLevel): void {
        ev.stopPropagation();
        ev.preventDefault();

        this.selectedZoomLevel = value;

        this.zoomLevels = this.zoomLevels.map((fontSize) => {
            fontSize.selected = fontSize.value === this.selectedZoomLevel;

            return fontSize;
        });

        CoreSettingsHelper.applyZoomLevel(this.selectedZoomLevel);
        CoreConfig.set(CoreConfigSettingKey.ZOOM_LEVEL, this.selectedZoomLevel);
    }

    /**
     * Called when pinch-to-zoom is enabled or disabled.
     *
     * @param ev Event
     */
    pinchToZoomChanged(ev: Event): void {
        ev.stopPropagation();
        ev.preventDefault();

        CoreSettingsHelper.applyPinchToZoom(this.pinchToZoom);
        CoreConfig.set(CoreConfigSettingKey.PINCH_TO_ZOOM, this.pinchToZoom ? 1 : 0);
    }

    /**
     * Called when a new color scheme is selected.
     *
     * @param ev Event
     */
    colorSchemeChanged(ev: Event): void {
        ev.stopPropagation();
        ev.preventDefault();

        CoreSettingsHelper.setColorScheme(this.selectedScheme);
        CoreConfig.set(CoreConfigSettingKey.COLOR_SCHEME, this.selectedScheme);
        setTimeout(() => CoreSettingsHelper.syncAndroidLauncherIcon(this.selectedAccentColor), 50);
    }

    /**
     * Called when a new accent color is selected.
     */
    accentColorChanged(accentId: string): void {
        this.selectedAccentColor = accentId;
        CoreSettingsHelper.applyAccentColor(accentId);
        CoreConfig.set('CoreOledAccentColor', accentId);
        CoreSettingsHelper.syncAndroidLauncherIcon(accentId);
    }

    hapticLevelChanged(): void {
        CoreSettingsHelper.setHapticLevel(this.hapticLevel);
    }

    dockAutoHideChanged(): void {
        CoreSettingsHelper.setDockAutoHide(this.dockAutoHide);
    }

    headerAutoHideChanged(): void {
        CoreSettingsHelper.setHeaderAutoHide(this.headerAutoHide);
    }

    fontChoiceChanged(): void {
        CoreSettingsHelper.setFontChoice(this.fontChoice);
    }

    dockStyleChanged(): void {
        CoreSettingsHelper.setDockStyle(this.dockStyle);
    }

    startTabChanged(): void {
        CoreSettingsHelper.setStartTab(this.startTab);
    }

    cardRadiusChanged(): void {
        CoreSettingsHelper.setCardRadius(this.cardRadius);
    }

    densityChanged(): void {
        CoreSettingsHelper.setDensity(this.density);
    }

    blurIntensityChanged(): void {
        CoreSettingsHelper.setBlurIntensity(this.blurIntensity);
    }

    showCategoryBadgesChanged(): void {
        CoreSettingsHelper.setShowCategoryBadges(this.showCategoryBadges);
    }

    swipeTabsChanged(): void {
        CoreSettingsHelper.setSwipeTabs(this.swipeTabs);
    }

    scrollToTopButtonChanged(): void {
        CoreSettingsHelper.setScrollToTopButton(this.scrollToTopButton);
    }

    async exportBackup(): Promise<void> {
        try {
            const json = await CoreSettingsHelper.exportBackupJson();
            const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
            const filename = `moodle-oled-backup-${dateStr}.json`;

            let savedLocation = '';
            const oledPlugin = (window as unknown as {
                cordova?: {
                    plugins?: {
                        OledIcon?: {
                            saveToDownloads?: (
                                name: string,
                                data: string,
                                mime: string,
                                onSuccess: (path: string) => void,
                                onError: (err: unknown) => void,
                            ) => void;
                        };
                    };
                };
            }).cordova?.plugins?.OledIcon;

            if (typeof oledPlugin?.saveToDownloads === 'function') {
                try {
                    savedLocation = await new Promise<string>((resolve, reject) => {
                        oledPlugin.saveToDownloads!(filename, json, 'application/json', resolve, reject);
                    });
                } catch {
                    // Fallback below if native save fails.
                }
            }

            if (!savedLocation) {
                try {
                    const blob = new Blob([json], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = filename;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                } catch {
                    // Ignore blob download failure.
                }
            }

            let copied = false;
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(json);
                    copied = true;
                }
            } catch {
                // Clipboard may require focus.
            }

            const message = savedLocation
                ? `Enregistré dans ${savedLocation}${copied ? ' (et copié dans le presse-papiers)' : ''}.`
                : copied
                    ? 'JSON copié dans le presse-papiers (tu peux le coller dans Notes ou via Importer → Coller le JSON).'
                    : `Sauvegarde « ${filename} » générée.`;

            await CoreAlerts.show({
                header: 'Sauvegarde exportée',
                message,
                buttons: ['OK'],
            });
        } catch (error) {
            CoreAlerts.showError(error, { default: 'Erreur lors de l\'export de la sauvegarde.' });
        }
    }

    async promptImportBackup(fileInput: HTMLInputElement): Promise<void> {
        const alert = await CoreAlerts.show({
            header: 'Importer une sauvegarde',
            message: 'Choisis comment importer tes réglages et ton emploi du temps :',
            buttons: [
                { text: Translate.instant('core.cancel'), role: 'cancel' },
                {
                    text: 'Fichier .json',
                    handler: () => {
                        fileInput.click();
                    },
                },
                {
                    text: 'Coller le JSON',
                    handler: () => {
                        this.promptPasteBackupJson();
                    },
                },
            ],
        });
        await alert.present();
    }

    protected async promptPasteBackupJson(): Promise<void> {
        const alert = await CoreAlerts.show({
            header: 'Coller la sauvegarde JSON',
            inputs: [
                {
                    name: 'jsonText',
                    type: 'textarea',
                    placeholder: '{"app":"moodle-oled",...}',
                },
            ],
            buttons: [
                { text: Translate.instant('core.cancel'), role: 'cancel' },
                {
                    text: 'Importer',
                    handler: (data: { jsonText?: string }) => {
                        if (data.jsonText?.trim()) {
                            this.applyImportedBackup(data.jsonText.trim());
                        }
                    },
                },
            ],
        });
        await alert.present();
    }

    async onBackupFileSelected(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement | null;
        const file = input?.files?.[0];
        if (!file) {
            return;
        }
        try {
            const text = await file.text();
            await this.applyImportedBackup(text);
        } finally {
            if (input) {
                input.value = '';
            }
        }
    }

    protected async applyImportedBackup(rawJson: string): Promise<void> {
        try {
            const res = await CoreSettingsHelper.importBackupJson(rawJson);
            // Refresh UI controls immediately.
            this.selectedAccentColor = await CoreSettingsHelper.getAccentColor();
            this.hapticLevel = CoreOledRuntimePrefs.hapticLevel;
            this.dockAutoHide = CoreOledRuntimePrefs.dockAutoHide;
            this.headerAutoHide = CoreOledRuntimePrefs.headerAutoHide;
            this.dockStyle = CoreOledRuntimePrefs.dockStyle;
            this.startTab = CoreOledRuntimePrefs.startTab;
            this.fontChoice = CoreOledRuntimePrefs.fontChoice;
            this.cardRadius = CoreOledRuntimePrefs.cardRadius;
            this.density = CoreOledRuntimePrefs.density;
            this.blurIntensity = CoreOledRuntimePrefs.blurIntensity;
            this.showCategoryBadges = CoreOledRuntimePrefs.showCategoryBadges;
            this.swipeTabs = CoreOledRuntimePrefs.swipeTabs;
            this.scrollToTopButton = CoreOledRuntimePrefs.scrollToTopButton;

            const parts: string[] = [];
            if (res.settingsRestored > 0) {
                parts.push(`${res.settingsRestored} réglage(s)`);
            }
            if (res.timetableRestored) {
                parts.push('emploi du temps');
            }

            await CoreAlerts.show({
                header: 'Sauvegarde importée',
                message: parts.length ? `Restauré : ${parts.join(' + ')}.` : 'Import terminé.',
                buttons: ['OK'],
            });
        } catch (error) {
            CoreAlerts.showError(error, { default: 'Impossible de lire cette sauvegarde JSON.' });
        }
    }

    /**
     * Called when the debug display setting is enabled or disabled.
     *
     * @param ev Event
     */
    debugDisplayChanged(ev: Event): void {
        ev.stopPropagation();
        ev.preventDefault();

        CoreConfig.set(CoreConfigSettingKey.DEBUG_DISPLAY, this.debugDisplay ? 1 : 0);
        CoreAlerts.setDebugDisplay(this.debugDisplay);
    }

    /**
     * Called when the analytics setting is enabled or disabled.
     *
     * @param ev Event
     */
    async analyticsEnabledChanged(ev: Event):  Promise<void> {
        ev.stopPropagation();
        ev.preventDefault();

        await CoreAnalytics.enableAnalytics(this.analyticsEnabled, true);
    }

    /**
     * Open native settings.
     *
     * @param ev Event
     */
    openNativeSettings(ev: Event): void {
        ev.stopPropagation();
        ev.preventDefault();

        CoreNative.plugin('diagnostic')?.switchToSettings();
    }

}
