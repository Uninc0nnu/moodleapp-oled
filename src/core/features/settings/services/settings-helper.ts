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

import { Injectable } from '@angular/core';
import { CoreApp } from '@services/app';
import { CoreNetwork } from '@services/network';
import { CoreCronDelegate } from '@services/cron';
import { CoreEvents } from '@static/events';
import { CoreFilepool } from '@services/filepool';
import { CoreSite } from '@classes/sites/site';
import { CoreSites } from '@services/sites';
import { CorePromiseUtils } from '@static/promise-utils';
import { CoreConstants, CoreConfigSettingKey } from '@/core/constants';
import { CoreConfig } from '@services/config';
import { CoreFilter } from '@features/filter/services/filter';
import { CoreCourseDownloadStatusHelper } from '@features/course/services/course-download-status-helper';
import { makeSingleton, Translate } from '@singletons';
import { CoreError } from '@classes/errors/error';
import { Observable, Subject } from 'rxjs';
import { CoreErrorHelper } from '@services/error-helper';
import { CoreNavigator } from '@services/navigator';
import { CoreHTMLClasses } from '@static/html-classes';
import { CoreAlerts } from '@services/overlays/alerts';
import { Params } from '@angular/router';

/**
 * Object with space usage and cache entries that can be erased.
 */
export type CoreSiteSpaceUsage = {
    cacheEntries: number; // Number of cached entries that can be cleared.
    spaceUsage: number; // Space used in this site (total files + estimate of cache).
};

/**
 * Constants to define color schemes.
 */
export const enum CoreColorScheme {
    SYSTEM = 'system',
    LIGHT = 'light',
    DARK = 'dark',
}

/**
 * Constants to define zoom levels.
 */
export const enum CoreZoomLevel {
    NONE = 'none',
    MEDIUM = 'medium',
    HIGH = 'high',
}

/**
 * Settings helper service.
 */
@Injectable({ providedIn: 'root' })
export class CoreSettingsHelperProvider {

    protected syncPromises: { [s: string]: Promise<void> } = {};
    protected prefersDark?: MediaQueryList;
    protected colorSchemes: CoreColorScheme[] = [];
    protected currentColorScheme = CoreColorScheme.LIGHT;
    protected darkModeObservable = new Subject<boolean>();

    async initialize(): Promise<void> {
        this.prefersDark = window.matchMedia('(prefers-color-scheme: dark)');

        if (!CoreConstants.CONFIG.forceColorScheme) {
            // Update color scheme when a user enters or leaves a site, or when the site info is updated.
            const applySiteScheme = (): void => {
                if (this.isColorSchemeDisabledInSite()) {
                    // Dark mode is disabled, force light mode.
                    this.setColorScheme(CoreColorScheme.LIGHT);
                } else {
                    // Reset color scheme settings.
                    this.initColorScheme();
                }
            };

            CoreEvents.on(CoreEvents.LOGIN, () => applySiteScheme());

            CoreEvents.on(CoreEvents.SITE_UPDATED, () => applySiteScheme());

            CoreEvents.on(CoreEvents.LOGOUT, () => {
                // Reset color scheme settings.
                this.initColorScheme();
            });
        } else {
            this.initColorScheme();
        }

        // Listen for changes to the prefers-color-scheme media query.
        this.prefersDark.addEventListener && this.prefersDark.addEventListener('change', () => {
            this.setColorScheme(this.currentColorScheme);
        });

        // Init zoom level.
        await this.upgradeZoomLevel();

        this.initDomSettings();

        // Init OLED custom accent color & preferences.
        const savedCustomHex = localStorage.getItem('oled_custom_accent_hex');
        if (savedCustomHex && /^#[0-9a-f]{6}$/i.test(savedCustomHex)) {
            this.applyCustomAccentHex(savedCustomHex);
        } else {
            const accentColor = await this.getAccentColor();
            this.applyAccentColor(accentColor);
        }
        try {
            await this.loadOledPreferences();
        } catch {
            // Never block Angular bootstrap on OLED preferences.
        }
        this.detectScreenRefreshRate().catch(() => {});
    }

    /**
     * Deletes files of a site and the tables that can be cleared.
     *
     * @param siteName Site Name.
     * @param siteId Site ID.
     * @returns Resolved with detailed new info when done.
     */
    async deleteSiteStorage(siteName: string, siteId: string): Promise<CoreSiteSpaceUsage> {
        const siteInfo: CoreSiteSpaceUsage = {
            cacheEntries: 0,
            spaceUsage: 0,
        };

        siteName = await CoreFilter.formatText(siteName, { clean: true, singleLine: true, filter: false }, [], siteId);

        const title = Translate.instant('addon.storagemanager.confirmdeleteallsitedata');

        await CoreAlerts.confirmDelete(Translate.instant('addon.storagemanager.deleteallsitedatainfo', { name: siteName }), {
            header: title,
        });

        const site = await CoreSites.getSite(siteId);

        // Clear cache tables.
        const cleanSchemas = CoreSites.getSiteTableSchemasToClear(site);
        const promises: Promise<number | void>[] = cleanSchemas.map((name) => site.getDb().deleteRecords(name));

        promises.push(site.deleteFolder().then(() => {
            CoreFilepool.clearAllPackagesStatus(siteId);
            CoreFilepool.clearFilepool(siteId);
            CoreCourseDownloadStatusHelper.clearAllCoursesStatus(siteId);

            siteInfo.spaceUsage = 0;

            return;
        }).catch(async (error) => {
            if (error && error.code === FileError.NOT_FOUND_ERR) {
                // Not found, set size 0.
                CoreFilepool.clearAllPackagesStatus(siteId);
                siteInfo.spaceUsage = 0;
            } else {
                // Error, recalculate the site usage.
                CoreAlerts.showError(Translate.instant('addon.storagemanager.errordeletedownloadeddata'));

                siteInfo.spaceUsage = await site.getSpaceUsage();
            }
        }).then(async () => {
            CoreEvents.trigger(CoreEvents.SITE_STORAGE_DELETED, {}, siteId);

            siteInfo.cacheEntries = await this.calcSiteClearRows(site);

            return;
        }));

        await Promise.all(promises);

        return siteInfo;
    }

    /**
     * Calculates each site's usage, and the total usage.
     *
     * @param siteId ID of the site. Current site if undefined.
     * @returns Resolved with detailed info when done.
     */
    async getSiteSpaceUsage(siteId?: string): Promise<CoreSiteSpaceUsage> {
        const site = await CoreSites.getSite(siteId);

        // Get space usage.
        const siteInfo: CoreSiteSpaceUsage = {
            cacheEntries: 0,
            spaceUsage: 0,
        };

        siteInfo.cacheEntries = await CorePromiseUtils.ignoreErrors(this.calcSiteClearRows(site), 0);
        siteInfo.spaceUsage = await CorePromiseUtils.ignoreErrors(site.getTotalUsage(), 0);

        return siteInfo;
    }

    /**
     * Calculate the number of rows to be deleted on a site.
     *
     * @param site Site object.
     * @returns If there are rows to delete or not.
     */
    protected async calcSiteClearRows(site: CoreSite): Promise<number> {
        const clearTables = CoreSites.getSiteTableSchemasToClear(site);

        let totalEntries = 0;

        await Promise.all(clearTables.map(async (name) =>
            totalEntries = await site.getDb().countRecords(name) + totalEntries));

        return totalEntries;
    }

    /**
     * Get the synchronization promise of a site.
     *
     * @param siteId ID of the site.
     * @returns Sync promise or null if site is not being syncrhonized.
     */
    getSiteSyncPromise(siteId: string): Promise<void> | void {
        if (this.syncPromises[siteId] !== undefined) {
            return this.syncPromises[siteId];
        }
    }

    /**
     * Synchronize a site.
     *
     * @param syncOnlyOnWifi True to sync only on wifi, false otherwise.
     * @param siteId ID of the site to synchronize.
     * @returns Promise resolved when synchronized, rejected if failure.
     */
    async synchronizeSite(syncOnlyOnWifi: boolean, siteId: string): Promise<void> {
        if (this.syncPromises[siteId] !== undefined) {
            // There's already a sync ongoing for this site, return the promise.
            return this.syncPromises[siteId];
        }

        const site = await CoreSites.getSite(siteId);
        const hasSyncHandlers = CoreCronDelegate.hasManualSyncHandlers();

        // All these errors should not happen on manual sync because are prevented on UI.
        if (site.isLoggedOut()) {
            // Cannot sync logged out sites.
            throw new CoreError(Translate.instant('core.settings.cannotsyncloggedout'));
        } else if (hasSyncHandlers && !CoreNetwork.isOnline()) {
            // We need connection to execute sync.
            throw new CoreError(Translate.instant('core.settings.cannotsyncoffline'));
        } else if (hasSyncHandlers && syncOnlyOnWifi && CoreNetwork.isCellular()) {
            throw new CoreError(Translate.instant('core.settings.cannotsyncwithoutwifi'));
        }

        const syncPromise = Promise.all([
            // Invalidate all the site files so they are re-downloaded.
            CorePromiseUtils.ignoreErrors(CoreFilepool.invalidateAllFiles(siteId)),
            // Invalidate and synchronize site data.
            site.invalidateWsCache(),
            CoreSites.updateSiteInfo(site.getId()),
            CoreCronDelegate.forceSyncExecution(site.getId()),
        // eslint-disable-next-line arrow-body-style
        ]).then(() => {
            return;
        });

        this.syncPromises[siteId] = syncPromise;

        try {
            await syncPromise;
        } catch (error) {
            throw CoreErrorHelper.addTitleToError(error, Translate.instant('core.settings.sitesyncfailed'));
        } finally {
            delete this.syncPromises[siteId];
        }
    }

    /**
     * Upgrades from Font size to new zoom level.
     */
    async upgradeZoomLevel(): Promise<void> {
        // Check old setting and update the new.
        try {
            const fontSize = await CoreConfig.get<number>('CoreSettingsFontSize');
            if (fontSize === undefined) {
                // Already upgraded.
                return;
            }

            // Reset the value to solve edge cases.
            CoreConfig.set(CoreConfigSettingKey.ZOOM_LEVEL, CoreZoomLevel.NONE);

            if (fontSize < 100) {
                if (fontSize > 90) {
                    CoreConfig.set(CoreConfigSettingKey.ZOOM_LEVEL, CoreZoomLevel.HIGH);
                } else if (fontSize > 70) {
                    CoreConfig.set(CoreConfigSettingKey.ZOOM_LEVEL, CoreZoomLevel.MEDIUM);
                }
            }

            CoreConfig.delete('CoreSettingsFontSize');
        } catch {
            // Already upgraded.
            return;
        }
    }

    /**
     * Get saved Zoom Level setting.
     *
     * @returns The saved zoom Level option.
     */
    async getZoomLevel(): Promise<CoreZoomLevel> {
        return CoreConfig.get(CoreConfigSettingKey.ZOOM_LEVEL, CoreConstants.CONFIG.defaultZoomLevel);
    }

    /**
     * Get saved zoom level value.
     *
     * @returns The saved zoom level value in %.
     */
    async getZoom(): Promise<number> {
        const zoomLevel = await this.getZoomLevel();

        return CoreConstants.CONFIG.zoomlevels[zoomLevel];
    }

    /**
     * Get saved pinch-to-zoom setting.
     *
     * @returns True if pinch-to-zoom is enabled.
     */
    async getPinchToZoom(): Promise<boolean> {
        return Boolean(await CoreConfig.get(CoreConfigSettingKey.PINCH_TO_ZOOM, 0));
    }

    /**
     * Init Settings related to DOM.
     */
    async initDomSettings(): Promise<void> {
        // Set the font size based on user preference.
        const zoomLevel = await this.getZoomLevel();
        const pinchToZoom = await this.getPinchToZoom();

        this.applyZoomLevel(zoomLevel);
        this.applyPinchToZoom(pinchToZoom);

        this.initColorScheme();
    }

    /**
     * Init the color scheme.
     */
    async initColorScheme(): Promise<void> {
        if (CoreConstants.CONFIG.forceColorScheme) {
            this.setColorScheme(CoreConstants.CONFIG.forceColorScheme);
        } else {
            const scheme = await CoreConfig.get(CoreConfigSettingKey.COLOR_SCHEME, CoreColorScheme.LIGHT);
            this.setColorScheme(scheme);
        }
    }

    /**
     * Check if color scheme is disabled in a site.
     *
     * @param siteId Site ID. If not defined, current site.
     * @returns Promise resolved with whether color scheme is disabled.
     */
    async isColorSchemeDisabled(siteId?: string): Promise<boolean> {
        const site = await CoreSites.getSite(siteId);

        return this.isColorSchemeDisabledInSite(site);
    }

    /**
     * Check if color scheme is disabled in a site.
     *
     * @param site Site instance. If not defined, current site.
     * @returns Whether color scheme is disabled.
     */
    isColorSchemeDisabledInSite(site?: CoreSite): boolean {
        site = site || CoreSites.getCurrentSite();

        return site ? site.isFeatureDisabled('NoDelegate_DarkMode') : false;
    }

    /**
     * Set document default font size.
     *
     * @param zoomLevel Zoom Level.
     */
    applyZoomLevel(zoomLevel: CoreZoomLevel): void {
        const zoom = CoreConstants.CONFIG.zoomlevels[zoomLevel];

        document.documentElement.style.setProperty('--zoom-ratio', `${zoom / 100}`);
    }

    /**
     * Enable or disable pinch-to-zoom.
     *
     * @param pinchToZoom True if pinch-to-zoom should be enabled.
     */
    applyPinchToZoom(pinchToZoom: boolean): void {
        const element = document.head.querySelector('meta[name=viewport]');
        if (!element) {
            return;
        }
        const content = element.getAttribute('content');
        if (!content) {
            return;
        }

        element.setAttribute('content', content.replace(/maximum-scale=\d\.\d/, `maximum-scale=${pinchToZoom ? '2.0' : '1.0'}`));

        // Force layout reflow.
        document.body.style.width = '99.9999%';
        setTimeout(() => {
            document.body.style.width = '';
        });
    }

