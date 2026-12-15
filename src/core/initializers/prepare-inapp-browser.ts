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

import { CoreSiteError } from '@classes/errors/siteerror';
import { CoreLoginHelper } from '@features/login/services/login-helper';
import { CoreUserAuthenticatedSupportConfig } from '@features/user/classes/support/authenticated-support-config';
import { CoreUserNullSupportConfig } from '@features/user/classes/support/null-support-config';
import { CoreSites } from '@services/sites';
import { CoreCustomURLSchemes } from '@services/urlschemes';
import { CoreUrl } from '@static/url';
import { CoreOpener } from '@static/opener';
import { Translate } from '@singletons';
import { CoreEvents } from '@static/events';
import { CoreAlerts } from '@services/overlays/alerts';

let lastInAppUrl: string | null = null;

/**
 *
 */
export default function(): void {
    const maybeRelaunchSSO = async (eventUrl?: string): Promise<boolean> => {
        if (!CoreOpener.pendingSSOLaunchUrl || CoreOpener.pendingSSORelaunched || !eventUrl) {
            return false;
        }
        const iab = CoreOpener.getInAppBrowserInstance();
        if (!iab) {
            return false;
        }

        try {
            const currentParsed = new URL(eventUrl);
            const launchParsed = new URL(CoreOpener.pendingSSOLaunchUrl);
            const path = currentParsed.pathname.toLowerCase();
            const isSameOrigin = currentParsed.origin === launchParsed.origin;
            const isAuthOrLaunchPage =
                path.includes('/login/') ||
                path.includes('/admin/tool/mobile/launch.php') ||
                path.includes('logout.php');

            if (isSameOrigin && !isAuthOrLaunchPage) {
                CoreOpener.pendingSSORelaunched = true;
                const target = CoreOpener.pendingSSOLaunchUrl;
                await iab.executeScript({
                    code: `window.location.replace(${JSON.stringify(target)});`,
                });

                return true;
            }
        } catch {
            // Ignore malformed URLs.
        }

        return false;
    };

    // Check URLs loaded in any InAppBrowser.
    CoreEvents.on(CoreEvents.IAB_LOAD_START, async (event) => {
        // URLs with a custom scheme can be prefixed with "http://" or "https://", we need to remove this.
        const protocol = CoreUrl.getUrlProtocol(event.url);
        const url = event.url.replace(/^https?:\/\//, '');
        const urlScheme = CoreUrl.getUrlProtocol(url);
        const isExternalApp = urlScheme && !['file', 'cdvfile', 'data', 'about'].includes(urlScheme);

        if (CoreCustomURLSchemes.isCustomURL(url)) {
            CoreOpener.pendingSSOLaunchUrl = null;
            CoreOpener.pendingSSORelaunched = false;
            // Close the browser if it's a valid SSO URL.
            CoreCustomURLSchemes.handleCustomURL(url).catch((error) => {
                CoreCustomURLSchemes.treatHandleCustomURLError(error, url, 'InAppBrowser');
            });
            CoreOpener.closeInAppBrowser();

            return;
        }

        if (isExternalApp && url.includes('://token=')) {
            // It's an SSO token for another app. Close the IAB and show an error.
            CoreOpener.closeInAppBrowser();
            CoreAlerts.showError(new CoreSiteError({
                supportConfig: CoreSites.getCurrentSite()
                    ? CoreUserAuthenticatedSupportConfig.forCurrentSite()
                    : new CoreUserNullSupportConfig(),
                message: Translate.instant('core.errorurlschemeinvalidscheme', { $a: urlScheme }),
            }));

            return;
        }

        if (!isExternalApp) {
            lastInAppUrl = protocol ? `${protocol}://${url}` : url;
            await maybeRelaunchSSO(event.url);

            return;
        }

        // Open in browser should launch the right app if found and do nothing if not found.
        CoreOpener.openInBrowser(url, { showBrowserWarning: false });

        // At this point, URL schemes will stop working in IAB, and in Android the IAB is showing a "Webpage not available" error.
        // Re-loading the page inside the existing IAB doesn't fix it, we need to re-load the whole IAB.
        if (lastInAppUrl) {
            CoreOpener.openInApp(lastInAppUrl);
        } else {
            // No last URL loaded, close the InAppBrowser.
            CoreOpener.closeInAppBrowser();
        }
    });

    // Handle CAS/SSO providers (e.g. Sorbonne Université) that drop wantsurl and land on /my/ after login:
    // once authenticated on the Moodle domain, automatically re-open launch.php to generate and capture the token.
    // Also extract any custom-scheme token URL if launch.php renders an intermediate HTML page.
    CoreEvents.on(CoreEvents.IAB_LOAD_STOP, async (event) => {
        const iab = CoreOpener.getInAppBrowserInstance();
        if (!iab || !event.url) {
            return;
        }

        if (await maybeRelaunchSSO(event.url)) {
            return;
        }

        if (!event.url.includes('/admin/tool/mobile/launch.php')) {
            return;
        }

        try {
            const results = await iab.executeScript({
                code: `(() => {
                    const a = document.querySelector('a[href*="://token="], a#launchapp[href*="://"]');
                    if (a && a.href) return a.href;
                    const meta = document.querySelector('meta[http-equiv="refresh"]');
                    if (meta && meta.content) {
                        const m = meta.content.match(/url=([^;]+)/i);
                        if (m && m[1].includes('://token=')) return m[1].trim();
                    }
                    return null;
                })()`,
            });
            const foundUrl = Array.isArray(results) ? results[0] : undefined;
            if (typeof foundUrl === 'string' && CoreCustomURLSchemes.isCustomURL(foundUrl)) {
                CoreOpener.pendingSSOLaunchUrl = null;
                CoreOpener.pendingSSORelaunched = false;
                CoreCustomURLSchemes.handleCustomURL(foundUrl).catch((error) => {
                    CoreCustomURLSchemes.treatHandleCustomURLError(error, foundUrl, 'InAppBrowserDOM');
                });
                CoreOpener.closeInAppBrowser();
            }
        } catch {
            // Ignore script injection errors on non-HTML responses.
        }
    });

    // Check InAppBrowser closed.
    CoreEvents.on(CoreEvents.IAB_EXIT, () => {
        lastInAppUrl = null;
        CoreOpener.pendingSSOLaunchUrl = null;
        CoreOpener.pendingSSORelaunched = false;

        if (CoreLoginHelper.isWaitingForBrowser()) {
            CoreLoginHelper.stopWaitingForBrowser();
            CoreLoginHelper.checkLogout();
        }
    });
}
