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

import { Component, OnDestroy, signal, Type } from '@angular/core';
import { CoreConstants, CoreConfigSettingKey } from '@/core/constants';
import { CoreConfig } from '@services/config';
import { CoreLang } from '@services/lang';
import {
    CoreSettingsHelper,
    CoreColorScheme,
    CoreZoomLevel,
    CORE_OLED_ACCENT_COLORS,
    CORE_OLED_THEME_PRESETS,
    CoreOledHapticLevel,
    CoreOledDockStyle,
    CoreOledFontChoice,
    CoreOledCardRadius,
    CoreOledDensity,
    CoreOledBlurIntensity,
    CoreOledDarkSurface,
    CoreOledCardBorder,
    CoreOledStatusBarTheme,
    CoreOledCourseCardStyle,
    CoreOledDockSize,
    CoreOledDockBottomOffset,
    CoreOledDockIndicatorStyle,
    CoreOledDockPillTint,
    CoreOledDockBadgeStyle,
    CoreOledScrollToTopSide,
    CoreOledHeaderTitleStyle,
    CoreOledReminderVibrateStyle,
    CoreOledLineHeight,
    CoreOledLetterSpacing,
    CoreOledAnimationSpeed,
    CoreOledSlotTypeColors,
    CoreOledSolarInfo,
    CoreOledWidgetConfig,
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
export default class CoreSettingsGeneralPage implements OnDestroy {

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
    themePresets = CORE_OLED_THEME_PRESETS;
    scheduleHours = Array.from({ length: 24 }, (_, i) => i);
    slotTypeEntries: { key: keyof CoreOledSlotTypeColors; label: string; defaultHex: string }[] = [
        { key: 'CS', label: 'Cours', defaultHex: '#a855f7' },
        { key: 'TD', label: 'TD', defaultHex: '#3b82f6' },
        { key: 'TME', label: 'TME', defaultHex: '#10b981' },
        { key: 'TP', label: 'TP', defaultHex: '#10b981' },
        { key: 'REM', label: 'Rem.', defaultHex: '#f43f5e' },
        { key: 'OTHER', label: 'Autre', defaultHex: '#3b82f6' },
    ];
    slotTypeColors: Partial<CoreOledSlotTypeColors> = {};
    selectedAccentColor = 'orange';
    customAccentHex = localStorage.getItem('oled_custom_accent_hex') || '#3b82f6';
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
    darkSurface: CoreOledDarkSurface = 'oled';
    autoThemeSchedule = false;
    autoThemeLightStart = 8;
    autoThemeDarkStart = 19;
    autoThemeUseSolar = true;
    solarCity = 'Paris';
    solarCityInput = 'Paris';
    solarInfo: CoreOledSolarInfo | null = null;
    solarLoading = false;
    solarError = '';
    skyGradientBarCss = '';
    cardBorder: CoreOledCardBorder = 'subtle';
    statusBarTheme: CoreOledStatusBarTheme = 'match';
    courseCardStyle: CoreOledCourseCardStyle = 'bordered';
    dockTabOrder: string[] = ['courses', 'messages', 'notifications', 'calendar'];
    dockHiddenTabs: string[] = [];
    dockShowLabels = false;
    dockSize: CoreOledDockSize = 'normal';
    dockBottomOffset: CoreOledDockBottomOffset = 'normal';
    dockIndicatorStyle: CoreOledDockIndicatorStyle = 'pill';
    dockPillTint: CoreOledDockPillTint = 'neutral';
    dockDoubleTapEnabled = true;
    dockBadgeStyle: CoreOledDockBadgeStyle = 'count';
    scrollToTopSide: CoreOledScrollToTopSide = 'auto';
    headerTitleStyle: CoreOledHeaderTitleStyle = 'left';
    showHeaderAvatar = true;
    widgetConfig: CoreOledWidgetConfig = { ...CoreOledRuntimePrefs.widgetConfig };
    reminderVibrateStyle: CoreOledReminderVibrateStyle = 'short';
    lineHeight: CoreOledLineHeight = 'normal';
    letterSpacing: CoreOledLetterSpacing = 'normal';
    animationSpeed: CoreOledAnimationSpeed = 'normal';
    animationsAdaptRefreshRate = true;
    detectedRefreshRateHz = 60;
    detectedRefreshRateIsLtpo = false;
    timetableSwipeHide = true;
    desktopDownloadDir = '';
    isAndroid = false;
    readonly isDesktop = CoreSettingsHelper.isDesktopApp();
    activeCategory: 'appearance' | 'navigation' | 'widget' | 'backup' | 'advanced' | null = null;
    skyPreviewMinutes: number | null = null;
    displayIframeHelp = false;

    openCategory(cat: 'appearance' | 'navigation' | 'widget' | 'backup' | 'advanced'): void {
        this.activeCategory = cat;
        if (cat === 'appearance') {
            this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
            if (this.autoThemeSchedule && this.autoThemeUseSolar) {
                CoreSettingsHelper.refreshSolarWeather(false).then((info) => {
                    this.solarInfo = info;
                    this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
                }).catch(() => {});
            }
        } else if (cat === 'navigation') {
            CoreSettingsHelper.detectScreenRefreshRate().then((hz) => {
                this.detectedRefreshRateHz = hz;
                this.detectedRefreshRateIsLtpo = CoreOledRuntimePrefs.detectedRefreshRateIsLtpo;
            }).catch(() => {});
        }
    }

    closeCategory(): void {
        this.resetSkyPreview();
        this.activeCategory = null;
    }

    ionViewWillLeave(): void {
        this.resetSkyPreview();
    }

    ngOnDestroy(): void {
        this.resetSkyPreview();
    }

    activeCategoryTitle(): string {
        switch (this.activeCategory) {
            case 'appearance':
                return 'Apparence';
            case 'navigation':
                return 'Navigation & Interface';
            case 'widget':
                return 'Widget & Rappels';
            case 'backup':
                return 'Sauvegarde & Données';
            case 'advanced':
                return 'Avancé';
            default:
                return Translate.instant('core.settings.general');
        }
    }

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
        this.syncExtendedPrefsFromRuntime();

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

        if (this.autoThemeSchedule) {
            this.autoThemeSchedule = false;
            this.skyPreviewMinutes = null;
            CoreSettingsHelper.setAutoThemeSchedule(false);
        }
        CoreSettingsHelper.setColorScheme(this.selectedScheme);
        CoreConfig.set(CoreConfigSettingKey.COLOR_SCHEME, this.selectedScheme);
    }

    /**
     * Called when a new accent color is selected.
     */
    accentColorChanged(accentId: string): void {
        this.selectedAccentColor = accentId;
        localStorage.removeItem('oled_custom_accent_hex');
        CoreSettingsHelper.applyAccentColor(accentId);
        CoreConfig.set('CoreOledAccentColor', accentId);
    }

    customAccentColorChanged(hex: string): void {
        if (!/^#[0-9a-f]{6}$/i.test(hex)) {
            return;
        }
        this.selectedAccentColor = 'custom';
        this.customAccentHex = hex;
        localStorage.setItem('oled_custom_accent_hex', hex);
        CoreConfig.set('CoreOledAccentColor', 'custom');
        CoreSettingsHelper.applyCustomAccentHex(hex);
    }

    protected syncExtendedPrefsFromRuntime(): void {
        this.darkSurface = CoreOledRuntimePrefs.darkSurface;
        this.autoThemeSchedule = CoreOledRuntimePrefs.autoThemeSchedule;
        this.autoThemeLightStart = CoreOledRuntimePrefs.autoThemeLightStart;
        this.autoThemeDarkStart = CoreOledRuntimePrefs.autoThemeDarkStart;
        this.autoThemeUseSolar = CoreOledRuntimePrefs.autoThemeUseSolar;
        this.solarCity = CoreOledRuntimePrefs.solarCity;
        this.solarCityInput = this.solarCity;
        this.solarInfo = CoreOledRuntimePrefs.solarInfo;
        this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
        this.cardBorder = CoreOledRuntimePrefs.cardBorder;
        this.statusBarTheme = CoreOledRuntimePrefs.statusBarTheme;
        this.courseCardStyle = CoreOledRuntimePrefs.courseCardStyle;
        this.slotTypeColors = CoreSettingsHelper.getSlotTypeColors();
        this.dockTabOrder = [...CoreOledRuntimePrefs.dockTabOrder];
        this.dockHiddenTabs = [...CoreOledRuntimePrefs.dockHiddenTabs];
        this.dockShowLabels = CoreOledRuntimePrefs.dockShowLabels;
        this.dockSize = CoreOledRuntimePrefs.dockSize;
        this.dockBottomOffset = CoreOledRuntimePrefs.dockBottomOffset;
        this.dockIndicatorStyle = CoreOledRuntimePrefs.dockIndicatorStyle;
        this.dockPillTint = CoreOledRuntimePrefs.dockPillTint;
        this.dockDoubleTapEnabled = CoreOledRuntimePrefs.dockDoubleTapEnabled;
        this.dockBadgeStyle = CoreOledRuntimePrefs.dockBadgeStyle;
        this.scrollToTopSide = CoreOledRuntimePrefs.scrollToTopSide;
        this.headerTitleStyle = CoreOledRuntimePrefs.headerTitleStyle;
        this.showHeaderAvatar = CoreOledRuntimePrefs.showHeaderAvatar;
        this.widgetConfig = { ...CoreOledRuntimePrefs.widgetConfig };
        this.reminderVibrateStyle = CoreOledRuntimePrefs.reminderVibrateStyle;
        this.lineHeight = CoreOledRuntimePrefs.lineHeight;
        this.letterSpacing = CoreOledRuntimePrefs.letterSpacing;
        this.animationSpeed = CoreOledRuntimePrefs.animationSpeed;
        this.animationsAdaptRefreshRate = CoreOledRuntimePrefs.animationsAdaptRefreshRate;
        this.detectedRefreshRateHz = CoreOledRuntimePrefs.detectedRefreshRateHz;
        this.detectedRefreshRateIsLtpo = CoreOledRuntimePrefs.detectedRefreshRateIsLtpo;
        this.timetableSwipeHide = CoreOledRuntimePrefs.timetableSwipeHide;
        this.desktopDownloadDir = CoreOledRuntimePrefs.desktopDownloadDir;
    }

    async applyThemePreset(presetId: string): Promise<void> {
        await CoreSettingsHelper.applyThemePreset(presetId);
        this.selectedScheme = await CoreConfig.get(CoreConfigSettingKey.COLOR_SCHEME, CoreColorScheme.DARK);
        this.selectedAccentColor = await CoreSettingsHelper.getAccentColor();
        this.customAccentHex = localStorage.getItem('oled_custom_accent_hex') || this.customAccentHex;
        this.cardRadius = CoreOledRuntimePrefs.cardRadius;
        this.syncExtendedPrefsFromRuntime();
    }

    darkSurfaceChanged(): void {
        CoreSettingsHelper.setDarkSurface(this.darkSurface);
    }

    autoThemeScheduleChanged(): void {
        if (!this.autoThemeSchedule) {
            this.skyPreviewMinutes = null;
        }
        CoreSettingsHelper.setAutoThemeSchedule(
            this.autoThemeSchedule,
            this.autoThemeLightStart,
            this.autoThemeDarkStart,
        );
        this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
        if (this.autoThemeSchedule && this.autoThemeUseSolar) {
            CoreSettingsHelper.refreshSolarWeather(false).then((info) => {
                this.solarInfo = info;
                this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
            }).catch(() => {});
        }
    }

    formatSolarTime(mins: number): string {
        return CoreSettingsHelper.formatMinutesHHMM(mins);
    }

    skyScheduleSummary(): string {
        if (this.autoThemeUseSolar && this.solarInfo) {
            return `Lever ${this.formatSolarTime(this.solarInfo.sunriseMin)} · Coucher ${this.formatSolarTime(this.solarInfo.sunsetMin)} (${this.solarInfo.city})`;
        }
        if (this.autoThemeUseSolar) {
            return `Horaires solaires réels (${this.solarCity}) · Open-Meteo`;
        }

        return `Aube dorée (${this.autoThemeLightStart}h) → Bleu ciel → Coucher (${this.autoThemeDarkStart}h) → Noir OLED`;
    }

    async autoThemeUseSolarChanged(): Promise<void> {
        this.solarError = '';
        this.solarLoading = this.autoThemeUseSolar;
        try {
            this.solarInfo = await CoreSettingsHelper.setAutoThemeUseSolar(this.autoThemeUseSolar);
            this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
        } finally {
            this.solarLoading = false;
        }
    }

    async applySolarCity(): Promise<void> {
        this.solarLoading = true;
        this.solarError = '';
        try {
            const res = await CoreSettingsHelper.setSolarCityByName(this.solarCityInput);
            if (!res.ok) {
                this.solarError = res.error || 'Ville introuvable.';

                return;
            }
            this.solarCity = CoreOledRuntimePrefs.solarCity;
            this.solarCityInput = this.solarCity;
            this.solarInfo = res.info ?? null;
            this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
        } finally {
            this.solarLoading = false;
        }
    }

    async refreshSolarNow(): Promise<void> {
        this.solarLoading = true;
        this.solarError = '';
        try {
            const info = await CoreSettingsHelper.refreshSolarWeather(true);
            if (info) {
                this.solarInfo = info;
                this.skyGradientBarCss = CoreSettingsHelper.buildSkyGradientBarCss();
            } else {
                this.solarError = 'Impossible de joindre Open-Meteo.';
            }
        } finally {
            this.solarLoading = false;
        }
    }

    skyPreviewSliderValue(): number {
        if (this.skyPreviewMinutes !== null) {
            return this.skyPreviewMinutes;
        }
        const now = new Date();

        return now.getHours() * 60 + now.getMinutes();
    }

    skyPreviewTimeLabel(): string {
        const mins = this.skyPreviewSliderValue();
        const hh = String(Math.floor(mins / 60)).padStart(2, '0');
        const mm = String(mins % 60).padStart(2, '0');

        return `${this.skyPreviewMinutes !== null ? 'Aperçu' : 'Maintenant'} : ${hh}h${mm}`;
    }

    skyPreviewPhaseLabel(): string {
        return CoreSettingsHelper.getCurrentSkySnapshot(this.skyPreviewMinutes).phase;
    }

    onSkyPreviewInput(raw: string): void {
        const mins = Math.max(0, Math.min(1439, parseInt(raw, 10) || 0));
        this.skyPreviewMinutes = mins;
        CoreSettingsHelper.setSkyPreviewMinutes(mins, false);
    }

    onSkyPreviewCommit(raw: string): void {
        const mins = Math.max(0, Math.min(1439, parseInt(raw, 10) || 0));
        this.skyPreviewMinutes = mins;
        CoreSettingsHelper.setSkyPreviewMinutes(mins, true);
    }

    resetSkyPreview(): void {
        if (this.skyPreviewMinutes === null) {
            return;
        }
        this.skyPreviewMinutes = null;
        CoreSettingsHelper.setSkyPreviewMinutes(null, true);
    }

    cardBorderChanged(): void {
        CoreSettingsHelper.setCardBorder(this.cardBorder);
    }

    statusBarThemeChanged(): void {
        CoreSettingsHelper.setStatusBarTheme(this.statusBarTheme);
    }

    courseCardStyleChanged(): void {
        CoreSettingsHelper.setCourseCardStyle(this.courseCardStyle);
    }

    slotTypeColorChanged(key: keyof CoreOledSlotTypeColors, hex: string): void {
        CoreSettingsHelper.setSlotTypeColor(key, hex);
        this.slotTypeColors = CoreSettingsHelper.getSlotTypeColors();
    }

    resetSlotTypeColors(): void {
        CoreSettingsHelper.resetSlotTypeColors();
        this.slotTypeColors = {};
    }

    dockSizeChanged(): void {
        CoreSettingsHelper.setDockSize(this.dockSize);
    }

    dockBottomOffsetChanged(): void {
        CoreSettingsHelper.setDockBottomOffset(this.dockBottomOffset);
    }

    dockIndicatorStyleChanged(): void {
        CoreSettingsHelper.setDockIndicatorStyle(this.dockIndicatorStyle);
    }

    dockPillTintChanged(): void {
        CoreSettingsHelper.setDockPillTint(this.dockPillTint);
    }

    dockShowLabelsChanged(): void {
        CoreSettingsHelper.setDockShowLabels(this.dockShowLabels);
    }

    dockBadgeStyleChanged(): void {
        CoreSettingsHelper.setDockBadgeStyle(this.dockBadgeStyle);
    }

    dockDoubleTapChanged(): void {
        CoreSettingsHelper.setDockDoubleTap(this.dockDoubleTapEnabled);
    }

    dockTabLabel(page: string): string {
        switch (page) {
            case 'courses':
                return 'Mes cours';
            case 'messages':
                return 'Messages';
            case 'notifications':
                return 'Notifications';
            case 'calendar':
                return 'Calendrier';
            default:
                return page;
        }
    }

    isDockTabHidden(page: string): boolean {
        return this.dockHiddenTabs.includes(page);
    }

    moveDockTab(index: number, delta: number): void {
        const target = index + delta;
        if (target < 0 || target >= this.dockTabOrder.length) {
            return;
        }
        const copy = [...this.dockTabOrder];
        const tmp = copy[index];
        copy[index] = copy[target];
        copy[target] = tmp;
        this.dockTabOrder = copy;
        CoreSettingsHelper.setDockTabOrder(copy);
    }

    toggleDockTabHidden(page: string): void {
        const set = new Set(this.dockHiddenTabs);
        if (set.has(page)) {
            set.delete(page);
        } else if (this.dockTabOrder.length - set.size > 1) {
            set.add(page);
        }
        this.dockHiddenTabs = Array.from(set);
        CoreSettingsHelper.setDockHiddenTabs(this.dockHiddenTabs);
    }

    headerTitleStyleChanged(): void {
        CoreSettingsHelper.setHeaderTitleStyle(this.headerTitleStyle);
    }

    showHeaderAvatarChanged(): void {
        CoreSettingsHelper.setShowHeaderAvatar(this.showHeaderAvatar);
    }

    scrollToTopSideChanged(): void {
        CoreSettingsHelper.setScrollToTopSide(this.scrollToTopSide);
    }

    lineHeightChanged(): void {
        CoreSettingsHelper.setLineHeight(this.lineHeight);
    }

    letterSpacingChanged(): void {
        CoreSettingsHelper.setLetterSpacing(this.letterSpacing);
    }

    animationSpeedChanged(): void {
        CoreSettingsHelper.setAnimationSpeed(this.animationSpeed);
    }

    detectedRefreshRateLabel(): string {
        return `${this.detectedRefreshRateHz} Hz${this.detectedRefreshRateIsLtpo ? ' (LTPO)' : ''}`;
    }

    async animationsAdaptRefreshRateChanged(): Promise<void> {
        await CoreSettingsHelper.setAnimationsAdaptRefreshRate(this.animationsAdaptRefreshRate);
        this.detectedRefreshRateHz = CoreOledRuntimePrefs.detectedRefreshRateHz;
        this.detectedRefreshRateIsLtpo = CoreOledRuntimePrefs.detectedRefreshRateIsLtpo;
    }

    timetableSwipeHideChanged(): void {
        CoreSettingsHelper.setTimetableSwipeHide(this.timetableSwipeHide);
    }

    widgetConfigChanged(): void {
        CoreSettingsHelper.updateWidgetConfig(this.widgetConfig);
    }

    widgetAccentChanged(hex: string): void {
        this.widgetConfig = { ...this.widgetConfig, accent: hex };
        CoreSettingsHelper.updateWidgetConfig({ accent: hex });
    }

    reminderVibrateStyleChanged(): void {
        CoreSettingsHelper.setReminderVibrateStyle(this.reminderVibrateStyle);
    }

    desktopDownloadDirLabel(): string {
        if (!this.desktopDownloadDir) {
            return 'Téléchargements/Moodle Desktop';
        }
        if (this.desktopDownloadDir === 'documents') {
            return 'Documents/Moodle Desktop';
        }
        if (this.desktopDownloadDir === 'desktop') {
            return 'Bureau/Moodle Desktop';
        }

        return this.desktopDownloadDir;
    }

    setDesktopDownloadDir(dir: string): void {
        this.desktopDownloadDir = dir;
        CoreSettingsHelper.setDesktopDownloadDir(dir);
    }

    async promptCustomDesktopDir(): Promise<void> {
        const alert = await CoreAlerts.show({
            header: 'Dossier personnalisé (PC)',
            message: 'Saisis un chemin absolu (ex. D:\\Cours\\Moodle) :',
            inputs: [
                {
                    name: 'dir',
                    type: 'text',
                    value: this.desktopDownloadDir,
                    placeholder: 'D:\\Cours\\Moodle',
                },
            ],
            buttons: [
                { text: Translate.instant('core.cancel'), role: 'cancel' },
                {
                    text: 'Enregistrer',
                    handler: (data: { dir?: string }) => {
                        this.setDesktopDownloadDir((data.dir || '').trim());
                    },
                },
            ],
        });
        await alert.present();
    }

    openDesktopDownloadDir(): void {
        const q = this.desktopDownloadDir ? `?dir=${encodeURIComponent(this.desktopDownloadDir)}` : '';
        fetch(`http://moodleipc.localhost/open_download_dir${q}`).catch(() => {});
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

    async downloadAllDocumentsByUe(): Promise<void> {
        try {
            const { CoreCourses } = await import('@features/courses/services/courses');
            const { CoreCourse } = await import('@features/course/services/course');
            const { CoreSites } = await import('@services/sites');

            const site = CoreSites.getCurrentSite();
            const token = site?.getToken() || '';
            const courses = await CoreCourses.getUserCourses(false);

            let savedCount = 0;
            let failedCount = 0;

            for (const course of courses) {
                const ueMatch = `${course.shortname || ''} ${course.fullname || ''}`.match(/\b(UL\d[A-Z0-9]{4,8})\b/i);
                const ueFolder = ueMatch
                    ? ueMatch[1].toUpperCase()
                    : (course.shortname || course.fullname || `Cours-${course.id}`).replace(/[<>:"/\\|?*]/g, '_').trim();

                const sections = await CoreCourse.getSections(course.id).catch(() => []);
                for (const sec of sections) {
                    const secAny = sec as {
                        modules?: { name?: string; contents?: { filename?: string; fileurl?: string; type?: string }[] }[];
                        contents?: { name?: string; contents?: { filename?: string; fileurl?: string; type?: string }[] }[];
                    };
                    const items = secAny.modules || secAny.contents || [];
                    for (const mod of items) {
                        for (const f of mod.contents || []) {
                            if (!f.fileurl || (f.type && f.type !== 'file')) {
                                continue;
                            }
                            const filename = f.filename || mod.name || 'document';
                            let url = f.fileurl;
                            if (token && !url.includes('token=') && site?.containsUrl(url)) {
                                url += `${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
                            }
                            try {
                                const res = await fetch(url);
                                if (!res.ok) {
                                    failedCount++;
                                    continue;
                                }
                                const buf = await res.arrayBuffer();
                                const dirParam = CoreOledRuntimePrefs.desktopDownloadDir
                                    ? `&dir=${encodeURIComponent(CoreOledRuntimePrefs.desktopDownloadDir)}`
                                    : '';
                                const saveRes = await fetch(
                                    `http://moodleipc.localhost/save_file?ue=${encodeURIComponent(ueFolder)}&name=${encodeURIComponent(filename)}${dirParam}`,
                                    {
                                        method: 'POST',
                                        body: buf,
                                    },
                                );
                                if (saveRes.ok) {
                                    savedCount++;
                                } else {
                                    failedCount++;
                                }
                            } catch {
                                failedCount++;
                            }
                        }
                    }
                }
            }

            await CoreAlerts.show({
                header: 'Téléchargement terminé',
                message: `${savedCount} document(s) enregistré(s) dans Téléchargements/Moodle Desktop/<UE>${failedCount > 0 ? ` (${failedCount} ignoré(s) ou en erreur)` : ''}.`,
                buttons: ['OK'],
            });
        } catch (error) {
            CoreAlerts.showError(error, { default: 'Erreur lors du téléchargement des documents.' });
        }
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