    /**
     * Get system allowed color schemes.
     *
     * @returns Allowed color schemes.
     */
    getAllowedColorSchemes(): CoreColorScheme[] {
        if (this.colorSchemes.length > 0) {
            return this.colorSchemes;
        }

        if (!CoreConstants.CONFIG.forceColorScheme) {
            this.colorSchemes.push(CoreColorScheme.LIGHT);
            this.colorSchemes.push(CoreColorScheme.DARK);

            if (this.canIUsePrefersColorScheme()) {
                this.colorSchemes.push(CoreColorScheme.SYSTEM);
            }
        } else {
            this.colorSchemes = [CoreConstants.CONFIG.forceColorScheme];
        }

        return this.colorSchemes;
    }

    /**
     * Set body color scheme.
     *
     * @param colorScheme Name of the color scheme.
     */
    protected themeTransitionTimer?: ReturnType<typeof setTimeout>;
    protected androidPrefetchScheduled = false;

    protected enableThemeTransitionBriefly(): void {
        if (this.isDesktopApp()) {
            return;
        }
        if (!document.getElementById('oled-theme-transition-style')) {
            const style = document.createElement('style');
            style.id = 'oled-theme-transition-style';
            style.textContent = `
                html.oled-theme-transition,
                html.oled-theme-transition body,
                html.oled-theme-transition ion-content,
                html.oled-theme-transition ion-toolbar,
                html.oled-theme-transition ion-card,
                html.oled-theme-transition ion-item,
                html.oled-theme-transition ion-tab-bar {
                    transition: background-color 0.28s ease, color 0.28s ease, border-color 0.28s ease !important;
                }
            `;
            document.head.appendChild(style);
        }
        document.documentElement.classList.add('oled-theme-transition');
        if (this.themeTransitionTimer) {
            clearTimeout(this.themeTransitionTimer);
        }
        this.themeTransitionTimer = setTimeout(() => {
            document.documentElement.classList.remove('oled-theme-transition');
        }, 320);
    }

    /**
     * Warm up courses & notifications in the background after first screen render (Android only).
     */
    scheduleAndroidBackgroundPrefetch(): void {
        if (this.androidPrefetchScheduled) {
            return;
        }
        this.androidPrefetchScheduled = true;

        // Refresh the Android OLED home screen widget immediately on startup.
        if (!this.isDesktopApp()) {
            import('@addons/calendar/services/timetable-s2')
                .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
                .catch(() => {});
        }

        const run = async (): Promise<void> => {
            try {
                const { CoreNetwork } = await import('@services/network');
                if (!CoreNetwork.isOnline()) {
                    window.addEventListener('online', () => {
                        run().catch(() => {});
                    }, { once: true });

                    return;
                }

                const { CoreCourses } = await import('@features/courses/services/courses');
                const { CoreCoursesDashboard } = await import('@features/courses/services/dashboard');
                const { CoreCoursesHelper } = await import('@features/courses/services/courses-helper');
                const { CoreCoursesMyPageName } = await import('@features/courses/constants');

                await Promise.all([
                    CoreCoursesDashboard.getDashboardBlocks(undefined, undefined, CoreCoursesMyPageName.COURSES).catch(() => undefined),
                    CoreCoursesHelper.getUserCoursesWithOptions('fullname').catch(() => []),
                    CoreCoursesHelper.getUserCoursesWithOptions('lastaccess').catch(() => []),
                ]);

                const courses = await CoreCourses.getUserCourses(false).catch(() => []);
                if (Array.isArray(courses) && courses.length > 0) {
                    // Warm up course cover images in WebView cache.
                    for (const course of courses) {
                        const imgUrl = (course as { courseimage?: string }).courseimage;
                        if (imgUrl) {
                            const img = new Image();
                            img.src = imgUrl;
                        }
                    }

                    const { CoreCourse } = await import('@features/course/services/course');
                    const { CoreCourseHelper } = await import('@features/course/services/course-helper');
                    const { CoreGroups } = await import('@services/groups');
                    // Prefetch course metadata, groups & structure (sections/modules) gently to avoid Moodle cache-lock contention.
                    const batchSize = 1;
                    for (let i = 0; i < courses.length; i += batchSize) {
                        const batch = courses.slice(i, i + batchSize);
                        await Promise.all(
                            batch.map(course => Promise.all([
                                CoreCourse.getSections(course.id, false, true).catch(() => []),
                                CoreCourses.getUserCourse(course.id).catch(() => undefined),
                                CoreCourseHelper.courseUsesGuestAccessInfo(course.id).catch(() => undefined),
                                CoreGroups.getUserGroupsInCourse(course.id).catch(() => []),
                            ])),
                        );
                        if (i + batchSize < courses.length) {
                            await new Promise(resolve => setTimeout(resolve, 120));
                        }
                    }
                }
            } catch {
                // Ignore background prefetch errors.
            }
            try {
                const { AddonNotifications, AddonNotificationsGetReadType } = await import('@addons/notifications/services/notifications');
                await Promise.all([
                    AddonNotifications.getUnreadNotificationsCount().catch(() => {}),
                    AddonNotifications.getNotificationsWithStatus(AddonNotificationsGetReadType.BOTH, { limit: 20 }).catch(() => []),
                ]);
            } catch {
                // Ignore background prefetch errors.
            }
            try {
                const { AddonMessages } = await import('@addons/messages/services/messages');
                await AddonMessages.getConversations().catch(() => undefined);
            } catch {
                // Ignore background prefetch errors.
            }
        };

        const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
            .requestIdleCallback;
        if (idle) {
            idle(() => {
                setTimeout(() => {
                    run();
                }, 600);
            }, { timeout: 2500 });
        } else {
            setTimeout(() => {
                run();
            }, 1500);
        }
    }

    setColorScheme(colorScheme: CoreColorScheme): void {
        this.enableThemeTransitionBriefly();
        this.currentColorScheme = colorScheme;
        if (colorScheme === CoreColorScheme.SYSTEM && this.prefersDark) {
            this.toggleDarkMode(this.prefersDark.matches);
        } else {
            this.toggleDarkMode(colorScheme === CoreColorScheme.DARK);
        }
    }

    /**
     * Check if device can detect color scheme system preference.
     * https://caniuse.com/prefers-color-scheme
     *
     * @returns if the color scheme system preference is available.
     */
    canIUsePrefersColorScheme(): boolean {
        // The following check will check browser support but system may differ from that.
        return window.matchMedia('(prefers-color-scheme)').media !== 'not all';
    }

    /**
     * Check if the dark mode is enabled.
     *
     * @returns True if the dark mode is enabled, false otherwise.
     */
    isDarkModeEnabled(): boolean {
        return CoreHTMLClasses.hasModeClass('dark');
    }

    /**
     * Get saved accent color id.
     */
    async getAccentColor(): Promise<string> {
        return CoreConfig.get<string>('CoreOledAccentColor', 'orange');
    }

    protected lastSyncedAndroidIcon?: string;

    /**
     * Sync Android launcher icon with current accent color and light/dark theme.
     */
    syncAndroidLauncherIcon(accentId?: string): void {
        if (this.isDesktopApp()) {
            return;
        }

        const oledIcon = (window as unknown as {
            cordova?: { plugins?: { OledIcon?: { setIcon?: (preset: string) => void } } };
        }).cordova?.plugins?.OledIcon;
        if (!oledIcon?.setIcon) {
            return;
        }

        const apply = (accent: string): void => {
            if (this.lastSyncedAndroidIcon === accent) {
                return;
            }
            this.lastSyncedAndroidIcon = accent;
            oledIcon.setIcon?.(accent);
        };

        if (accentId) {
            apply(accentId);
        } else {
            this.getAccentColor().then(apply).catch(() => {});
        }
    }

    isDesktopApp(): boolean {
        const win = window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown };

