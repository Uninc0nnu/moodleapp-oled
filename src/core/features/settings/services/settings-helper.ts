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
        const accentColor = await this.getAccentColor();
        this.applyAccentColor(accentColor);
        await this.loadOledPreferences();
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
        if (this.isDesktopApp() || this.androidPrefetchScheduled) {
            return;
        }
        this.androidPrefetchScheduled = true;

        const run = async (): Promise<void> => {
            try {
                const { CoreCourses } = await import('@features/courses/services/courses');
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
                    // Prefetch course structure (sections & modules list) in small batches for instant open.
                    const batchSize = 3;
                    for (let i = 0; i < courses.length; i += batchSize) {
                        const batch = courses.slice(i, i + batchSize);
                        await Promise.all(
                            batch.map(course => CoreCourse.getSections(course.id).catch(() => [])),
                        );
                    }
                }
            } catch {
                // Ignore background prefetch errors.
            }
            try {
                const { AddonNotifications } = await import('@addons/notifications/services/notifications');
                await AddonNotifications.getUnreadNotificationsCount().catch(() => {});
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

    async loadOledPreferences(): Promise<void> {
        const isDesktop = this.isDesktopApp();
        CoreOledRuntimePrefs.hapticLevel = await CoreConfig.get<CoreOledHapticLevel>('CoreOledHapticLevel', 'normal');
        CoreOledRuntimePrefs.dockAutoHide = (await CoreConfig.get<number>('CoreOledDockAutoHide', 1)) === 1;
        CoreOledRuntimePrefs.headerAutoHide = (await CoreConfig.get<number>('CoreOledHeaderAutoHide', 1)) === 1;
        document.documentElement.classList.toggle('oled-header-autohide', CoreOledRuntimePrefs.headerAutoHide);
        CoreOledRuntimePrefs.dockStyle = isDesktop
            ? 'classic'
            : await CoreConfig.get<CoreOledDockStyle>('CoreOledDockStyle', 'glass');
        CoreOledRuntimePrefs.startTab = await CoreConfig.get<string>('CoreOledStartTab', 'courses');
        CoreOledRuntimePrefs.fontChoice = isDesktop
            ? 'app'
            : await CoreConfig.get<CoreOledFontChoice>('CoreOledFontChoice', 'app');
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
        const useSystem = choice === 'system';
        document.documentElement.classList.toggle('oled-font-system', useSystem);
        const root = document.documentElement.style;
        if (useSystem) {
            const systemStack = '"SamsungOneLocal", "SamsungOne", "SamsungOneUI", "One UI Sans", "sec", "sec-roboto", system-ui, sans-serif';
            root.setProperty('--ion-default-font', systemStack);
            root.setProperty('--ion-font-family', systemStack);
            root.setProperty('--bs-body-font-family', systemStack);
            root.setProperty('--bs-font-sans-serif', systemStack);
        } else {
            root.removeProperty('--ion-default-font');
            root.removeProperty('--ion-font-family');
            root.removeProperty('--bs-body-font-family');
            root.removeProperty('--bs-font-sans-serif');
        }
    }

    async setFontChoice(choice: CoreOledFontChoice): Promise<void> {
        const effective = this.isDesktopApp() ? 'app' : choice;
        CoreOledRuntimePrefs.fontChoice = effective;
        this.applyFontChoice(effective);
        await CoreConfig.set('CoreOledFontChoice', choice);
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
export type CoreOledFontChoice = 'app' | 'system';
export type CoreOledCardRadius = 'small' | 'normal' | 'large';
export type CoreOledDensity = 'compact' | 'normal' | 'comfortable';
export type CoreOledBlurIntensity = 'light' | 'medium' | 'strong';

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