        return Boolean(win.__TAURI__ || win.__TAURI_INTERNALS__);
    }

    protected autoThemeTimer?: ReturnType<typeof setInterval>;
    protected lastRefreshDetectAt = 0;
    protected visibilityListenerAttached = false;
    protected refreshRateDeviceReadyAttached = false;
    protected skyPreviewMinutes: number | null = null;
    protected lastSkyKey = '';
    protected lastSkySystemUiSync = 0;

    protected attachGlobalRuntimeListeners(): void {
        if (this.visibilityListenerAttached) {
            return;
        }
        this.visibilityListenerAttached = true;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                if (CoreOledRuntimePrefs.autoThemeSchedule) {
                    this.applyAutoThemeSchedule();
                    if (CoreOledRuntimePrefs.autoThemeUseSolar) {
                        this.refreshSolarWeather(false).catch(() => {});
                    }
                }
                if (Date.now() - this.lastRefreshDetectAt > 10000) {
                    this.detectScreenRefreshRate().catch(() => {});
                }
            }
        });
    }

    async loadOledPreferences(): Promise<void> {
        const isDesktop = this.isDesktopApp();
        CoreOledRuntimePrefs.hapticLevel = await CoreConfig.get<CoreOledHapticLevel>('CoreOledHapticLevel', 'normal');
        CoreOledRuntimePrefs.dockAutoHide = (await CoreConfig.get<number>('CoreOledDockAutoHide', 1)) === 1;
        CoreOledRuntimePrefs.headerAutoHide = (await CoreConfig.get<number>('CoreOledHeaderAutoHide', 1)) === 1;
        document.documentElement.classList.toggle('oled-header-autohide', CoreOledRuntimePrefs.headerAutoHide);
        const savedDockStyle = await CoreConfig.get<string>('CoreOledDockStyle', 'glass');
        const normalizedDockStyle: CoreOledDockStyle =
            savedDockStyle === 'oled' || savedDockStyle === 'classic' ? savedDockStyle : 'glass';
        if (savedDockStyle === 'liquid') {
            CoreConfig.set('CoreOledDockStyle', 'glass');
        }
        CoreOledRuntimePrefs.dockStyle = isDesktop ? 'classic' : normalizedDockStyle;
        CoreOledRuntimePrefs.startTab = await CoreConfig.get<string>('CoreOledStartTab', 'courses');
        CoreOledRuntimePrefs.fontChoice = await CoreConfig.get<CoreOledFontChoice>('CoreOledFontChoice', 'app');
        this.applyFontChoice(CoreOledRuntimePrefs.fontChoice);
        CoreOledRuntimePrefs.cardRadius = isDesktop
            ? 'normal'
            : await CoreConfig.get<CoreOledCardRadius>('CoreOledCardRadius', 'normal');
        this.applyCardRadius(CoreOledRuntimePrefs.cardRadius);
        CoreOledRuntimePrefs.density = await CoreConfig.get<CoreOledDensity>('CoreOledDensity', 'normal');
        this.applyDensity(CoreOledRuntimePrefs.density);
        CoreOledRuntimePrefs.blurIntensity = isDesktop
            ? 'medium'
            : await CoreConfig.get<CoreOledBlurIntensity>('CoreOledBlurIntensity', 'medium');
        this.applyBlurIntensity(CoreOledRuntimePrefs.blurIntensity);
        CoreOledRuntimePrefs.showCategoryBadges = (await CoreConfig.get<number>('CoreOledShowCategoryBadges', 1)) === 1;
        this.applyShowCategoryBadges(CoreOledRuntimePrefs.showCategoryBadges);
        CoreOledRuntimePrefs.swipeTabs = (await CoreConfig.get<number>('CoreOledSwipeTabs', 1)) === 1;
        CoreOledRuntimePrefs.scrollToTopButton = (await CoreConfig.get<number>('CoreOledScrollToTopButton', 1)) === 1;

        // New major-update preferences
        CoreOledRuntimePrefs.darkSurface = await CoreConfig.get<CoreOledDarkSurface>('CoreOledDarkSurface', 'oled');
        try {
            this.applyDarkSurface(CoreOledRuntimePrefs.darkSurface);
        } catch {
            // Ignore surface apply errors on startup.
        }
        CoreOledRuntimePrefs.autoThemeSchedule = (await CoreConfig.get<number>('CoreOledAutoThemeSchedule', 0)) === 1;
        CoreOledRuntimePrefs.autoThemeLightStart = await CoreConfig.get<number>('CoreOledAutoThemeLightStart', 8);
        CoreOledRuntimePrefs.autoThemeDarkStart = await CoreConfig.get<number>('CoreOledAutoThemeDarkStart', 19);
        CoreOledRuntimePrefs.autoThemeUseSolar = (await CoreConfig.get<number>('CoreOledAutoThemeUseSolar', 1)) === 1;
        CoreOledRuntimePrefs.solarCity = await CoreConfig.get<string>('CoreOledSolarCity', 'Paris');
        CoreOledRuntimePrefs.solarLat = await CoreConfig.get<number>('CoreOledSolarLat', 48.8566);
        CoreOledRuntimePrefs.solarLon = await CoreConfig.get<number>('CoreOledSolarLon', 2.3522);
        try {
            const rawSolar = localStorage.getItem('oled_solar_cache');
            if (rawSolar) {
                CoreOledRuntimePrefs.solarInfo = JSON.parse(rawSolar) as CoreOledSolarInfo;
            }
        } catch {
            // Ignore cache parse error.
        }
        try {
            this.configureAutoThemeTimer();
        } catch {
            // Ignore auto-theme timer errors on startup.
        }
        if (CoreOledRuntimePrefs.autoThemeSchedule && CoreOledRuntimePrefs.autoThemeUseSolar) {
            this.refreshSolarWeather(false).catch(() => {});
        }
        CoreOledRuntimePrefs.cardBorder = await CoreConfig.get<CoreOledCardBorder>('CoreOledCardBorder', 'subtle');
        this.applyCardBorder(CoreOledRuntimePrefs.cardBorder);
        CoreOledRuntimePrefs.statusBarTheme = await CoreConfig.get<CoreOledStatusBarTheme>('CoreOledStatusBarTheme', 'match');
        (window as unknown as { __oledStatusBarTheme?: string }).__oledStatusBarTheme = CoreOledRuntimePrefs.statusBarTheme;
        localStorage.setItem('oled_status_bar_theme', CoreOledRuntimePrefs.statusBarTheme);
        CoreOledRuntimePrefs.courseCardStyle = await CoreConfig.get<CoreOledCourseCardStyle>('CoreOledCourseCardStyle', 'bordered');
        this.applyCourseCardStyle(CoreOledRuntimePrefs.courseCardStyle);
        this.applySlotTypeColors();

        const rawOrder = await CoreConfig.get<string>('CoreOledDockTabOrder', '');
        if (rawOrder) {
            try {
                const parsed = JSON.parse(rawOrder) as string[];
                if (Array.isArray(parsed) && parsed.length > 0) {
                    CoreOledRuntimePrefs.dockTabOrder = parsed;
                }
            } catch {
                // Keep default.
            }
        }
        const rawHidden = await CoreConfig.get<string>('CoreOledDockHiddenTabs', '');
        if (rawHidden) {
            try {
                const parsed = JSON.parse(rawHidden) as string[];
                if (Array.isArray(parsed)) {
                    CoreOledRuntimePrefs.dockHiddenTabs = parsed.filter((t) => t !== 'more');
                }
            } catch {
                // Keep default.
            }
        }
        CoreOledRuntimePrefs.dockShowLabels = (await CoreConfig.get<number>('CoreOledDockShowLabels', 0)) === 1;
        CoreOledRuntimePrefs.dockSize = await CoreConfig.get<CoreOledDockSize>('CoreOledDockSize', 'normal');
        CoreOledRuntimePrefs.dockBottomOffset = await CoreConfig.get<CoreOledDockBottomOffset>('CoreOledDockBottomOffset', 'normal');
        this.applyDockBottomOffset(CoreOledRuntimePrefs.dockBottomOffset);
        CoreOledRuntimePrefs.dockIndicatorStyle = await CoreConfig.get<CoreOledDockIndicatorStyle>('CoreOledDockIndicatorStyle', 'pill');
        CoreOledRuntimePrefs.dockPillTint = await CoreConfig.get<CoreOledDockPillTint>('CoreOledDockPillTint', 'neutral');
        CoreOledRuntimePrefs.dockDoubleTapEnabled = (await CoreConfig.get<number>('CoreOledDockDoubleTap', 1)) === 1;
        CoreOledRuntimePrefs.dockBadgeStyle = await CoreConfig.get<CoreOledDockBadgeStyle>('CoreOledDockBadgeStyle', 'count');
        const autoMigrated = (await CoreConfig.get<number>('CoreOledScrollToTopAutoMigrated', 0)) === 1;
        if (!autoMigrated) {
            CoreOledRuntimePrefs.scrollToTopSide = 'auto';
            await CoreConfig.set('CoreOledScrollToTopSide', 'auto');
            await CoreConfig.set('CoreOledScrollToTopAutoMigrated', 1);
        } else {
            CoreOledRuntimePrefs.scrollToTopSide = await CoreConfig.get<CoreOledScrollToTopSide>('CoreOledScrollToTopSide', 'auto');
        }
        CoreOledRuntimePrefs.headerTitleStyle = await CoreConfig.get<CoreOledHeaderTitleStyle>('CoreOledHeaderTitleStyle', 'left');
        this.applyHeaderTitleStyle(CoreOledRuntimePrefs.headerTitleStyle);
        CoreOledRuntimePrefs.showHeaderAvatar = (await CoreConfig.get<number>('CoreOledShowHeaderAvatar', 1)) === 1;
        this.applyShowHeaderAvatar(CoreOledRuntimePrefs.showHeaderAvatar);

        const rawWidget = await CoreConfig.get<string>('CoreOledWidgetConfig', '');
        if (rawWidget) {
            try {
                const parsed = JSON.parse(rawWidget) as Partial<CoreOledWidgetConfig>;
                CoreOledRuntimePrefs.widgetConfig = { ...CoreOledRuntimePrefs.widgetConfig, ...parsed };
            } catch {
                // Keep default.
            }
        }
        CoreOledRuntimePrefs.reminderVibrateStyle = await CoreConfig.get<CoreOledReminderVibrateStyle>(
            'CoreOledReminderVibrateStyle',
            'short',
        );
        CoreOledRuntimePrefs.lineHeight = await CoreConfig.get<CoreOledLineHeight>('CoreOledLineHeight', 'normal');
        CoreOledRuntimePrefs.letterSpacing = await CoreConfig.get<CoreOledLetterSpacing>('CoreOledLetterSpacing', 'normal');
        this.applyTypography();
        CoreOledRuntimePrefs.animationSpeed = await CoreConfig.get<CoreOledAnimationSpeed>('CoreOledAnimationSpeed', 'normal');
        CoreOledRuntimePrefs.animationsAdaptRefreshRate = (await CoreConfig.get<number>('CoreOledAnimAdaptHz', 1)) === 1;
        this.applyAnimationSettings();
        CoreOledRuntimePrefs.timetableSwipeHide = (await CoreConfig.get<number>('CoreOledTimetableSwipeHide', 1)) === 1;
        CoreOledRuntimePrefs.desktopDownloadDir = await CoreConfig.get<string>('CoreOledDesktopDownloadDir', '');

        this.attachGlobalRuntimeListeners();
        if (!isDesktop) {
            try {
                CoreApp.setSystemUIColors();
            } catch {
                // Ignore StatusBar errors on startup.
            }
        }
        window.dispatchEvent(new Event('oled-dock-config-changed'));
        if (isDesktop) {
            this.setupDesktopWindowControls();
        }
    }

    protected setupDesktopWindowControls(): void {
        if (document.getElementById('oled-desktop-win-controls')) {
            return;
        }

        document.documentElement.classList.add('oled-desktop-frameless');

        if (!document.getElementById('oled-desktop-win-style')) {
            const style = document.createElement('style');
            style.id = 'oled-desktop-win-style';
            style.textContent = `
                html.oled-desktop-frameless ion-header ion-toolbar {
                    padding-right: 138px !important;
                }
                #oled-desktop-drag-zone {
                    position: fixed;
                    top: 0;
                    left: 0;
                    right: 138px;
                    height: 14px;
                    z-index: 99998;
                    cursor: default;
                }
                #oled-desktop-win-controls {
                    position: fixed;
                    top: 0;
                    right: 0;
                    height: 44px;
                    z-index: 99999;
                    display: flex;
                    align-items: stretch;
                }
                #oled-desktop-win-controls button {
                    width: 46px;
                    border: none;
                    background: transparent;
                    color: var(--ion-text-color, #ffffff);
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    cursor: pointer;
                    padding: 0;
                    transition: background-color 0.12s ease, color 0.12s ease;
                }
                #oled-desktop-win-controls button:hover {
                    background: rgba(255, 255, 255, 0.12);
                }
                #oled-desktop-win-controls button.close-btn:hover {
                    background: #e81123;
                    color: #ffffff;
                }
                html.oled-desktop-frameless,
                html.oled-desktop-frameless * {
                    scrollbar-width: none !important;
                    -ms-overflow-style: none !important;
                }
                html.oled-desktop-frameless *::-webkit-scrollbar {
                    display: none !important;
                    width: 0 !important;
                    height: 0 !important;
                }
                html.oled-desktop-frameless ion-content::part(scroll) {
                    scrollbar-width: none !important;
                    -ms-overflow-style: none !important;
                }
                html.oled-desktop-frameless ion-content::part(scroll)::-webkit-scrollbar {
                    display: none !important;
                    width: 0 !important;
                    height: 0 !important;
                }
            `;
            document.head.appendChild(style);
        }

        const dragZone = document.createElement('div');
        dragZone.id = 'oled-desktop-drag-zone';
        dragZone.addEventListener('mousedown', (e) => {
            if (e.button === 0) {
                fetch('http://moodleipc.localhost/win_start_dragging').catch(() => {});
            }
        });
        dragZone.addEventListener('dblclick', () => {
            fetch('http://moodleipc.localhost/win_toggle_maximize').catch(() => {});
        });

        const controls = document.createElement('div');
        controls.id = 'oled-desktop-win-controls';
        controls.innerHTML = `
            <button type="button" aria-label="Réduire" data-win-cmd="win_minimize">
                <svg width="12" height="12" viewBox="0 0 12 12"><line x1="1" y1="6" x2="11" y2="6" stroke="currentColor" stroke-width="1.2"/></svg>
            </button>
            <button type="button" aria-label="Agrandir" data-win-cmd="win_toggle_maximize">
                <svg width="12" height="12" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
            </button>
            <button type="button" class="close-btn" aria-label="Fermer" data-win-cmd="win_close">
                <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" stroke-width="1.3"/></svg>
            </button>
        `;
        controls.addEventListener('click', (e) => {
            const btn = (e.target as HTMLElement)?.closest('button[data-win-cmd]') as HTMLButtonElement | null;
            const cmd = btn?.dataset['winCmd'];
            if (cmd) {
                fetch(`http://moodleipc.localhost/${cmd}`).catch(() => {});
            }
        });

        document.body.appendChild(dragZone);
        document.body.appendChild(controls);

        // Two-finger horizontal trackpad swipe: back / forward navigation on PC.
        let swipeAccX = 0;
        let swipeResetTimer: ReturnType<typeof setTimeout> | undefined;
        let swipeCooldownUntil = 0;
        window.addEventListener('wheel', (ev: WheelEvent) => {
            if (Date.now() < swipeCooldownUntil) {
                return;
            }
            const target = ev.target as HTMLElement | null;
            if (target?.closest('input, textarea, ion-segment, .oled-tt-days')) {
                return;
            }
            if (Math.abs(ev.deltaX) <= Math.abs(ev.deltaY) * 1.4 || Math.abs(ev.deltaX) < 6) {
                return;
            }
            swipeAccX += ev.deltaX;
            if (swipeResetTimer) {
                clearTimeout(swipeResetTimer);
            }
            swipeResetTimer = setTimeout(() => {
                swipeAccX = 0;
            }, 180);

            if (swipeAccX <= -120) {
                swipeAccX = 0;
                swipeCooldownUntil = Date.now() + 600;
                window.history.back();
            } else if (swipeAccX >= 120) {
                swipeAccX = 0;
                swipeCooldownUntil = Date.now() + 600;
                window.history.forward();
            }
        }, { passive: true });

        // PC keyboard shortcuts: Ctrl+K (global search), Ctrl+1..5 (dock tabs), Ctrl+R (refresh).
        window.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (!ev.ctrlKey && !ev.metaKey) {
                return;
            }
            const key = ev.key.toLowerCase();
            if (key === 'k') {
                ev.preventDefault();
                this.openGlobalSearch();

                return;
            }
            if (key === 'r') {
                ev.preventDefault();
                window.location.reload();

                return;
            }
            if (/^[1-5]$/.test(key)) {
                const idx = Number(key) - 1;
                const btns = Array.from(
                    document.querySelectorAll('ion-tab-bar.mainmenu-tabs ion-tab-button:not([hidden])'),
                ) as HTMLElement[];
                if (btns[idx]) {
                    ev.preventDefault();
                    btns[idx].click();
                }
            }
        });
    }

    /**
     * Unified global search modal (courses, PDFs) on Android & PC (Ctrl+K on PC).
     */
    openGlobalSearch(): void {
        let overlay = document.getElementById('oled-global-search-overlay') as HTMLDivElement | null;
        if (overlay) {
            overlay.style.display = 'flex';
            const input = overlay.querySelector('input') as HTMLInputElement | null;
            input?.focus();
            input?.select();

            return;
        }

        const style = document.createElement('style');
        style.textContent = `
            #oled-global-search-overlay {
                position: fixed;
                inset: 0;
                z-index: 100000;
                background: rgba(0, 0, 0, 0.55);
                backdrop-filter: blur(6px);
                display: flex;
                align-items: flex-start;
                justify-content: center;
                padding-top: 90px;
            }
            #oled-global-search-box {
                width: min(560px, 92vw);
                border-radius: 16px;
                background: #ffffff;
                color: #111111;
                border: 1px solid rgba(0, 0, 0, 0.14);
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
                overflow: hidden;
            }
            html.dark #oled-global-search-box {
                background: #141414;
                color: #f5f5f5;
                border-color: rgba(255, 255, 255, 0.16);
            }
            #oled-global-search-input {
                width: 100%;
                padding: 14px 16px;
                font-size: 15px;
                border: none;
                border-bottom: 1px solid rgba(128, 128, 128, 0.25);
                background: transparent;
                color: inherit;
                outline: none;
            }
            #oled-global-search-results {
                max-height: 360px;
                overflow-y: auto;
                padding: 6px;
            }
            .oled-gs-item {
                padding: 9px 12px;
                border-radius: 10px;
                cursor: pointer;
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                font-size: 13.5px;
            }
            .oled-gs-item:hover {
                background: rgba(var(--ion-color-primary-rgb), 0.14);
            }
            .oled-gs-tag {
                font-size: 11px;
                font-weight: 700;
                padding: 2px 7px;
                border-radius: 999px;
                background: rgba(128, 128, 128, 0.18);
            }
        `;
        document.head.appendChild(style);

        overlay = document.createElement('div');
        overlay.id = 'oled-global-search-overlay';
        const placeholder = this.isDesktopApp()
            ? 'Rechercher un cours ou un PDF… (Échap pour fermer)'
            : 'Rechercher un cours ou un PDF…';
        overlay.innerHTML = `
            <div id="oled-global-search-box">
                <input id="oled-global-search-input" type="text" placeholder="${placeholder}" />
                <div id="oled-global-search-results">
                    <div class="oled-gs-item" style="opacity: 0.65;">Chargement des cours et PDF…</div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const inputEl = overlay.querySelector('#oled-global-search-input') as HTMLInputElement;
        const resultsEl = overlay.querySelector('#oled-global-search-results') as HTMLDivElement;

        const close = (): void => {
            overlay!.style.display = 'none';
        };
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                close();
            }
        });
        inputEl.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                close();
            }
        });

        let cachedItems: { label: string; tag: string; onClick: () => void }[] = [];
        const render = (q: string): void => {
            const lower = q.trim().toLowerCase();
            const filtered = lower
                ? cachedItems.filter(it => it.label.toLowerCase().includes(lower) || it.tag.toLowerCase().includes(lower))
                : cachedItems.slice(0, 12);
            resultsEl.innerHTML = '';
            for (const it of filtered.slice(0, 20)) {
                const row = document.createElement('div');
                row.className = 'oled-gs-item';
                const label = document.createElement('span');
                label.textContent = it.label;
                const tag = document.createElement('span');
                tag.className = 'oled-gs-tag';
                tag.textContent = it.tag;
                row.appendChild(label);
                row.appendChild(tag);
                row.addEventListener('click', () => {
                    close();
                    it.onClick();
                });
                resultsEl.appendChild(row);
            }
            if (filtered.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'oled-gs-item';
                empty.style.opacity = '0.6';
                empty.textContent = 'Aucun résultat.';
                resultsEl.appendChild(empty);
            }
        };

        inputEl.addEventListener('input', () => render(inputEl.value));
        inputEl.focus();

        (async () => {
            const items: { label: string; tag: string; onClick: () => void }[] = [];
            try {
                const { CoreCourses } = await import('@features/courses/services/courses');
                const { CoreCourse } = await import('@features/course/services/course');
                const { CoreCourseHelper } = await import('@features/course/services/course-helper');
                const courses = await CoreCourses.getUserCourses(false).catch(() => []);
                for (const c of courses) {
                    items.push({
                        label: c.fullname || c.shortname,
                        tag: 'Cours',
                        onClick: () => {
                            CoreCourseHelper.openCourse(c);
                        },
                    });
                    const sections = await CoreCourse.getSections(c.id).catch(() => []);
                    for (const sec of sections) {
                        const secAny = sec as {
                            modules?: { name?: string; contents?: { filename?: string; mimetype?: string; fileurl?: string }[] }[];
                            contents?: { name?: string; contents?: { filename?: string; mimetype?: string; fileurl?: string }[] }[];
                        };
                        for (const mod of secAny.modules || secAny.contents || []) {
                            const pdf = (mod.contents || []).find(
                                f => f.fileurl && (f.filename?.toLowerCase().endsWith('.pdf') || f.mimetype === 'application/pdf'),
                            );
                            if (pdf?.fileurl) {
                                items.push({
                                    label: `${pdf.filename || mod.name} — ${c.shortname || c.fullname}`,
                                    tag: 'PDF',
                                    onClick: () => {
                                        if (this.isDesktopApp()) {
                                            fetch(`http://moodleipc.localhost/open_external_url?url=${encodeURIComponent(pdf.fileurl!)}`).catch(() => {});
                                        } else {
                                            window.open(pdf.fileurl!, '_system');
                                        }
                                    },
                                });
                            }
                        }
                    }
                }
            } catch {
                // Ignore search load errors.
            }
            cachedItems = items;
            render(inputEl.value);
        })();
    }

    applyCardRadius(radius: CoreOledCardRadius): void {
        const root = document.documentElement.style;
        const map: Record<CoreOledCardRadius, { card: string; btn: string }> = {
            small: { card: '8px', btn: '6px' },
            normal: { card: '14px', btn: '10px' },
            large: { card: '20px', btn: '16px' },
        };
        const cfg = map[radius] || map.normal;
        root.setProperty('--oled-radius', cfg.card);
        root.setProperty('--oled-btn-radius', cfg.btn);
        root.setProperty('--core-card-radius', cfg.card);
    }

    async setCardRadius(radius: CoreOledCardRadius): Promise<void> {
        const effective = this.isDesktopApp() ? 'normal' : radius;
        CoreOledRuntimePrefs.cardRadius = effective;
        this.applyCardRadius(effective);
        await CoreConfig.set('CoreOledCardRadius', radius);
    }

    applyDensity(density: CoreOledDensity): void {
        const cls = document.documentElement.classList;
        cls.toggle('oled-density-compact', density === 'compact');
        cls.toggle('oled-density-comfortable', density === 'comfortable');
    }

    async setDensity(density: CoreOledDensity): Promise<void> {
        CoreOledRuntimePrefs.density = density;
        this.applyDensity(density);
        await CoreConfig.set('CoreOledDensity', density);
    }

    applyBlurIntensity(blur: CoreOledBlurIntensity): void {
        const map: Record<CoreOledBlurIntensity, string> = {
            light: '8px',
            medium: '18px',
            strong: '30px',
        };
        document.documentElement.style.setProperty('--oled-blur', map[blur] || map.medium);
    }

    async setBlurIntensity(blur: CoreOledBlurIntensity): Promise<void> {
        const effective = this.isDesktopApp() ? 'medium' : blur;
        CoreOledRuntimePrefs.blurIntensity = effective;
        this.applyBlurIntensity(effective);
        await CoreConfig.set('CoreOledBlurIntensity', blur);
    }

    applyShowCategoryBadges(show: boolean): void {
        document.documentElement.classList.toggle('oled-hide-category-badges', !show);
    }

    async setShowCategoryBadges(show: boolean): Promise<void> {
        CoreOledRuntimePrefs.showCategoryBadges = show;
        this.applyShowCategoryBadges(show);
        await CoreConfig.set('CoreOledShowCategoryBadges', show ? 1 : 0);
    }

    async setSwipeTabs(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.swipeTabs = enabled;
        await CoreConfig.set('CoreOledSwipeTabs', enabled ? 1 : 0);
    }

    async setScrollToTopButton(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.scrollToTopButton = enabled;
        await CoreConfig.set('CoreOledScrollToTopButton', enabled ? 1 : 0);
    }

    async setHeaderAutoHide(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.headerAutoHide = enabled;
        document.documentElement.classList.toggle('oled-header-autohide', enabled);
        if (!enabled) {
            document.documentElement.classList.remove('oled-header-hidden');
        }
        await CoreConfig.set('CoreOledHeaderAutoHide', enabled ? 1 : 0);
    }

    applyFontChoice(choice: CoreOledFontChoice): void {
        const cls = document.documentElement.classList;
        cls.remove('oled-font-system', 'oled-font-inter', 'oled-font-jetbrains', 'oled-font-opendyslexic', 'oled-font-serif');
        const root = document.documentElement.style;
        const stacks: Record<CoreOledFontChoice, string | null> = {
            app: null,
            system: '"SamsungOneLocal", "SamsungOne", "SamsungOneUI", "One UI Sans", "sec", "sec-roboto", system-ui, sans-serif',
            inter: '"Inter", "SamsungOneLocal", system-ui, -apple-system, sans-serif',
            jetbrains: '"JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, monospace',
            opendyslexic: '"OpenDyslexic", "Comic Sans MS", "Verdana", sans-serif',
            serif: 'Georgia, "Noto Serif", "Times New Roman", serif',
        };
        if (choice === 'inter' || choice === 'jetbrains') {
            this.ensureExternalFontLink(choice);
        }
        const stack = stacks[choice];
        if (stack) {
            cls.add(`oled-font-${choice}`);
            root.setProperty('--ion-default-font', stack);
            root.setProperty('--ion-font-family', stack);
            root.setProperty('--bs-body-font-family', stack);
            root.setProperty('--bs-font-sans-serif', stack);
        } else {
            root.removeProperty('--ion-default-font');
            root.removeProperty('--ion-font-family');
            root.removeProperty('--bs-body-font-family');
            root.removeProperty('--bs-font-sans-serif');
        }
    }

    protected ensureExternalFontLink(choice: 'inter' | 'jetbrains'): void {
        const id = `oled-font-link-${choice}`;
        if (document.getElementById(id)) {
            return;
        }
        const link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        link.href = choice === 'inter'
            ? 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap'
            : 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600;700&display=swap';
        document.head.appendChild(link);
    }

    async setFontChoice(choice: CoreOledFontChoice): Promise<void> {
        CoreOledRuntimePrefs.fontChoice = choice;
        this.applyFontChoice(choice);
        await CoreConfig.set('CoreOledFontChoice', choice);
    }

    applyTypography(): void {
        const lhMap: Record<CoreOledLineHeight, string> = { compact: '1.25', normal: '1.45', relaxed: '1.7' };
        const lsMap: Record<CoreOledLetterSpacing, string> = { tight: '-0.015em', normal: '0em', wide: '0.03em' };
        const isCustom = CoreOledRuntimePrefs.lineHeight !== 'normal' || CoreOledRuntimePrefs.letterSpacing !== 'normal';
        document.documentElement.classList.toggle('oled-typo-custom', isCustom);
        document.documentElement.style.setProperty('--oled-line-height', lhMap[CoreOledRuntimePrefs.lineHeight] || '1.45');
        document.documentElement.style.setProperty('--oled-letter-spacing', lsMap[CoreOledRuntimePrefs.letterSpacing] || '0em');
    }

    async setLineHeight(lh: CoreOledLineHeight): Promise<void> {
        CoreOledRuntimePrefs.lineHeight = lh;
        this.applyTypography();
        await CoreConfig.set('CoreOledLineHeight', lh);
    }

    async setLetterSpacing(ls: CoreOledLetterSpacing): Promise<void> {
        CoreOledRuntimePrefs.letterSpacing = ls;
        this.applyTypography();
        await CoreConfig.set('CoreOledLetterSpacing', ls);
    }

    applyDarkSurface(surface: CoreOledDarkSurface): void {
        const cls = document.documentElement.classList;
        cls.remove('oled-surface-carbon', 'oled-surface-midnight', 'oled-surface-forest');
        if (surface !== 'oled') {
            cls.add(`oled-surface-${surface}`);
        }
        if (!this.isDesktopApp()) {
            try {
                CoreApp.setSystemUIColors();
            } catch {
                // Ignore StatusBar errors.
            }
        }
    }

    async setDarkSurface(surface: CoreOledDarkSurface): Promise<void> {
        CoreOledRuntimePrefs.darkSurface = surface;
        this.applyDarkSurface(surface);
        await CoreConfig.set('CoreOledDarkSurface', surface);
    }

    protected configureAutoThemeTimer(): void {
        if (this.autoThemeTimer) {
            clearInterval(this.autoThemeTimer);
            this.autoThemeTimer = undefined;
        }
        if (!CoreOledRuntimePrefs.autoThemeSchedule) {
            this.clearSkyTheme();

            return;
        }
        this.applyAutoThemeSchedule();
        this.autoThemeTimer = setInterval(() => {
            if (this.skyPreviewMinutes === null) {
                this.applyAutoThemeSchedule();
            }
        }, 30000);
    }

    protected getEffectiveSkyAnchors(): { lightStart: number; darkStart: number } {
        if (CoreOledRuntimePrefs.autoThemeUseSolar && CoreOledRuntimePrefs.solarInfo) {
            return {
                lightStart: CoreOledRuntimePrefs.solarInfo.sunriseMin / 60,
                darkStart: CoreOledRuntimePrefs.solarInfo.sunsetMin / 60,
            };
        }

        return {
            lightStart: CoreOledRuntimePrefs.autoThemeLightStart,
            darkStart: CoreOledRuntimePrefs.autoThemeDarkStart,
        };
    }

    formatMinutesHHMM(mins: number): string {
        const m = ((Math.round(mins) % 1440) + 1440) % 1440;
        const hh = String(Math.floor(m / 60)).padStart(2, '0');
        const mm = String(m % 60).padStart(2, '0');

        return `${hh}h${mm}`;
    }

    protected getLocalDateStr(d = new Date()): string {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');

        return `${y}-${m}-${day}`;
    }

    protected parseIsoTimeMinutes(iso?: string): number | null {
        if (!iso) {
            return null;
        }
        const match = /T(\d{2}):(\d{2})/.exec(iso);
        if (!match) {
            return null;
        }

        return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
    }

    protected wmoWeatherLabel(code?: number): string {
        if (code === undefined || code === null) {
            return '';
        }
        if (code === 0) {
            return 'Ciel dégagé';
        }
        if (code === 1 || code === 2) {
            return 'Peu nuageux';
        }
        if (code === 3) {
            return 'Couvert';
        }
        if (code === 45 || code === 48) {
            return 'Brouillard';
        }
        if (code >= 51 && code <= 57) {
            return 'Bruine';
        }
        if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
            return 'Pluie';
        }
        if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) {
            return 'Neige';
        }
        if (code >= 95 && code <= 99) {
            return 'Orage';
        }

        return '';
    }

    protected async fetchJsonWithTimeout<T>(url: string, timeoutMs = 8000): Promise<T> {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
            const res = await fetch(url, { signal: ctrl.signal });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }

            return (await res.json()) as T;
        } finally {
            clearTimeout(timer);
        }
    }

    async refreshSolarWeather(force = false): Promise<CoreOledSolarInfo | null> {
        if (!CoreOledRuntimePrefs.solarInfo) {
            try {
                const raw = localStorage.getItem('oled_solar_cache');
                if (raw) {
                    CoreOledRuntimePrefs.solarInfo = JSON.parse(raw) as CoreOledSolarInfo;
                }
            } catch {
                // Ignore cache parse error.
            }
        }

        const today = this.getLocalDateStr();
        const lat = CoreOledRuntimePrefs.solarLat;
        const lon = CoreOledRuntimePrefs.solarLon;
        const existing = CoreOledRuntimePrefs.solarInfo;
        const isFresh = existing
            && existing.date === today
            && Math.abs(existing.lat - lat) < 0.02
            && Math.abs(existing.lon - lon) < 0.02
            && (Date.now() - existing.updatedAt) < 3 * 3600 * 1000;

        if (!force && isFresh) {
            return existing;
        }

        try {
            const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
                + '&daily=sunrise,sunset&current=temperature_2m,weather_code&timezone=auto&forecast_days=1';
            const data = await this.fetchJsonWithTimeout<{
                daily?: { sunrise?: string[]; sunset?: string[] };
                current?: { temperature_2m?: number; weather_code?: number };
            }>(url);
            const sunriseMin = this.parseIsoTimeMinutes(data.daily?.sunrise?.[0]);
            const sunsetMin = this.parseIsoTimeMinutes(data.daily?.sunset?.[0]);
            if (sunriseMin === null || sunsetMin === null) {
                return existing;
            }
            const rawTemp = data.current?.temperature_2m;
            const weatherCode = data.current?.weather_code;
            const info: CoreOledSolarInfo = {
                date: today,
                city: CoreOledRuntimePrefs.solarCity,
                lat,
                lon,
                sunriseMin,
                sunsetMin,
                tempC: typeof rawTemp === 'number' && Number.isFinite(rawTemp) ? Math.round(rawTemp * 10) / 10 : undefined,
                weatherCode,
                weatherLabel: this.wmoWeatherLabel(weatherCode),
                updatedAt: Date.now(),
            };
            CoreOledRuntimePrefs.solarInfo = info;
            try {
                localStorage.setItem('oled_solar_cache', JSON.stringify(info));
            } catch {
                // Ignore storage quota error.
            }
            if (CoreOledRuntimePrefs.autoThemeSchedule) {
                this.applyAutoThemeSchedule();
            }

            return info;
        } catch {
            return existing;
        }
    }

    async setSolarCityByName(cityQuery: string): Promise<{ ok: boolean; info?: CoreOledSolarInfo | null; error?: string }> {
        const q = cityQuery.trim();
        if (!q) {
            return { ok: false, error: 'Entre un nom de ville.' };
        }
        try {
            const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=fr&format=json`;
            const data = await this.fetchJsonWithTimeout<{
                results?: { name: string; country?: string; latitude: number; longitude: number }[];
            }>(url);
            const first = data.results?.[0];
            if (!first) {
                return { ok: false, error: 'Ville introuvable.' };
            }
            const display = first.country ? `${first.name}, ${first.country}` : first.name;
            CoreOledRuntimePrefs.solarCity = display;
            CoreOledRuntimePrefs.solarLat = first.latitude;
            CoreOledRuntimePrefs.solarLon = first.longitude;
            await CoreConfig.set('CoreOledSolarCity', display);
            await CoreConfig.set('CoreOledSolarLat', first.latitude);
            await CoreConfig.set('CoreOledSolarLon', first.longitude);
            const info = await this.refreshSolarWeather(true);

            return { ok: true, info };
        } catch {
            return { ok: false, error: 'Impossible de joindre Open-Meteo.' };
        }
    }

    async setAutoThemeUseSolar(enabled: boolean): Promise<CoreOledSolarInfo | null> {
        CoreOledRuntimePrefs.autoThemeUseSolar = enabled;
        await CoreConfig.set('CoreOledAutoThemeUseSolar', enabled ? 1 : 0);
        if (enabled) {
            const info = await this.refreshSolarWeather(false);
            this.applyAutoThemeSchedule();

            return info;
        }
        this.applyAutoThemeSchedule();

        return CoreOledRuntimePrefs.solarInfo;
    }

    buildSkyGradientBarCss(): string {
        const parts: string[] = [];
        const steps = 48;
        for (let i = 0; i <= steps; i++) {
            const pct = Math.round((i / steps) * 1000) / 10;
            const color = this.computeSkyPalette(i * 30).bg;
            parts.push(`${color} ${pct}%`);
        }

        return `linear-gradient(90deg, ${parts.join(', ')})`;
    }

    computeSkyPalette(
        minutes: number,
        lightStart?: number,
        darkStart?: number,
    ): CoreOledSkySnapshot {
        const anchors = this.getEffectiveSkyAnchors();
        const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
        const hour = m / 60;
        const s = Math.max(0, Math.min(23.98, lightStart ?? anchors.lightStart));
        const e = Math.max(0, Math.min(23.98, darkStart ?? anchors.darkStart));
        const rawSpan = e > s ? (e - s) : ((24 - s) + e);
        const daySpan = Math.max(4, Math.min(20, rawSpan));
        const nightSpan = 24 - daySpan;
        const dawnPre = Math.min(2.2, nightSpan * 0.25);
        const duskPost = Math.min(2.2, nightSpan * 0.25);
        const dayHalf = Math.min(2.2, daySpan * 0.28);

        const stops: { offset: number; phase: string; top: string; bg: string; bottom: string; card: string; border: string }[] = [
            { offset: 0, phase: 'Nuit OLED', top: '#000000', bg: '#000000', bottom: '#000000', card: '#0a0a0d', border: '#1c1c1e' },
            { offset: dawnPre * 0.35, phase: 'Pré-aube', top: '#09142b', bg: '#0f1f40', bottom: '#182b52', card: '#132447', border: '#243a69' },
            { offset: dawnPre * 0.65, phase: 'Aube', top: '#2e1a42', bg: '#4e2752', bottom: '#7a3e5e', card: '#3f2247', border: '#693c6e' },
            { offset: dawnPre * 0.88, phase: 'Lever du soleil', top: '#6e324b', bg: '#8c4257', bottom: '#ad5864', card: '#75364e', border: '#ab6070' },
            { offset: dawnPre + dayHalf * 0.08, phase: 'Aube dorée', top: '#e8b8b8', bg: '#f8d7be', bottom: '#fdf0df', card: '#fff5ec', border: '#ebd2be' },
            { offset: dawnPre + dayHalf * 0.48, phase: 'Matin', top: '#a9d2f7', bg: '#cfe6fb', bottom: '#eef4fa', card: '#f5fafe', border: '#d6e7f7' },
            { offset: dawnPre + dayHalf, phase: 'Plein jour', top: '#7ebcf7', bg: '#bfe0ff', bottom: '#e4f2ff', card: '#f2f8ff', border: '#d4e8fb' },
            { offset: dawnPre + daySpan - dayHalf, phase: 'Plein jour', top: '#8ac2f7', bg: '#c5e3ff', bottom: '#e8f4ff', card: '#f4f9ff', border: '#d8eafb' },
            { offset: dawnPre + daySpan - dayHalf * 0.45, phase: 'Heure dorée', top: '#e6b89c', bg: '#f4d0ae', bottom: '#fcebdd', card: '#fff6ee', border: '#ebd2be' },
            { offset: dawnPre + daySpan - dayHalf * 0.08, phase: 'Coucher du soleil', top: '#8f4763', bg: '#c87d76', bottom: '#eab59c', card: '#f3d5c5', border: '#d9a491' },
            { offset: dawnPre + daySpan + duskPost * 0.14, phase: 'Crépuscule', top: '#231438', bg: '#44204c', bottom: '#6b2f54', card: '#3a1d45', border: '#663a70' },
            { offset: dawnPre + daySpan + duskPost * 0.45, phase: 'Heure bleue', top: '#0a1530', bg: '#112044', bottom: '#1c3160', card: '#16274f', border: '#294073' },
            { offset: dawnPre + daySpan + duskPost * 0.78, phase: 'Bleu nuit', top: '#040814', bg: '#070e22', bottom: '#0c1633', card: '#0b142c', border: '#192952' },
            { offset: dawnPre + daySpan + duskPost, phase: 'Nuit OLED', top: '#000000', bg: '#000000', bottom: '#000000', card: '#0a0a0d', border: '#1c1c1e' },
        ];

        const origin = s - dawnPre;
        const rel = ((hour - origin) % 24 + 24) % 24;

        let a = stops[0];
        let b = stops[stops.length - 1];
        let f = 0;

        if (rel >= stops[stops.length - 1].offset) {
            a = stops[stops.length - 1];
            b = a;
            f = 0;
        } else {
            for (let i = 0; i < stops.length - 1; i++) {
                if (rel >= stops[i].offset && rel <= stops[i + 1].offset) {
                    a = stops[i];
                    b = stops[i + 1];
                    f = (rel - a.offset) / Math.max(0.0001, b.offset - a.offset);
                    break;
                }
            }
        }

        const t = f * f * (3 - 2 * f);
        const parse = (hex: string): [number, number, number] => [
            parseInt(hex.slice(1, 3), 16),
            parseInt(hex.slice(3, 5), 16),
            parseInt(hex.slice(5, 7), 16),
        ];
        const lerpRgb = (h1: string, h2: string): [number, number, number] => {
            const c1 = parse(h1);
            const c2 = parse(h2);

            return [
                Math.round(c1[0] + (c2[0] - c1[0]) * t),
                Math.round(c1[1] + (c2[1] - c1[1]) * t),
                Math.round(c1[2] + (c2[2] - c1[2]) * t),
            ];
        };
        const toHex = (rgb: [number, number, number]): string =>
            `#${rgb[0].toString(16).padStart(2, '0')}${rgb[1].toString(16).padStart(2, '0')}${rgb[2].toString(16).padStart(2, '0')}`;
        const toRgbStr = (rgb: [number, number, number]): string => `${rgb[0]}, ${rgb[1]}, ${rgb[2]}`;

        const topRgb = lerpRgb(a.top, b.top);
        const bgRgb = lerpRgb(a.bg, b.bg);
        const bottomRgb = lerpRgb(a.bottom, b.bottom);
        const cardRgb = lerpRgb(a.card, b.card);
        const borderRgb = lerpRgb(a.border, b.border);

        const srgb = (c: number): number => {
            const v = c / 255;

            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        const lum = 0.2126 * srgb(bgRgb[0]) + 0.7152 * srgb(bgRgb[1]) + 0.0722 * srgb(bgRgb[2]);
        const isDark = lum < 0.26;
        const isOled = lum < 0.008;

        return {
            minutes: m,
            phase: f < 0.5 ? a.phase : b.phase,
            isDark,
            top: toHex(topRgb),
            topRgb: toRgbStr(topRgb),
            bg: toHex(bgRgb),
            bgRgb: toRgbStr(bgRgb),
            bottom: toHex(bottomRgb),
            bottomRgb: toRgbStr(bottomRgb),
            card: toHex(cardRgb),
            border: toHex(borderRgb),
            text: isDark ? '#ffffff' : '#0b1b33',
            textRgb: isDark ? '255, 255, 255' : '11, 27, 51',
            subdued: isDark ? 'rgba(255, 255, 255, 0.68)' : 'rgba(11, 27, 51, 0.64)',
            glassCard: isOled ? '#0a0a0d' : (isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.72)'),
            cardBorder: isOled ? 'rgba(255, 255, 255, 0.12)' : (isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.78)'),
            pill: isOled ? '#121216' : (isDark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(255, 255, 255, 0.58)'),
            shadow: isDark ? '0 4px 16px rgba(0, 0, 0, 0.28)' : '0 6px 20px rgba(15, 45, 90, 0.07)',
        };
    }

    applySkyThemeAtMinutes(
        minutes: number,
        opts?: { isScrubbing?: boolean; syncSystemUi?: boolean },
    ): CoreOledSkySnapshot {
        const snap = this.computeSkyPalette(minutes);
        const key = `${snap.top}|${snap.bg}|${snap.bottom}|${snap.isDark}`;
        const root = document.documentElement;
        root.classList.add('oled-sky-active');

        if (key !== this.lastSkyKey) {
            if (!opts?.isScrubbing && this.lastSkyKey !== '') {
                this.enableThemeTransitionBriefly();
            }
            this.lastSkyKey = key;
            const st = root.style;
            st.setProperty('--oled-sky-top', snap.top);
            st.setProperty('--oled-sky-top-rgb', snap.topRgb);
            st.setProperty('--oled-sky-bg', snap.bg);
            st.setProperty('--oled-sky-bg-rgb', snap.bgRgb);
            st.setProperty('--oled-sky-bottom', snap.bottom);
            st.setProperty('--oled-sky-bottom-rgb', snap.bottomRgb);
            st.setProperty('--oled-sky-card', snap.card);
            st.setProperty('--oled-sky-border', snap.border);
            st.setProperty('--oled-sky-text', snap.text);
            st.setProperty('--oled-sky-text-rgb', snap.textRgb);
            st.setProperty('--oled-sky-subdued', snap.subdued);
            st.setProperty('--oled-sky-glass-card', snap.glassCard);
            st.setProperty('--oled-sky-card-border', snap.cardBorder);
            st.setProperty('--oled-sky-pill', snap.pill);
            st.setProperty('--oled-sky-shadow', snap.shadow);
            st.setProperty('--oled-sky-gradient', `linear-gradient(180deg, ${snap.top} 0%, ${snap.bg} 52%, ${snap.bottom} 100%)`);
        }

        this.toggleDarkMode(snap.isDark);

        if (!this.isDesktopApp()) {
            const now = Date.now();
            if (opts?.syncSystemUi !== false || now - this.lastSkySystemUiSync >= 120) {
                this.lastSkySystemUiSync = now;
                try {
                    CoreApp.setSystemUIColors();
                } catch {
                    // Ignore StatusBar errors.
                }
            }
        }

        return snap;
    }

    clearSkyTheme(): void {
        this.lastSkyKey = '';
        this.skyPreviewMinutes = null;
        const root = document.documentElement;
        root.classList.remove('oled-sky-active');
        const st = root.style;
        [
            '--oled-sky-top',
            '--oled-sky-top-rgb',
            '--oled-sky-bg',
            '--oled-sky-bg-rgb',
            '--oled-sky-bottom',
            '--oled-sky-bottom-rgb',
            '--oled-sky-card',
            '--oled-sky-border',
            '--oled-sky-text',
            '--oled-sky-text-rgb',
            '--oled-sky-subdued',
            '--oled-sky-glass-card',
            '--oled-sky-card-border',
            '--oled-sky-pill',
            '--oled-sky-shadow',
            '--oled-sky-gradient',
        ].forEach((prop) => st.removeProperty(prop));
    }

    getCurrentSkySnapshot(minutesOverride?: number | null): CoreOledSkySnapshot {
        const now = new Date();
        const mins = minutesOverride ?? this.skyPreviewMinutes ?? (now.getHours() * 60 + now.getMinutes());

        return this.computeSkyPalette(mins);
    }

    setSkyPreviewMinutes(minutes: number | null, syncSystemUi = false): CoreOledSkySnapshot | null {
        this.skyPreviewMinutes = minutes;
        if (!CoreOledRuntimePrefs.autoThemeSchedule) {
            return null;
        }
        if (minutes === null) {
            return this.applyAutoThemeSchedule();
        }

        return this.applySkyThemeAtMinutes(minutes, { isScrubbing: !syncSystemUi, syncSystemUi });
    }

    applyAutoThemeSchedule(): CoreOledSkySnapshot | null {
        if (!CoreOledRuntimePrefs.autoThemeSchedule) {
            return null;
        }
        const now = new Date();
        const mins = this.skyPreviewMinutes !== null
            ? this.skyPreviewMinutes
            : (now.getHours() * 60 + now.getMinutes());

        return this.applySkyThemeAtMinutes(mins, { isScrubbing: false, syncSystemUi: true });
    }

    async setAutoThemeSchedule(enabled: boolean, lightStart?: number, darkStart?: number): Promise<void> {
        CoreOledRuntimePrefs.autoThemeSchedule = enabled;
        if (typeof lightStart === 'number') {
            CoreOledRuntimePrefs.autoThemeLightStart = Math.max(0, Math.min(23, Math.round(lightStart)));
            await CoreConfig.set('CoreOledAutoThemeLightStart', CoreOledRuntimePrefs.autoThemeLightStart);
        }
        if (typeof darkStart === 'number') {
            CoreOledRuntimePrefs.autoThemeDarkStart = Math.max(0, Math.min(23, Math.round(darkStart)));
            await CoreConfig.set('CoreOledAutoThemeDarkStart', CoreOledRuntimePrefs.autoThemeDarkStart);
        }
        await CoreConfig.set('CoreOledAutoThemeSchedule', enabled ? 1 : 0);
        if (!enabled) {
            this.clearSkyTheme();
            this.configureAutoThemeTimer();
            const savedScheme = await CoreConfig.get(CoreConfigSettingKey.COLOR_SCHEME, CoreColorScheme.DARK);
            this.setColorScheme(savedScheme);
            this.applyDarkSurface(CoreOledRuntimePrefs.darkSurface);
        } else {
            this.configureAutoThemeTimer();
            if (CoreOledRuntimePrefs.autoThemeUseSolar) {
                this.refreshSolarWeather(false).catch(() => {});
            }
        }
    }

    getSlotTypeColors(): Partial<CoreOledSlotTypeColors> {
        try {
            const raw = localStorage.getItem('oled_slot_type_colors');

            return raw ? (JSON.parse(raw) as Partial<CoreOledSlotTypeColors>) : {};
        } catch {
            return {};
        }
    }

    applySlotTypeColors(): void {
        const map = this.getSlotTypeColors();
        const root = document.documentElement.style;
        (['CS', 'TD', 'TME', 'TP', 'REM', 'OTHER'] as const).forEach((k) => {
            const cssVar = `--oled-slot-${k.toLowerCase()}`;
            const val = map[k];
            if (val && /^#[0-9a-f]{6}$/i.test(val)) {
                root.setProperty(cssVar, val);
            } else {
                root.removeProperty(cssVar);
            }
        });
    }

    setSlotTypeColor(type: keyof CoreOledSlotTypeColors, hex: string): void {
        const map = this.getSlotTypeColors();
        if (/^#[0-9a-f]{6}$/i.test(hex)) {
            map[type] = hex;
        } else {
            delete map[type];
        }
        localStorage.setItem('oled_slot_type_colors', JSON.stringify(map));
        this.applySlotTypeColors();
        import('@addons/calendar/services/timetable-s2')
            .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
            .catch(() => {});
    }

    resetSlotTypeColors(): void {
        localStorage.removeItem('oled_slot_type_colors');
        this.applySlotTypeColors();
        import('@addons/calendar/services/timetable-s2')
            .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
            .catch(() => {});
    }

    applyCardBorder(border: CoreOledCardBorder): void {
        const cls = document.documentElement.classList;
        cls.remove('oled-border-none', 'oled-border-subtle', 'oled-border-strong', 'oled-border-accent');
        cls.add(`oled-border-${border}`);
    }

    async setCardBorder(border: CoreOledCardBorder): Promise<void> {
        CoreOledRuntimePrefs.cardBorder = border;
        this.applyCardBorder(border);
        await CoreConfig.set('CoreOledCardBorder', border);
    }

    async setStatusBarTheme(theme: CoreOledStatusBarTheme): Promise<void> {
        CoreOledRuntimePrefs.statusBarTheme = theme;
        (window as unknown as { __oledStatusBarTheme?: string }).__oledStatusBarTheme = theme;
        localStorage.setItem('oled_status_bar_theme', theme);
        await CoreConfig.set('CoreOledStatusBarTheme', theme);
        if (!this.isDesktopApp()) {
            CoreApp.setStatusBarColor();
        }
    }

    applyCourseCardStyle(style: CoreOledCourseCardStyle): void {
        const cls = document.documentElement.classList;
        cls.remove('oled-card-flat', 'oled-card-bordered', 'oled-card-elevated', 'oled-card-accent-bar');
        cls.add(`oled-card-${style}`);
    }

    async setCourseCardStyle(style: CoreOledCourseCardStyle): Promise<void> {
        CoreOledRuntimePrefs.courseCardStyle = style;
        this.applyCourseCardStyle(style);
        await CoreConfig.set('CoreOledCourseCardStyle', style);
    }

    applyCustomAccentHex(hex: string): void {
        if (!/^#[0-9a-f]{6}$/i.test(hex)) {
            return;
        }
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const contrast = luminance > 0.58 ? '#000000' : '#ffffff';
        const contrastRgb = luminance > 0.58 ? '0, 0, 0' : '255, 255, 255';
        const root = document.documentElement.style;
        root.setProperty('--ion-color-primary', hex);
        root.setProperty('--ion-color-primary-rgb', `${r}, ${g}, ${b}`);
        root.setProperty('--ion-color-primary-contrast', contrast);
        root.setProperty('--ion-color-primary-contrast-rgb', contrastRgb);
        root.setProperty('--primary', hex);
        root.setProperty('--primary-contrast', contrast);
        root.setProperty('--core-link-color', hex);
    }

    async applyThemePreset(presetId: string): Promise<void> {
        const preset = CORE_OLED_THEME_PRESETS.find((p) => p.id === presetId);
        if (!preset) {
            return;
        }
        CoreOledRuntimePrefs.autoThemeSchedule = false;
        this.clearSkyTheme();
        await CoreConfig.set('CoreOledAutoThemeSchedule', 0);
        this.configureAutoThemeTimer();

        await CoreConfig.set(CoreConfigSettingKey.COLOR_SCHEME, preset.scheme);
        this.setColorScheme(preset.scheme);
        await this.setDarkSurface(preset.surface);
        if (preset.customHex) {
            localStorage.setItem('oled_custom_accent_hex', preset.customHex);
            await CoreConfig.set('CoreOledAccentColor', 'custom');
            this.applyCustomAccentHex(preset.customHex);
        } else {
            localStorage.removeItem('oled_custom_accent_hex');
            await CoreConfig.set('CoreOledAccentColor', preset.accentId);
            this.applyAccentColor(preset.accentId);
        }
        if (!this.isDesktopApp()) {
            await this.setCardRadius(preset.radius);
        }
        await this.setCardBorder(preset.border);
        await this.setCourseCardStyle(preset.cardStyle);
        if (!this.isDesktopApp()) {
            CoreApp.setSystemUIColors();
        }
        import('@addons/calendar/services/timetable-s2')
            .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
            .catch(() => {});
    }

    applyDockBottomOffset(offset: CoreOledDockBottomOffset): void {
        const map: Record<CoreOledDockBottomOffset, string> = {
            low: '4px',
            normal: '10px',
            high: '24px',
        };
        document.documentElement.style.setProperty('--oled-dock-bottom', map[offset] || '10px');
    }

    async setDockTabOrder(order: string[]): Promise<void> {
        CoreOledRuntimePrefs.dockTabOrder = order;
        await CoreConfig.set('CoreOledDockTabOrder', JSON.stringify(order));
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockHiddenTabs(hidden: string[]): Promise<void> {
        const clean = hidden.filter((t) => t !== 'more');
        CoreOledRuntimePrefs.dockHiddenTabs = clean;
        await CoreConfig.set('CoreOledDockHiddenTabs', JSON.stringify(clean));
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockShowLabels(show: boolean): Promise<void> {
        CoreOledRuntimePrefs.dockShowLabels = show;
        await CoreConfig.set('CoreOledDockShowLabels', show ? 1 : 0);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockSize(size: CoreOledDockSize): Promise<void> {
        CoreOledRuntimePrefs.dockSize = size;
        await CoreConfig.set('CoreOledDockSize', size);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockBottomOffset(offset: CoreOledDockBottomOffset): Promise<void> {
        CoreOledRuntimePrefs.dockBottomOffset = offset;
        this.applyDockBottomOffset(offset);
        await CoreConfig.set('CoreOledDockBottomOffset', offset);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockIndicatorStyle(style: CoreOledDockIndicatorStyle): Promise<void> {
        CoreOledRuntimePrefs.dockIndicatorStyle = style;
        await CoreConfig.set('CoreOledDockIndicatorStyle', style);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockPillTint(tint: CoreOledDockPillTint): Promise<void> {
        CoreOledRuntimePrefs.dockPillTint = tint;
        await CoreConfig.set('CoreOledDockPillTint', tint);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setDockDoubleTap(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.dockDoubleTapEnabled = enabled;
        await CoreConfig.set('CoreOledDockDoubleTap', enabled ? 1 : 0);
    }

    async setDockBadgeStyle(style: CoreOledDockBadgeStyle): Promise<void> {
        CoreOledRuntimePrefs.dockBadgeStyle = style;
        await CoreConfig.set('CoreOledDockBadgeStyle', style);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setScrollToTopSide(side: CoreOledScrollToTopSide): Promise<void> {
        CoreOledRuntimePrefs.scrollToTopSide = side;
        await CoreConfig.set('CoreOledScrollToTopSide', side);
        window.dispatchEvent(new Event('oled-scroll-top-config-changed'));
    }

    applyHeaderTitleStyle(style: CoreOledHeaderTitleStyle): void {
        const cls = document.documentElement.classList;
        cls.remove('oled-title-center', 'oled-title-large');
        if (style === 'center') {
            cls.add('oled-title-center');
        } else if (style === 'large') {
            cls.add('oled-title-large');
        }
    }

    async setHeaderTitleStyle(style: CoreOledHeaderTitleStyle): Promise<void> {
        CoreOledRuntimePrefs.headerTitleStyle = style;
        this.applyHeaderTitleStyle(style);
        await CoreConfig.set('CoreOledHeaderTitleStyle', style);
    }

    applyShowHeaderAvatar(show: boolean): void {
        document.documentElement.classList.toggle('oled-hide-avatar', !show);
    }

    async setShowHeaderAvatar(show: boolean): Promise<void> {
        CoreOledRuntimePrefs.showHeaderAvatar = show;
        this.applyShowHeaderAvatar(show);
        await CoreConfig.set('CoreOledShowHeaderAvatar', show ? 1 : 0);
    }

    async updateWidgetConfig(partial: Partial<CoreOledWidgetConfig>): Promise<void> {
        CoreOledRuntimePrefs.widgetConfig = { ...CoreOledRuntimePrefs.widgetConfig, ...partial };
        await CoreConfig.set('CoreOledWidgetConfig', JSON.stringify(CoreOledRuntimePrefs.widgetConfig));
        import('@addons/calendar/services/timetable-s2')
            .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
            .catch(() => {});
    }

    async setReminderVibrateStyle(style: CoreOledReminderVibrateStyle): Promise<void> {
        CoreOledRuntimePrefs.reminderVibrateStyle = style;
        await CoreConfig.set('CoreOledReminderVibrateStyle', style);
    }

    async setTimetableSwipeHide(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.timetableSwipeHide = enabled;
        await CoreConfig.set('CoreOledTimetableSwipeHide', enabled ? 1 : 0);
    }

    async setDesktopDownloadDir(dir: string): Promise<void> {
        CoreOledRuntimePrefs.desktopDownloadDir = dir.trim();
        await CoreConfig.set('CoreOledDesktopDownloadDir', CoreOledRuntimePrefs.desktopDownloadDir);
    }

    async detectScreenRefreshRate(): Promise<number> {
        this.lastRefreshDetectAt = Date.now();
        const snap = (raw: number): number => {
            if (raw >= 132) {
                return 144;
            }
            if (raw >= 105) {
                return 120;
            }
            if (raw >= 78) {
                return 90;
            }

            return 60;
        };

        if (!this.isDesktopApp()) {
            const win = window as unknown as {
                cordova?: {
                    plugins?: {
                        OledIcon?: {
                            getDisplayRefreshRate?: (
                                ok: (res: { currentHz?: number; maxHz?: number }) => void,
                                err: () => void,
                            ) => void;
                        };
                    };
                };
            };
            const nativeFn = win.cordova?.plugins?.OledIcon?.getDisplayRefreshRate;
            if (typeof nativeFn === 'function') {
                const nativeRes = await new Promise<{ currentHz: number; maxHz: number } | null>((resolve) => {
                    try {
                        nativeFn(
                            (res) => resolve({
                                currentHz: Number(res?.currentHz) || 60,
                                maxHz: Number(res?.maxHz) || 60,
                            }),
                            () => resolve(null),
                        );
                    } catch {
                        resolve(null);
                    }
                });
                if (nativeRes) {
                    const hz = snap(Math.max(nativeRes.currentHz, nativeRes.maxHz));
                    CoreOledRuntimePrefs.detectedRefreshRateHz = hz;
                    CoreOledRuntimePrefs.detectedRefreshRateIsLtpo = (nativeRes.maxHz - nativeRes.currentHz) >= 15;
                    this.applyAnimationSettings();

                    return hz;
                }
            } else if (!this.refreshRateDeviceReadyAttached) {
                this.refreshRateDeviceReadyAttached = true;
                document.addEventListener('deviceready', () => {
                    this.detectScreenRefreshRate().catch(() => {});
                }, { once: true });
            }
        }

        if (typeof window.requestAnimationFrame !== 'function') {
            return CoreOledRuntimePrefs.detectedRefreshRateHz;
        }

        const hz = await new Promise<number>((resolve) => {
            const deltas: number[] = [];
            let last = 0;
            let count = 0;
            const step = (ts: number): void => {
                if (last > 0) {
                    const dt = ts - last;
                    if (dt >= 2 && dt <= 50) {
                        deltas.push(dt);
                    }
                }
                last = ts;
                count++;
                if (count < 20 && deltas.length < 18) {
                    window.requestAnimationFrame(step);
                } else if (deltas.length < 4) {
                    resolve(60);
                } else {
                    deltas.sort((a, b) => a - b);
                    const median = deltas[Math.floor(deltas.length / 2)];
                    resolve(snap(1000 / median));
                }
            };
            window.requestAnimationFrame(step);
        });

        CoreOledRuntimePrefs.detectedRefreshRateHz = hz;
        CoreOledRuntimePrefs.detectedRefreshRateIsLtpo = false;
        this.applyAnimationSettings();

        return hz;
    }

    applyAnimationSettings(): void {
        const baseMap: Record<CoreOledAnimationSpeed, number> = {
            instant: 0,
            fast: 140,
            normal: 220,
            smooth: 340,
        };
        const base = baseMap[CoreOledRuntimePrefs.animationSpeed] ?? 220;
        const hz = CoreOledRuntimePrefs.detectedRefreshRateHz || 60;
        let eff = base;
        let easing = 'cubic-bezier(0.32, 0.72, 0, 1)';
        if (base > 0 && CoreOledRuntimePrefs.animationsAdaptRefreshRate) {
            const factor = hz >= 144 ? 0.80 : hz >= 120 ? 0.85 : hz >= 90 ? 0.92 : 1.05;
            eff = Math.round(base * factor);
            easing = hz >= 120
                ? 'cubic-bezier(0.22, 1, 0.36, 1)'
                : hz >= 90
                    ? 'cubic-bezier(0.25, 0.9, 0.3, 1)'
                    : 'cubic-bezier(0.32, 0.72, 0, 1)';
        }
        const root = document.documentElement;
        root.style.setProperty('--oled-anim-duration', `${eff}ms`);
        root.style.setProperty('--oled-anim-fast', `${Math.round(eff * 0.72)}ms`);
        root.style.setProperty('--oled-anim-easing', easing);
        root.dataset['oledAnimDuration'] = String(eff);
        root.dataset['oledAnimEasing'] = easing;
        root.classList.toggle('oled-anim-instant', eff === 0);
    }

    async setAnimationSpeed(speed: CoreOledAnimationSpeed): Promise<void> {
        CoreOledRuntimePrefs.animationSpeed = speed;
        this.applyAnimationSettings();
        await CoreConfig.set('CoreOledAnimationSpeed', speed);
    }

    async setAnimationsAdaptRefreshRate(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.animationsAdaptRefreshRate = enabled;
        this.applyAnimationSettings();
        await CoreConfig.set('CoreOledAnimAdaptHz', enabled ? 1 : 0);
        if (enabled) {
            this.detectScreenRefreshRate().catch(() => {});
        }
    }

    async setHapticLevel(level: CoreOledHapticLevel): Promise<void> {
        CoreOledRuntimePrefs.hapticLevel = level;
        await CoreConfig.set('CoreOledHapticLevel', level);
    }

    async setDockAutoHide(enabled: boolean): Promise<void> {
        CoreOledRuntimePrefs.dockAutoHide = enabled;
        await CoreConfig.set('CoreOledDockAutoHide', enabled ? 1 : 0);
    }

    async setDockStyle(style: CoreOledDockStyle): Promise<void> {
        CoreOledRuntimePrefs.dockStyle = this.isDesktopApp() ? 'classic' : style;
        await CoreConfig.set('CoreOledDockStyle', style);
        window.dispatchEvent(new Event('oled-dock-config-changed'));
    }

    async setStartTab(tab: string): Promise<void> {
        CoreOledRuntimePrefs.startTab = tab;
        await CoreConfig.set('CoreOledStartTab', tab);
    }

    /**
     * Export OLED settings and S1/S2 timetable data as a JSON string.
     */
    async exportBackupJson(): Promise<string> {
        const [
            accentColor,
            colorScheme,
            hapticLevel,
            dockAutoHide,
            headerAutoHide,
            dockStyle,
            startTab,
            fontChoice,
            cardRadius,
            density,
            blurIntensity,
            showCategoryBadges,
            swipeTabs,
            scrollToTopButton,
            timetableS1,
            timetableS2,
            groupS1,
            groupS2,
        ] = await Promise.all([
            CoreConfig.get<string>('CoreOledAccentColor', 'orange'),
            CoreConfig.get<string>(CoreConfigSettingKey.COLOR_SCHEME, ''),
            CoreConfig.get<CoreOledHapticLevel>('CoreOledHapticLevel', 'normal'),
            CoreConfig.get<number>('CoreOledDockAutoHide', 1),
            CoreConfig.get<number>('CoreOledHeaderAutoHide', 1),
            CoreConfig.get<CoreOledDockStyle>('CoreOledDockStyle', 'glass'),
            CoreConfig.get<string>('CoreOledStartTab', 'courses'),
            CoreConfig.get<CoreOledFontChoice>('CoreOledFontChoice', 'app'),
            CoreConfig.get<CoreOledCardRadius>('CoreOledCardRadius', 'normal'),
            CoreConfig.get<CoreOledDensity>('CoreOledDensity', 'normal'),
            CoreConfig.get<CoreOledBlurIntensity>('CoreOledBlurIntensity', 'medium'),
            CoreConfig.get<number>('CoreOledShowCategoryBadges', 1),
            CoreConfig.get<number>('CoreOledSwipeTabs', 1),
            CoreConfig.get<number>('CoreOledScrollToTopButton', 1),
            CoreConfig.get<string>('CoreOledTimetableCache_S1', ''),
            CoreConfig.get<string>('CoreOledTimetableCache_S2', ''),
            CoreConfig.get<string>('CoreOledTimetableSelectedGroup_S1', ''),
            CoreConfig.get<string>('CoreOledTimetableSelectedGroup_S2', ''),
        ]);

        const parseJsonSafe = (raw: string): unknown => {
            if (!raw) {
                return null;
            }
            try {
                return JSON.parse(raw);
            } catch {
                return null;
            }
        };

        const payload = {
            app: 'moodle-oled',
            version: 1,
            exportedAt: new Date().toISOString(),
            settings: {
                accentColor,
                colorScheme,
                hapticLevel,
                dockAutoHide: dockAutoHide === 1,
                headerAutoHide: headerAutoHide === 1,
                dockStyle,
                startTab,
                fontChoice,
                cardRadius,
                density,
                blurIntensity,
                showCategoryBadges: showCategoryBadges === 1,
                swipeTabs: swipeTabs === 1,
                scrollToTopButton: scrollToTopButton === 1,
            },
            timetable: {
                S1: parseJsonSafe(timetableS1),
                S2: parseJsonSafe(timetableS2),
                groupS1,
                groupS2,
            },
        };

        return JSON.stringify(payload, null, 2);
    }

    /**
     * Restore OLED settings and S1/S2 timetable data from a JSON backup string.
     */
    async importBackupJson(rawJson: string): Promise<{ settingsRestored: number; timetableRestored: boolean }> {
        const parsed = JSON.parse(rawJson) as {
            app?: string;
            settings?: Record<string, unknown>;
            timetable?: {
                S1?: unknown;
                S2?: unknown;
                groupS1?: string;
                groupS2?: string;
            };
        };

        if (!parsed || typeof parsed !== 'object' || (!parsed.settings && !parsed.timetable)) {
            throw new Error('Fichier de sauvegarde JSON invalide.');
        }

        let settingsRestored = 0;
        const s = parsed.settings;
        if (s && typeof s === 'object') {
            if (typeof s.accentColor === 'string') {
                await CoreConfig.set('CoreOledAccentColor', s.accentColor);
                this.applyAccentColor(s.accentColor);
                settingsRestored++;
            }
            if (typeof s.colorScheme === 'string' && s.colorScheme) {
                await CoreConfig.set(CoreConfigSettingKey.COLOR_SCHEME, s.colorScheme);
                this.setColorScheme(s.colorScheme as CoreColorScheme);
                settingsRestored++;
            }
            if (typeof s.hapticLevel === 'string') {
                await this.setHapticLevel(s.hapticLevel as CoreOledHapticLevel);
                settingsRestored++;
            }
            if (typeof s.dockAutoHide === 'boolean') {
                await this.setDockAutoHide(s.dockAutoHide);
                settingsRestored++;
            }
            if (typeof s.headerAutoHide === 'boolean') {
                await this.setHeaderAutoHide(s.headerAutoHide);
                settingsRestored++;
            }
            if (typeof s.dockStyle === 'string') {
                await this.setDockStyle(s.dockStyle as CoreOledDockStyle);
                settingsRestored++;
            }
            if (typeof s.startTab === 'string') {
                await this.setStartTab(s.startTab);
                settingsRestored++;
            }
            if (typeof s.fontChoice === 'string') {
                await this.setFontChoice(s.fontChoice as CoreOledFontChoice);
                settingsRestored++;
            }
            if (typeof s.cardRadius === 'string') {
                await this.setCardRadius(s.cardRadius as CoreOledCardRadius);
                settingsRestored++;
            }
            if (typeof s.density === 'string') {
                await this.setDensity(s.density as CoreOledDensity);
                settingsRestored++;
            }
            if (typeof s.blurIntensity === 'string') {
                await this.setBlurIntensity(s.blurIntensity as CoreOledBlurIntensity);
                settingsRestored++;
            }
            if (typeof s.showCategoryBadges === 'boolean') {
                await this.setShowCategoryBadges(s.showCategoryBadges);
                settingsRestored++;
            }
            if (typeof s.swipeTabs === 'boolean') {
                await this.setSwipeTabs(s.swipeTabs);
                settingsRestored++;
            }
            if (typeof s.scrollToTopButton === 'boolean') {
                await this.setScrollToTopButton(s.scrollToTopButton);
                settingsRestored++;
            }
        }

        let timetableRestored = false;
        const tt = parsed.timetable;
        if (tt && typeof tt === 'object') {
            if (tt.S1 && typeof tt.S1 === 'object') {
                await CoreConfig.set('CoreOledTimetableCache_S1', JSON.stringify(tt.S1));
                timetableRestored = true;
            }
            if (tt.S2 && typeof tt.S2 === 'object') {
                await CoreConfig.set('CoreOledTimetableCache_S2', JSON.stringify(tt.S2));
                timetableRestored = true;
            }
            if (typeof tt.groupS1 === 'string') {
                await CoreConfig.set('CoreOledTimetableSelectedGroup_S1', tt.groupS1);
            }
            if (typeof tt.groupS2 === 'string') {
                await CoreConfig.set('CoreOledTimetableSelectedGroup_S2', tt.groupS2);
            }
        }

        await this.loadOledPreferences();
        if (timetableRestored && !this.isDesktopApp()) {
            import('@addons/calendar/services/timetable-s2')
                .then(({ AddonCalendarTimetableS2 }) => AddonCalendarTimetableS2.syncAndroidWidget())
                .catch(() => {});
        }

        return { settingsRestored, timetableRestored };
    }

    /**
     * Apply and persist custom accent color.
     */
    applyAccentColor(accentId: string): void {
        const preset = CORE_OLED_ACCENT_COLORS.find((c) => c.id === accentId) ?? CORE_OLED_ACCENT_COLORS[0];
        const root = document.documentElement.style;

        if (preset.id === 'orange') {
            [
                '--primary',
                '--primary-shade',
                '--primary-tint',
                '--primary-contrast',
                '--ion-color-primary',
                '--ion-color-primary-rgb',
                '--ion-color-primary-contrast',
                '--ion-color-primary-contrast-rgb',
                '--ion-color-primary-shade',
                '--ion-color-primary-tint',
                '--core-link-color',
            ].forEach((prop) => root.removeProperty(prop));

            return;
        }

        root.setProperty('--primary', preset.hex);
        root.setProperty('--primary-shade', preset.shade);
        root.setProperty('--primary-tint', preset.tint);
        root.setProperty('--primary-contrast', preset.contrast);
        root.setProperty('--ion-color-primary', preset.hex);
        root.setProperty('--ion-color-primary-rgb', preset.rgb);
        root.setProperty('--ion-color-primary-contrast', preset.contrast);
        root.setProperty('--ion-color-primary-contrast-rgb', preset.contrastRgb);
        root.setProperty('--ion-color-primary-shade', preset.shade);
        root.setProperty('--ion-color-primary-tint', preset.tint);
        root.setProperty('--core-link-color', preset.tint);
    }

    /**
     * Toggles dark mode based on enabled boolean.
     *
     * @param enable True to enable dark mode, false to disable.
     */
    protected toggleDarkMode(enable = false): void {
        const isDark = this.isDarkModeEnabled();

        if (isDark !== enable) {
            CoreHTMLClasses.toggleModeClass('dark', enable);
            this.darkModeObservable.next(enable);

            CoreApp.setSystemUIColors();
        }
    }

    /**
     * Returns dark mode change observable.
     *
     * @returns Dark mode change observable.
     */
    onDarkModeChange(): Observable<boolean> {
        return this.darkModeObservable;
    }

    /**
     * Get if user enabled staging sites or not.
     *
     * @returns Staging sites.
     */
    async hasEnabledStagingSites(): Promise<boolean> {
        const staging = await CoreConfig.get<number>('stagingSites', 0);

        return !!staging;
    }

    /**
     * Persist staging sites enabled status and refresh app to apply changes.
     *
     * @param enabled Enabled or disabled staging sites.
     */
    async setEnabledStagingSites(enabled: boolean): Promise<void> {
        const reloadApp = !CoreSites.isLoggedIn();

        if (reloadApp) {
            await CoreAlerts.confirm('Are you sure that you want to enable/disable staging sites?');
        }

        await CoreConfig.set('stagingSites', enabled ? 1 : 0);

        if (!reloadApp) {
            return;
        }

        await CoreNavigator.navigate('/');
        window.location.reload();
    }

    /**
     * Get extra pages items to display in the developer settings page.
     *
     * @returns Extra items.
     */
    getDevExtraPageItems(): CoreSettingsHelperDevExtraPageItem[] {
        return [];
    }

}

export const CoreSettingsHelper = makeSingleton(CoreSettingsHelperProvider);

export type CoreOledHapticLevel = 'off' | 'light' | 'normal' | 'strong';
export type CoreOledDockStyle = 'glass' | 'oled' | 'classic';
export type CoreOledFontChoice = 'app' | 'system' | 'inter' | 'jetbrains' | 'opendyslexic' | 'serif';
export type CoreOledCardRadius = 'small' | 'normal' | 'large';
export type CoreOledDensity = 'compact' | 'normal' | 'comfortable';
export type CoreOledBlurIntensity = 'light' | 'medium' | 'strong';
export type CoreOledDarkSurface = 'oled' | 'carbon' | 'midnight' | 'forest';
export type CoreOledCardBorder = 'none' | 'subtle' | 'strong' | 'accent';
export type CoreOledStatusBarTheme = 'match' | 'oled' | 'accent' | 'tab';
export type CoreOledCourseCardStyle = 'flat' | 'bordered' | 'elevated' | 'accent-bar';
export type CoreOledDockSize = 'compact' | 'normal' | 'wide';
export type CoreOledDockBottomOffset = 'low' | 'normal' | 'high';
export type CoreOledDockIndicatorStyle = 'pill' | 'ring' | 'dot' | 'icon-only';
export type CoreOledDockPillTint = 'neutral' | 'accent';
export type CoreOledDockBadgeStyle = 'count' | 'dot' | 'hidden';
export type CoreOledScrollToTopSide = 'auto' | 'left' | 'right';
export type CoreOledHeaderTitleStyle = 'left' | 'center' | 'large';
export type CoreOledReminderVibrateStyle = 'short' | 'double' | 'silent';
export type CoreOledLineHeight = 'compact' | 'normal' | 'relaxed';
export type CoreOledLetterSpacing = 'tight' | 'normal' | 'wide';
export type CoreOledAnimationSpeed = 'instant' | 'fast' | 'normal' | 'smooth';
export type CoreOledSlotTypeColors = Record<'CS' | 'TD' | 'TME' | 'TP' | 'REM' | 'OTHER', string>;
export type CoreOledWidgetConfig = {
    theme: 'oled' | 'dark' | 'light' | 'auto';
    opacity: number;
    accent: string;
    showCountdown: boolean;
    showNextLine: boolean;
    clickTarget: 'calendar' | 'course' | 'courses';
    useUeColor: boolean;
    textSize: 'compact' | 'normal' | 'large';
};

export type CoreOledSolarInfo = {
    date: string;
    city: string;
    lat: number;
    lon: number;
    sunriseMin: number;
    sunsetMin: number;
    tempC?: number;
    weatherCode?: number;
    weatherLabel?: string;
    updatedAt: number;
};

export type CoreOledSkySnapshot = {
    minutes: number;
    phase: string;
    isDark: boolean;
    top: string;
    topRgb: string;
    bg: string;
    bgRgb: string;
    bottom: string;
    bottomRgb: string;
    card: string;
    border: string;
    text: string;
    textRgb: string;
    subdued: string;
    glassCard: string;
    cardBorder: string;
    pill: string;
    shadow: string;
};

export type CoreOledThemePreset = {
    id: string;
    name: string;
    scheme: CoreColorScheme;
    surface: CoreOledDarkSurface;
    accentId: string;
    customHex?: string;
    radius: CoreOledCardRadius;
    border: CoreOledCardBorder;
    cardStyle: CoreOledCourseCardStyle;
    swatch: string;
};

export const CORE_OLED_THEME_PRESETS: CoreOledThemePreset[] = [
    {
        id: 'sorbonne',
        name: 'Sorbonne OLED',
        scheme: CoreColorScheme.DARK,
        surface: 'oled',
        accentId: 'sorbonne',
        radius: 'large',
        border: 'subtle',
        cardStyle: 'bordered',
        swatch: '#3b82f6',
    },
    {
        id: 'nord',
        name: 'Nord',
        scheme: CoreColorScheme.DARK,
        surface: 'carbon',
        accentId: 'custom',
        customHex: '#88c0d0',
        radius: 'normal',
        border: 'subtle',
        cardStyle: 'elevated',
        swatch: '#88c0d0',
    },
    {
        id: 'dracula',
        name: 'Dracula',
        scheme: CoreColorScheme.DARK,
        surface: 'carbon',
        accentId: 'violet',
        radius: 'large',
        border: 'accent',
        cardStyle: 'elevated',
        swatch: '#a855f7',
    },
    {
        id: 'catppuccin',
        name: 'Catppuccin',
        scheme: CoreColorScheme.DARK,
        surface: 'midnight',
        accentId: 'rose',
        radius: 'large',
        border: 'subtle',
        cardStyle: 'accent-bar',
        swatch: '#f43f5e',
    },
    {
        id: 'monochrome',
        name: 'Monochrome',
        scheme: CoreColorScheme.DARK,
        surface: 'oled',
        accentId: 'custom',
        customHex: '#e5e7eb',
        radius: 'small',
        border: 'strong',
        cardStyle: 'flat',
        swatch: '#e5e7eb',
    },
    {
        id: 'minimal-light',
        name: 'Minimal Blanc',
        scheme: CoreColorScheme.LIGHT,
        surface: 'oled',
        accentId: 'sorbonne',
        radius: 'normal',
        border: 'subtle',
        cardStyle: 'elevated',
        swatch: '#ffffff',
    },
];

export const CoreOledRuntimePrefs: {
    hapticLevel: CoreOledHapticLevel;
    dockAutoHide: boolean;
    headerAutoHide: boolean;
    dockStyle: CoreOledDockStyle;
    startTab: string;
    fontChoice: CoreOledFontChoice;
    cardRadius: CoreOledCardRadius;
    density: CoreOledDensity;
    blurIntensity: CoreOledBlurIntensity;
    showCategoryBadges: boolean;
    swipeTabs: boolean;
    scrollToTopButton: boolean;
    darkSurface: CoreOledDarkSurface;
    autoThemeSchedule: boolean;
    autoThemeLightStart: number;
    autoThemeDarkStart: number;
    autoThemeUseSolar: boolean;
    solarCity: string;
    solarLat: number;
    solarLon: number;
    solarInfo: CoreOledSolarInfo | null;
    cardBorder: CoreOledCardBorder;
    statusBarTheme: CoreOledStatusBarTheme;
    activeMainMenuTab: string;
    courseCardStyle: CoreOledCourseCardStyle;
    dockTabOrder: string[];
    dockHiddenTabs: string[];
    dockShowLabels: boolean;
    dockSize: CoreOledDockSize;
    dockBottomOffset: CoreOledDockBottomOffset;
    dockIndicatorStyle: CoreOledDockIndicatorStyle;
    dockPillTint: CoreOledDockPillTint;
    dockDoubleTapEnabled: boolean;
    dockBadgeStyle: CoreOledDockBadgeStyle;
    scrollToTopSide: CoreOledScrollToTopSide;
    headerTitleStyle: CoreOledHeaderTitleStyle;
    showHeaderAvatar: boolean;
    widgetConfig: CoreOledWidgetConfig;
    reminderVibrateStyle: CoreOledReminderVibrateStyle;
    lineHeight: CoreOledLineHeight;
    letterSpacing: CoreOledLetterSpacing;
    animationSpeed: CoreOledAnimationSpeed;
    animationsAdaptRefreshRate: boolean;
    detectedRefreshRateHz: number;
    detectedRefreshRateIsLtpo: boolean;
    timetableSwipeHide: boolean;
    desktopDownloadDir: string;
} = {
    hapticLevel: 'normal',
    dockAutoHide: true,
    headerAutoHide: true,
    dockStyle: 'glass',
    startTab: 'courses',
    fontChoice: 'app',
    cardRadius: 'normal',
    density: 'normal',
    blurIntensity: 'medium',
    showCategoryBadges: true,
    swipeTabs: true,
    scrollToTopButton: true,
    darkSurface: 'oled',
    autoThemeSchedule: false,
    autoThemeLightStart: 8,
    autoThemeDarkStart: 19,
    autoThemeUseSolar: true,
    solarCity: 'Paris',
    solarLat: 48.8566,
    solarLon: 2.3522,
    solarInfo: null,
    cardBorder: 'subtle',
    statusBarTheme: 'match',
    activeMainMenuTab: 'courses',
    courseCardStyle: 'bordered',
    dockTabOrder: ['courses', 'messages', 'notifications', 'calendar'],
    dockHiddenTabs: [],
    dockShowLabels: false,
    dockSize: 'normal',
    dockBottomOffset: 'normal',
    dockIndicatorStyle: 'pill',
    dockPillTint: 'neutral',
    dockDoubleTapEnabled: true,
    dockBadgeStyle: 'count',
    scrollToTopSide: 'auto',
    headerTitleStyle: 'left',
    showHeaderAvatar: true,
    widgetConfig: {
        theme: 'oled',
        opacity: 100,
        accent: '',
        showCountdown: true,
        showNextLine: true,
        clickTarget: 'calendar',
        useUeColor: true,
        textSize: 'normal',
    },
    reminderVibrateStyle: 'short',
    lineHeight: 'normal',
    letterSpacing: 'normal',
    animationSpeed: 'normal',
    animationsAdaptRefreshRate: true,
    detectedRefreshRateHz: 60,
    detectedRefreshRateIsLtpo: false,
    timetableSwipeHide: true,
    desktopDownloadDir: '',
};

export function triggerOledHaptic(msOverride?: number): void {
    if (CoreOledRuntimePrefs.hapticLevel === 'off' || typeof navigator.vibrate !== 'function') {
        return;
    }
    const ms = msOverride ?? (
        CoreOledRuntimePrefs.hapticLevel === 'light'
            ? 8
            : CoreOledRuntimePrefs.hapticLevel === 'strong'
                ? 22
                : 12
    );
    navigator.vibrate(ms);
}

export type CoreOledAccentColor = {
    id: string;
    name: string;
    hex: string;
    rgb: string;
    shade: string;
    tint: string;
    contrast: string;
    contrastRgb: string;
};

export const CORE_OLED_ACCENT_COLORS: CoreOledAccentColor[] = [
    {
        id: 'orange',
        name: 'Orange Moodle',
        hex: '#f98012',
        rgb: '249, 128, 18',
        shade: '#db7110',
        tint: '#fa8d2a',
        contrast: '#000000',
        contrastRgb: '0, 0, 0',
    },
    {
        id: 'sorbonne',
        name: 'Bleu Sorbonne',
        hex: '#3b82f6',
        rgb: '59, 130, 246',
        shade: '#2563eb',
        tint: '#60a5fa',
        contrast: '#ffffff',
        contrastRgb: '255, 255, 255',
    },
    {
        id: 'cyan',
        name: 'Cyan',
        hex: '#06b6d4',
        rgb: '6, 182, 212',
        shade: '#0891b2',
        tint: '#22d3ee',
        contrast: '#000000',
        contrastRgb: '0, 0, 0',
    },
    {
        id: 'violet',
        name: 'Violet',
        hex: '#a855f7',
        rgb: '168, 85, 247',
        shade: '#9333ea',
        tint: '#c084fc',
        contrast: '#ffffff',
        contrastRgb: '255, 255, 255',
    },
    {
        id: 'emerald',
        name: 'Vert Émeraude',
        hex: '#10b981',
        rgb: '16, 185, 129',
        shade: '#059669',
        tint: '#34d399',
        contrast: '#000000',
        contrastRgb: '0, 0, 0',
    },
    {
        id: 'rose',
        name: 'Rose',
        hex: '#f43f5e',
        rgb: '244, 63, 94',
        shade: '#e11d48',
        tint: '#fb7185',
        contrast: '#ffffff',
        contrastRgb: '255, 255, 255',
    },
];

/**
 * Data to display extra links to new pages in the developer settings page.
 */
export type CoreSettingsHelperDevExtraPageItem = {
    /**
     * Title to display. Dev page titles usually aren't translated.
     */
    title: string;

    /**
     * Class to add to the displayed item.
     */
    class?: string;

    /**
     * Relative path of the page to load when clicked.
     */
    page: string;

    /**
     * Params to pass to the page.
     */
    pageParams?: Params;
};
