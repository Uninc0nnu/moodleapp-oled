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

import { Component, OnInit, OnDestroy, effect, viewChild, signal, ElementRef, inject, computed } from '@angular/core';
import { IonTabs } from '@ionic/angular';
import { BackButtonEvent } from '@ionic/core';
import { Subscription } from 'rxjs';

import { CoreEvents, CoreEventObserver } from '@static/events';
import { CoreMainMenu } from '../../services/mainmenu';
import {
    CoreMainMenuDelegate,
    CoreMainMenuHandlerToDisplay,
    CoreMainMenuPageNavHandlerToDisplay,
} from '../../services/mainmenu-delegate';
import { Router, Translate } from '@singletons';
import { CoreUtils } from '@static/utils';
import { CoreAriaRoleTab, CoreAriaRoleTabFindable } from '@classes/aria-role-tab';
import { CoreNavigator } from '@services/navigator';
import { filter } from 'rxjs/operators';
import { NavigationEnd } from '@angular/router';
import { CoreSites } from '@services/sites';
import { CoreDom } from '@static/dom';
import { CoreLogger } from '@static/logger';
import { CorePlatform } from '@services/platform';
import { CoreWait } from '@static/wait';
import { CoreMainMenuDeepLinkManager } from '@features/mainmenu/classes/deep-link-manager';
import { CoreSiteInfoUserHomepage } from '@classes/sites/unauthenticated-site';
import { CoreContentLinksHelper } from '@features/contentlinks/services/contentlinks-helper';
import {
    MAIN_MENU_MORE_PAGE_NAME,
    MAIN_MENU_HANDLER_BADGE_UPDATED_EVENT,
    MAIN_MENU_VISIBILITY_UPDATED_EVENT,
    CoreMainMenuPlacement,
} from '@features/mainmenu/constants';
import { CoreSharedModule } from '@/core/shared.module';
import { CoreMainMenuUserButtonComponent } from '../../components/user-menu-button/user-menu-button';
import { BackButtonPriority } from '@/core/constants';
import { CoreKeyboard } from '@static/keyboard';
import { CoreOledRuntimePrefs, CoreSettingsHelper, triggerOledHaptic } from '@features/settings/services/settings-helper';
import { CoreApp } from '@services/app';

/**
 * Page that displays the main menu of the app.
 */
@Component({
    selector: 'page-core-mainmenu',
    templateUrl: 'menu.html',
    styleUrl: 'menu.scss',
    imports: [
        CoreSharedModule,
        CoreMainMenuUserButtonComponent,
    ],
})
export default class CoreMainMenuPage implements OnInit, OnDestroy {

    readonly tabsPlacement = signal<CoreMainMenuPlacement>(CoreMainMenuPlacement.BOTTOM);
    readonly isDesktop = Boolean(
        (window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI__
        || (window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__,
    );
    readonly isMainScreen = signal(false);
    readonly isInConversation = signal(false);
    readonly visibility = computed<'' | 'visible' | 'hidden'>(() => {
        const tabsPlacement = this.tabsPlacement();
        if (this.isInConversation() && !this.isDesktop) {
            return 'hidden';
        }

        const visibility = tabsPlacement === CoreMainMenuPlacement.SIDE
            ? ''
            : 'visible';

        return visibility;
    });

    readonly hiddenAnimationFinished = signal(false);
    readonly dockHidden = signal(false);
    protected lastScrollTop = 0;
    protected scrollListener?: (ev: Event) => void;
    protected lastScrubbedTab?: string;
    protected dockConfigListener?: () => void;
    protected widgetOpenListener?: (ev: Event) => void;
    protected lastTapTab?: string;
    protected lastTapTime = 0;

    tabs: HandlerToDisplay[] = [];
    allHandlers?: CoreMainMenuHandlerToDisplay[];
    readonly loaded = signal(false);
    showTabs = false;
    morePageName = MAIN_MENU_MORE_PAGE_NAME;
    selectedTab?: string;
    moreBadge = '';
    moreBadgeA11yText = '';
    loadingTabsLength = this.getLoadingTabsLength();

    protected subscription?: Subscription;
    protected navSubscription?: Subscription;
    protected keyboardObserver?: CoreEventObserver;
    protected badgeUpdateObserver?: CoreEventObserver;
    protected resizeListener?: CoreEventObserver;
    protected backButtonFunction: (event: BackButtonEvent) => void;
    protected selectHistory: string[] = [];
    protected firstSelectedTab?: string;
    protected logger: CoreLogger;

    readonly mainTabs = viewChild.required<IonTabs>('mainTabs');
    protected hostElement: HTMLElement = inject(ElementRef).nativeElement;

    tabAction: CoreMainMenuRoleTab;

    constructor() {
        this.backButtonFunction = (event) => this.backButtonClicked(event);
        this.tabAction = new CoreMainMenuRoleTab(this);
        this.logger = CoreLogger.getInstance('CoreMainMenuPage');

        // Listen navigation events to show or hide tabs.
        this.navSubscription = Router.events
            .pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => {
                this.isMainScreen.set(!this.mainTabs().outlet?.canGoBack());
                const url = Router.url || '';
                const inConv = url.includes('/messages/discussion') || url.includes('discussion/');
                this.isInConversation.set(inConv);
                if (inConv && !this.isDesktop) {
                    this.dockHidden.set(true);
                }
                if (this.scrollTopRepositionTimer) {
                    clearTimeout(this.scrollTopRepositionTimer);
                    this.scrollTopRepositionTimer = undefined;
                }
                this.scrollToTopReady.set(false);
                this.scrollTopPos = undefined;
                this.showScrollToTop.set(false);
                document.documentElement.classList.remove('oled-header-hidden');
                setTimeout(() => {
                    this.enableIonScrollEvents();
                    const active = this.hostElement.querySelector(
                        '.ion-page:not(.ion-page-hidden) > ion-content',
                    ) as (HTMLElement & { getScrollElement?: () => Promise<HTMLElement> }) | null;
                    if (CoreOledRuntimePrefs.dockAutoHide && active?.getScrollElement) {
                        active.getScrollElement().then((el) => {
                            const top = el?.scrollTop ?? 0;
                            this.lastScrollTop = top;
                            if (top > 20) {
                                this.dockHidden.set(true);
                            } else {
                                this.dockHidden.set(false);
                            }
                        }).catch(() => {
                            this.dockHidden.set(false);
                            this.lastScrollTop = 0;
                        });
                    } else {
                        this.dockHidden.set(false);
                        this.lastScrollTop = 0;
                    }
                }, 200);
            });

        effect(() => {
            this.dockStyle();
            setTimeout(() => this.updateDockIndicator(), 60);
            setTimeout(() => this.updateDockIndicator(), 260);
        });

        if (CorePlatform.isIOS()) {
            effect(() => {
                const shown = CoreKeyboard.keyboardShownSignal();
                // In iOS, the resize event is triggered before the keyboard is opened/closed and not triggered again once done.
                // Init handlers again once keyboard is closed since the resize event doesn't have the updated height.
                if (!shown) {
                    this.updateHandlers();

                    // If the device is slow it can take a bit more to update the window height. Retry in a few ms.
                    setTimeout(() => {
                        this.updateHandlers();
                    }, 250);
                }
            });
        }

        effect(() => {
            this.visibility();
            // Tabs changed visibility, reset hidden animation.
            this.hiddenAnimationFinished.set(false);
        });
    }

    /**
     * @inheritdoc
     */
    async ngOnInit(): Promise<void> {
        this.showTabs = true;

        this.initAfterLoginNavigations();

        this.isMainScreen.set(!this.mainTabs().outlet?.canGoBack());

        this.subscription = CoreMainMenuDelegate.getHandlersObservable().subscribe((handlers) => {
            const previousHandlers = this.allHandlers;
            this.allHandlers = handlers;

            this.updateHandlers(previousHandlers);
        });

        this.badgeUpdateObserver = CoreEvents.on(MAIN_MENU_HANDLER_BADGE_UPDATED_EVENT, (data) => {
            if (data.siteId === CoreSites.getCurrentSiteId()) {
                this.updateMoreBadge();
            }
        });

        this.resizeListener = CoreDom.onWindowResize(() => {
            this.updateHandlers();
            if (this.showScrollToTop()) {
                this.updateScrollToTopPosition(false);
            }
        });
        document.addEventListener('ionBackButton', this.backButtonFunction);

        CoreEvents.trigger(CoreEvents.MAIN_HOME_LOADED);

        const tabBar = this.hostElement.querySelector('ion-tab-bar');
        tabBar?.addEventListener('animationend', (ev) => {
            if (ev.animationName === 'slideOutBottom' &&
                !this.isMainScreen() && this.tabsPlacement() === CoreMainMenuPlacement.BOTTOM) {
                this.hiddenAnimationFinished.set(true);
            }

            CoreEvents.trigger(MAIN_MENU_VISIBILITY_UPDATED_EVENT);
        });

        this.scrollListener = (ev: Event) => {
            const detail = (ev as CustomEvent<{ scrollTop?: number; deltaY?: number }>).detail;
            const top = detail?.scrollTop ?? (ev.target as HTMLElement | null)?.scrollTop;
            if (typeof top !== 'number') {
                return;
            }
            const delta = detail?.deltaY ?? (top - this.lastScrollTop);
            let nextDockHidden = this.dockHidden();
            let nextHeaderHidden = this.lastHeaderHidden;

            if (top <= 0) {
                nextDockHidden = false;
                nextHeaderHidden = false;
            } else if (delta > 0) {
                nextDockHidden = CoreOledRuntimePrefs.dockAutoHide;
                nextHeaderHidden = CoreOledRuntimePrefs.headerAutoHide;
            } else if (delta < 0) {
                nextDockHidden = false;
                nextHeaderHidden = false;
            }

            if (!CoreOledRuntimePrefs.dockAutoHide) {
                nextDockHidden = false;
            }
            if (!CoreOledRuntimePrefs.headerAutoHide) {
                nextHeaderHidden = false;
            }

            if (nextDockHidden !== this.dockHidden()) {
                this.dockHidden.set(nextDockHidden);
            }
            if (nextHeaderHidden !== this.lastHeaderHidden) {
                this.lastHeaderHidden = nextHeaderHidden;
                document.documentElement.classList.toggle('oled-header-hidden', nextHeaderHidden);
            }

            const nextScrollTopVisible = CoreOledRuntimePrefs.scrollToTopButton && top > 400;
            this.activeScrollContent = ev.target as (HTMLElement & { scrollToTop?: (duration?: number) => Promise<void> }) | null;

            if (nextScrollTopVisible !== this.showScrollToTop()) {
                if (this.scrollTopRepositionTimer) {
                    clearTimeout(this.scrollTopRepositionTimer);
                    this.scrollTopRepositionTimer = undefined;
                }
                if (nextScrollTopVisible) {
                    this.scrollToTopReady.set(false);
                    this.showScrollToTop.set(true);
                    this.updateScrollToTopPosition(true);
                } else {
                    this.scrollToTopReady.set(false);
                    this.scrollTopPos = undefined;
                    this.showScrollToTop.set(false);
                }
            } else if (nextScrollTopVisible) {
                if (this.scrollTopRepositionTimer) {
                    clearTimeout(this.scrollTopRepositionTimer);
                }
                this.scrollTopRepositionTimer = setTimeout(() => {
                    this.scrollTopRepositionTimer = undefined;
                    if (this.showScrollToTop()) {
                        this.updateScrollToTopPosition(false);
                    }
                }, 150);
            }

            this.lastScrollTop = top;
        };
        this.hostElement.addEventListener('ionScroll', this.scrollListener, { passive: true, capture: true });
        setTimeout(() => this.enableIonScrollEvents(), 400);

        // Horizontal swipe anywhere on screen to switch between dock tabs.
        this.touchStartListener = (ev: TouchEvent) => {
            if (!CoreOledRuntimePrefs.swipeTabs || ev.touches.length !== 1) {
                this.swipeStart = undefined;

                return;
            }
            const target = ev.target as HTMLElement | null;
            if (target?.closest('ion-tab-bar, input, textarea, ion-range, ion-reorder, swiper-container, .swiper')) {
                this.swipeStart = undefined;

                return;
            }
            this.swipeStart = {
                x: ev.touches[0].clientX,
                y: ev.touches[0].clientY,
                time: Date.now(),
            };
        };
        this.hostElement.addEventListener('touchstart', this.touchStartListener, { passive: true });

        this.touchEndListener = (ev: TouchEvent) => {
            if (!this.swipeStart || !CoreOledRuntimePrefs.swipeTabs || ev.changedTouches.length !== 1) {
                this.swipeStart = undefined;

                return;
            }
            const touch = ev.changedTouches[0];
            const dx = touch.clientX - this.swipeStart.x;
            const dy = touch.clientY - this.swipeStart.y;
            const dt = Date.now() - this.swipeStart.time;
            this.swipeStart = undefined;

            if (dt > 500 || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.8) {
                return;
            }

            const visiblePages = [...this.tabs.filter((t) => !t.hide && !this.isTabHidden(t.page)).map((t) => t.page), this.morePageName];
            const currentIndex = this.selectedTab ? visiblePages.indexOf(this.selectedTab) : -1;
            if (currentIndex === -1) {
                return;
            }

            const nextIndex = dx < 0 ? currentIndex + 1 : currentIndex - 1;
            if (nextIndex >= 0 && nextIndex < visiblePages.length) {
                triggerOledHaptic(10);
                this.mainTabs().select(visiblePages[nextIndex]);
            }
        };
        this.hostElement.addEventListener('touchend', this.touchEndListener, { passive: true });

        // Global haptic feedback on interactive button/item taps across the app.
        CoreSettingsHelper.loadOledPreferences();
        CoreSettingsHelper.scheduleAndroidBackgroundPrefetch();
        this.pointerDownListener = (ev: PointerEvent) => {
            const el = (ev.target as HTMLElement | null)?.closest(
                'button, a, ion-button, ion-tab-button, ion-item[button], ion-toggle, ion-checkbox, ion-radio, ion-segment-button, ion-back-button, [role="button"]',
            );
            if (el) {
                triggerOledHaptic();
            }
        };
        document.addEventListener('pointerdown', this.pointerDownListener, { passive: true, capture: true });

        this.dockConfigListener = () => {
            this.sortTabsByUserOrder();
            setTimeout(() => this.updateDockIndicator(), 50);
            setTimeout(() => this.updateDockIndicator(), 220);
        };
        window.addEventListener('oled-dock-config-changed', this.dockConfigListener);

        this.widgetOpenListener = (ev: Event) => {
            const detail = (ev as CustomEvent<{ target?: string; courseId?: number }>).detail;
            this.handleWidgetTarget(detail);
        };
        window.addEventListener('oled-widget-open', this.widgetOpenListener);

        this.scrollTopConfigListener = () => {
            if (this.showScrollToTop()) {
                this.updateScrollToTopPosition(true);
            }
        };
        window.addEventListener('oled-scroll-top-config-changed', this.scrollTopConfigListener);

        setTimeout(() => this.consumePendingWidgetTarget(), 400);
    }

    protected consumePendingWidgetTarget(): void {
        if (this.isDesktop) {
            return;
        }
        const plugin = (window as unknown as {
            cordova?: {
                plugins?: {
                    OledIcon?: {
                        consumePendingWidgetTarget?: (cb: (raw: string) => void, err?: () => void) => void;
                    };
                };
            };
        }).cordova?.plugins?.OledIcon;
        if (!plugin?.consumePendingWidgetTarget) {
            return;
        }
        plugin.consumePendingWidgetTarget((raw) => {
            if (!raw) {
                return;
            }
            try {
                const parsed = JSON.parse(raw) as { target?: string; courseId?: number };
                this.handleWidgetTarget(parsed);
            } catch {
                // Ignore malformed payload.
            }
        });
    }

    protected handleWidgetTarget(detail?: { target?: string; courseId?: number }): void {
        if (!detail?.target) {
            return;
        }
        if (detail.target === 'course' && detail.courseId) {
            import('@features/course/services/course-helper')
                .then(({ CoreCourseHelper }) => CoreCourseHelper.openCourse({ id: detail.courseId! }))
                .catch(() => {});

            return;
        }
        const tab = detail.target === 'courses' ? 'courses' : 'calendar';
        this.mainTabs()?.select(tab);
    }

    protected sortTabsByUserOrder(): void {
        const order = CoreOledRuntimePrefs.dockTabOrder;
        this.tabs.sort((a, b) => {
            const ia = order.indexOf(a.page);
            const ib = order.indexOf(b.page);
            if (ia !== -1 && ib !== -1) {
                return ia - ib;
            }
            if (ia !== -1) {
                return -1;
            }
            if (ib !== -1) {
                return 1;
            }

            return (b.priority || 0) - (a.priority || 0);
        });
    }

    protected enableIonScrollEvents(): void {
        this.hostElement.querySelectorAll('ion-content').forEach((el) => {
            (el as HTMLElement & { scrollEvents?: boolean }).scrollEvents = true;
        });
    }

    dockStyle(): string {
        return CoreOledRuntimePrefs.dockStyle;
    }

    dockSize(): string {
        return CoreOledRuntimePrefs.dockSize;
    }

    dockShowLabels(): boolean {
        return CoreOledRuntimePrefs.dockShowLabels;
    }

    dockIndicatorStyle(): string {
        return CoreOledRuntimePrefs.dockIndicatorStyle;
    }

    dockPillTint(): string {
        return CoreOledRuntimePrefs.dockPillTint;
    }

    dockBadgeStyle(): string {
        return CoreOledRuntimePrefs.dockBadgeStyle;
    }

    scrollToTopSide(): string {
        return CoreOledRuntimePrefs.scrollToTopSide;
    }

    isTabHidden(page: string): boolean {
        return page !== this.morePageName && CoreOledRuntimePrefs.dockHiddenTabs.includes(page);
    }

    onTabButtonClick(page: string): void {
        if (!CoreOledRuntimePrefs.dockDoubleTapEnabled) {
            return;
        }
        const now = Date.now();
        if (page === this.selectedTab && this.lastTapTab === page && now - this.lastTapTime < 360) {
            this.lastTapTab = undefined;
            this.lastTapTime = 0;
            triggerOledHaptic(12);
            if (page === 'courses') {
                CoreSettingsHelper.openGlobalSearch();
            } else if (page === 'calendar') {
                window.dispatchEvent(new Event('oled-timetable-today'));
            } else {
                void this.scrollToTop();
            }

            return;
        }
        this.lastTapTab = page;
        this.lastTapTime = now;
    }

    onDockTouchStart(ev: TouchEvent): void {
        const touch = ev.touches[0];
        if (!touch) {
            return;
        }
        const btn = document.elementFromPoint(touch.clientX, touch.clientY)?.closest('ion-tab-button') as (HTMLElement & { tab?: string }) | null;
        this.lastScrubbedTab = btn?.getAttribute('data-tab') || btn?.tab || undefined;
    }

    onDockTouchMove(ev: TouchEvent): void {
        const touch = ev.touches[0];
        if (!touch) {
            return;
        }
        const btn = document.elementFromPoint(touch.clientX, touch.clientY)?.closest('ion-tab-button') as (HTMLElement & { tab?: string }) | null;
        const tabName = btn?.getAttribute('data-tab') || btn?.tab || undefined;
        if (tabName && tabName !== this.lastScrubbedTab) {
            this.lastScrubbedTab = tabName;
            triggerOledHaptic(10);
            this.mainTabs().select(tabName);
        }
    }

    onDockTouchEnd(): void {
        this.lastScrubbedTab = undefined;
    }

    readonly showScrollToTop = signal(false);
    readonly scrollToTopReady = signal(false);
    readonly scrollToTopTransform = signal('translate3d(-999px, -999px, 0)');
    protected scrollTopPos?: { x: number; y: number };
    protected scrollTopRepositionTimer?: ReturnType<typeof setTimeout>;
    protected scrollTopConfigListener?: () => void;
    protected activeScrollContent: (HTMLElement & { scrollToTop?: (duration?: number) => Promise<void> }) | null = null;
    protected swipeStart?: { x: number; y: number; time: number };
    protected lastHeaderHidden = false;
    protected touchStartListener?: (ev: TouchEvent) => void;
    protected touchEndListener?: (ev: TouchEvent) => void;
    protected pointerDownListener?: (ev: PointerEvent) => void;
    protected activeTabSlideAnim?: Animation;

    async scrollToTop(): Promise<void> {
        triggerOledHaptic(12);
        if (this.scrollTopRepositionTimer) {
            clearTimeout(this.scrollTopRepositionTimer);
            this.scrollTopRepositionTimer = undefined;
        }
        if (this.activeScrollContent?.scrollToTop) {
            await this.activeScrollContent.scrollToTop(300);
        }
        this.dockHidden.set(false);
        this.scrollToTopReady.set(false);
        this.scrollTopPos = undefined;
        this.showScrollToTop.set(false);
        this.lastHeaderHidden = false;
        document.documentElement.classList.remove('oled-header-hidden');
    }

    protected updateScrollToTopPosition(forceInitial: boolean): void {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const size = 48;
        const margin = 16;

        // Collect visible bottom FAB buttons (e.g. Course Index, Calendar "+").
        const fabButtons = Array.from(
            document.querySelectorAll('ion-fab[vertical="bottom"] ion-fab-button'),
        ) as HTMLElement[];
        const visibleFabRects: DOMRect[] = [];
        for (const el of fabButtons) {
            if (el.closest('.ion-page-hidden')) {
                continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width <= 10 || rect.height <= 10 || rect.top <= vh * 0.45 || rect.bottom > vh + 4) {
                continue;
            }
            const style = window.getComputedStyle(el);
            if (style.visibility === 'hidden' || Number(style.opacity) === 0) {
                continue;
            }
            visibleFabRects.push(rect);
        }
        const primaryFabRect = visibleFabRects[0];

        // Compute baseY so the button aligns pixel-for-pixel with any visible bottom FAB (e.g. Course Index).
        let baseY: number;
        if (primaryFabRect) {
            baseY = Math.round(primaryFabRect.top + (primaryFabRect.height - size) / 2);
        } else {
            const footers = Array.from(document.querySelectorAll('ion-footer')) as HTMLElement[];
            const activeFooterRect = footers
                .filter((el) => !el.closest('.ion-page-hidden'))
                .map((el) => el.getBoundingClientRect())
                .find((r) => r.height > 20 && r.top > vh * 0.5);

            if (activeFooterRect) {
                baseY = Math.round(activeFooterRect.top - size - 14);
            } else if (this.tabsPlacement() === CoreMainMenuPlacement.BOTTOM && !this.isInConversation() && !this.dockHidden()) {
                const tabBar = this.hostElement.querySelector('ion-tab-bar.mainmenu-tabs') as HTMLElement | null;
                const tabRect = tabBar?.getBoundingClientRect();
                if (tabRect && tabRect.height > 20 && tabRect.top < vh) {
                    baseY = Math.round(tabRect.top - size - 14);
                } else {
                    baseY = Math.round(vh - size - 24);
                }
            } else {
                baseY = Math.round(vh - size - 24);
            }
        }
        baseY = Math.max(80, Math.min(vh - size - 14, baseY));

        // Hard obstacles to avoid strictly (bottom FABs + visible network pill).
        const hardObstacles: DOMRect[] = [...visibleFabRects];
        const netMsg = this.hostElement.querySelector('.core-network-message') as HTMLElement | null;
        if (netMsg) {
            const netStyle = window.getComputedStyle(netMsg);
            if (netStyle.visibility === 'visible' && Number(netStyle.opacity) > 0.1) {
                hardObstacles.push(netMsg.getBoundingClientRect());
            }
        }

        const side = CoreOledRuntimePrefs.scrollToTopSide;
        let chosenX = margin;
        let chosenY = baseY;

        if (side === 'left') {
            chosenX = primaryFabRect && primaryFabRect.left < vw / 2
                ? Math.min(vw - size - margin, Math.round(primaryFabRect.right + 12))
                : margin;
            chosenY = baseY;
        } else if (side === 'right') {
            chosenX = primaryFabRect && primaryFabRect.left > vw / 2
                ? Math.max(margin, Math.round(primaryFabRect.left - size - 12))
                : vw - size - margin;
            chosenY = baseY;
        } else {
            const centerX = Math.round((vw - size) / 2);
            const candidates: Array<{ x: number; y: number }> = [];

            if (primaryFabRect && primaryFabRect.left > vw / 2) {
                candidates.push(
                    { x: Math.max(margin, Math.round(primaryFabRect.left - size - 12)), y: baseY },
                    { x: margin, y: baseY },
                    { x: centerX, y: baseY },
                    { x: Math.round(vw * 0.62 - size / 2), y: baseY },
                    { x: Math.round(vw * 0.34 - size / 2), y: baseY },
                );
            } else if (primaryFabRect) {
                candidates.push(
                    { x: vw - size - margin, y: baseY },
                    { x: Math.min(vw - size - margin, Math.round(primaryFabRect.right + 12)), y: baseY },
                    { x: centerX, y: baseY },
                    { x: Math.round(vw * 0.62 - size / 2), y: baseY },
                    { x: Math.round(vw * 0.34 - size / 2), y: baseY },
                );
            } else {
                candidates.push(
                    { x: vw - size - margin, y: baseY },
                    { x: margin, y: baseY },
                    { x: centerX, y: baseY },
                    { x: Math.round(vw * 0.72 - size / 2), y: baseY },
                    { x: Math.round(vw * 0.28 - size / 2), y: baseY },
                );
            }

            // Hysteresis: keep current horizontal spot if it's still completely clear.
            const hasPrevOnRow = !forceInitial && !!this.scrollTopPos && Math.abs(this.scrollTopPos.y - baseY) <= 2;
            const currentScore = hasPrevOnRow
                ? this.scoreScrollTopCandidate(this.scrollTopPos!.x, baseY, size, hardObstacles)
                : Number.POSITIVE_INFINITY;

            if (hasPrevOnRow && currentScore === 0) {
                chosenX = this.scrollTopPos!.x;
                chosenY = baseY;
            } else {
                let bestCandidate = candidates[0];
                let bestScore = Number.POSITIVE_INFINITY;

                for (const c of candidates) {
                    const s = this.scoreScrollTopCandidate(c.x, c.y, size, hardObstacles);
                    if (s < bestScore) {
                        bestScore = s;
                        bestCandidate = c;
                    }
                    if (s === 0) {
                        break;
                    }
                }

                // Fallback rows higher up only when there is no bottom FAB to align with and the whole bottom row has text.
                if (!primaryFabRect && bestScore > 0) {
                    const fallbackRows = [baseY - 56, baseY - 112].filter((y) => y > 120);
                    for (const fy of fallbackRows) {
                        for (const fx of [vw - size - margin, margin]) {
                            const s = this.scoreScrollTopCandidate(fx, fy, size, hardObstacles);
                            if (s < bestScore * 0.6) {
                                bestScore = s;
                                bestCandidate = { x: fx, y: fy };
                            }
                        }
                    }
                }

                if (hasPrevOnRow && bestScore >= currentScore * 0.75) {
                    chosenX = this.scrollTopPos!.x;
                    chosenY = baseY;
                } else {
                    chosenX = bestCandidate.x;
                    chosenY = bestCandidate.y;
                }
            }
        }

        chosenX = Math.max(margin, Math.min(vw - size - margin, chosenX));
        this.scrollTopPos = { x: chosenX, y: chosenY };
        this.scrollToTopTransform.set(`translate3d(${chosenX}px, ${chosenY}px, 0)`);

        if (forceInitial) {
            window.requestAnimationFrame(() => {
                if (this.showScrollToTop()) {
                    this.scrollToTopReady.set(true);
                }
            });
        } else {
            this.scrollToTopReady.set(true);
        }
    }

    protected scoreScrollTopCandidate(x: number, y: number, size: number, hardObstacles: DOMRect[]): number {
        const candLeft = x - 4;
        const candTop = y - 4;
        const candRight = x + size + 4;
        const candBottom = y + size + 4;

        for (const r of hardObstacles) {
            if (
                candRight > r.left - 8
                && candLeft < r.right + 8
                && candBottom > r.top - 8
                && candTop < r.bottom + 8
            ) {
                return 1_000_000;
            }
        }

        const samplePts: Array<[number, number]> = [
            [x + size / 2, y + size / 2],
            [x + 10, y + 10],
            [x + size - 10, y + 10],
            [x + 10, y + size - 10],
            [x + size - 10, y + size - 10],
        ];

        const ignoredTags = new Set(['HTML', 'BODY', 'ION-APP', 'ION-TABS', 'ION-ROUTER-OUTLET', 'ION-CONTENT']);
        const collected = new Set<Element>();

        for (const [px, py] of samplePts) {
            if (typeof document.elementsFromPoint !== 'function') {
                break;
            }
            const els = document.elementsFromPoint(px, py);
            for (const el of els) {
                if (
                    ignoredTags.has(el.tagName)
                    || el.closest('.oled-scroll-top-btn, .core-network-message, ion-tab-bar, .ion-page-hidden')
                ) {
                    continue;
                }
                collected.add(el);
                const container = el.closest(
                    'ion-item, ion-card, core-message, .message, .addon-messages-message-text, p, h1, h2, h3, h4, li, ion-label, .oled-tt-slot, core-course-module',
                );
                if (container && !container.closest('.ion-page-hidden')) {
                    collected.add(container);
                }
                if (collected.size >= 16) {
                    break;
                }
            }
            if (collected.size >= 16) {
                break;
            }
        }

        const overlapArea = (r: DOMRect): number => {
            const ox = Math.min(candRight, r.right) - Math.max(candLeft, r.left);
            const oy = Math.min(candBottom, r.bottom) - Math.max(candTop, r.top);

            return ox > 0 && oy > 0 ? ox * oy : 0;
        };

        let score = 0;
        const range = document.createRange();
        const seenTextNodes = new Set<Node>();
        const seenVisualEls = new Set<Element>();
        const visualSelector = 'img, svg, ion-icon, ion-avatar, core-course-image, ion-button, button, ion-badge, core-progress-bar';

        for (const el of collected) {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            while (node) {
                if (!seenTextNodes.has(node)) {
                    seenTextNodes.add(node);
                    const text = node.textContent?.trim();
                    const parent = node.parentElement;
                    if (text && parent && !parent.closest('.sr-only, .oled-scroll-top-btn, ion-tab-bar')) {
                        try {
                            range.selectNodeContents(node);
                            const rects = range.getClientRects();
                            for (let i = 0; i < rects.length; i++) {
                                score += overlapArea(rects[i]) * 4;
                            }
                        } catch {
                            // Ignore detached range errors.
                        }
                    }
                }
                node = walker.nextNode();
            }

            if (el.matches(visualSelector) && !seenVisualEls.has(el)) {
                seenVisualEls.add(el);
                score += overlapArea(el.getBoundingClientRect()) * 1.5;
            }
            const visuals = el.querySelectorAll(visualSelector);
            for (let i = 0; i < visuals.length; i++) {
                const v = visuals[i];
                if (seenVisualEls.has(v) || v.closest('.oled-scroll-top-btn, ion-tab-bar')) {
                    continue;
                }
                seenVisualEls.add(v);
                score += overlapArea(v.getBoundingClientRect()) * 1.5;
            }
        }

        return score;
    }

    /**
     * Update handlers on change (size or handlers).
     *
     * @param previousHandlers Previous handlers (if they haave just been updated).
     */
    async updateHandlers(previousHandlers?: CoreMainMenuHandlerToDisplay[]): Promise<void> {
        if (!this.allHandlers) {
            return;
        }

        this.tabsPlacement.set(CoreMainMenu.getTabPlacement());

        this.loadingTabsLength = this.getLoadingTabsLength();

        const handlers = CoreMainMenuDelegate.skipOnlyMoreHandlers(this.allHandlers)
            .slice(0, CoreMainMenu.getNumItems()); // Get main handlers.

        // Re-build the list of tabs. If a handler is already in the list, use existing object to prevent re-creating the tab.
        const newTabs: HandlerToDisplay[] = [];

        for (let i = 0; i < handlers.length; i++) {
            const handler = handlers[i] as HandlerToDisplay;

            // Check if the handler is already in the tabs list. If so, use it.
            const tab = this.tabs.find((tab) => tab.page === handler.page);
            if (tab) {
                tab.hide = false;
            }

            // @todo: Ideally we shouldn't modify the original handler, but right now the badge is modified in the original
            // handler so we need to keep the reference.
            handler.hide = false;
            handler.id = handler.id || `core-mainmenu-${CoreUtils.getUniqueId('CoreMainMenuPage')}`;

            newTabs.push(tab || handler);
        }

        this.tabs = newTabs;

        // Sort them by user order (falling back to handler priority).
        this.sortTabsByUserOrder();

        this.updateMoreBadge();

        let removedHandlersPages: string[] = [];
        if (previousHandlers) {
            const allHandlers = this.allHandlers;
            removedHandlersPages = previousHandlers.filter(handler => 'page' in handler).map(handler => handler.page)
                .filter(page => !allHandlers.some(handler => 'page' in handler && handler.page === page));
        }

        const mainMenuTab = CoreNavigator.getCurrentMainMenuTab();
        this.loaded.set(CoreMainMenuDelegate.areHandlersLoaded());

        if (this.loaded() && (!mainMenuTab || removedHandlersPages.includes(mainMenuTab))) {
            // No tab selected or handler no longer available, select the first one.
            await CoreWait.nextTick();

            const preferredTab = this.tabs.find((t) => t.page === CoreOledRuntimePrefs.startTab);
            const tabPage = preferredTab ? preferredTab.page : (this.tabs[0] ? this.tabs[0].page : this.morePageName);
            const tabPageParams = preferredTab ? preferredTab.pageParams : (this.tabs[0] ? this.tabs[0].pageParams : {});
            this.logger.debug(`Select first tab: ${tabPage}.`, this.tabs);

            // Use navigate instead of mainTabs.select to be able to pass page params.
            CoreNavigator.navigateToSitePath(tabPage, {
                preferCurrentTab: false,
                params: tabPageParams,
            });
        }
    }

    /**
     * Calculates the total number of loading placeholders to display in the main menu.
     *
     * @returns The total number of loading tabs to display.
     */
    protected getLoadingTabsLength(): number {
        const isBottomPlacement = this.tabsPlacement() === CoreMainMenuPlacement.BOTTOM;

        return CoreMainMenu.getNumItems() + (isBottomPlacement ? 1 : 2); // +1 for the "More" tab and user button.
    }

    /**
     * Set up the code to run after the login navigation finishes.
     */
    protected initAfterLoginNavigations(): void {
        // Treat custom home page and deep link (if any) when the login navigation finishes.
        const deepLinkManager = new CoreMainMenuDeepLinkManager();

        CoreSites.runAfterLoginNavigation({
            priority: 800,
            callback: async () => {
                await deepLinkManager.treatLink();
            },
        });

        CoreSites.runAfterLoginNavigation({
            priority: 1000,
            callback: async () => {
                const userHomePage = CoreSites.getCurrentSite()?.getInfo()?.userhomepage;
                if (userHomePage !== CoreSiteInfoUserHomepage.HOMEPAGE_URL) {
                    return;
                }

                const url = CoreSites.getCurrentSite()?.getInfo()?.userhomepageurl;
                if (!url) {
                    return;
                }

                await CoreContentLinksHelper.handleLink(url);
            },
        });
    }

    /**
     * Check all non visible tab handlers for any badge text or number.
     */
    updateMoreBadge(): void {
        if (!this.allHandlers) {
            return;
        }

        // Calculate the main handlers not to display them in this view.
        const mainHandlers = CoreMainMenuDelegate.skipOnlyMoreHandlers(this.allHandlers)
            .slice(0, CoreMainMenu.getNumItems());

        let badgeCount = 0;
        let badgePlus = false;
        const badgleA11yTexts: string[] = [];
        for (const handler of this.allHandlers) {
            // Use only the handlers with a badge that don't appear in the main view.
            if (!('badge' in handler) || !handler.badge || !handler.showBadge || mainHandlers.includes(handler)) {
                continue;
            }

            // Notification and message badges contain numbers with an optional + at the end.
            const match = /^(\d+)(\+)?$/.exec(handler.badge);
            if (match) {
                badgeCount += parseInt(match[1], 10) || 0;
                if (match[2] === '+') {
                    badgePlus = true;
                }
            } else {
                badgeCount += 1;
            }

            if (handler.badgeA11yText) {
                badgleA11yTexts.push(Translate.instant(handler.badgeA11yText, { $a: handler.badge }));
            }
        }

        const separator = Translate.instant('core.listsep');

        this.moreBadge = (badgeCount > 0 ? badgeCount : '') + (badgePlus ? '+' : '');
        this.moreBadgeA11yText = badgleA11yTexts.join(separator);
    }

    /**
     * @inheritdoc
     */
    ngOnDestroy(): void {
        this.subscription?.unsubscribe();
        this.navSubscription?.unsubscribe();
        document.removeEventListener('ionBackButton', this.backButtonFunction);
        if (this.scrollListener) {
            this.hostElement.removeEventListener('ionScroll', this.scrollListener, true);
        }
        if (this.touchStartListener) {
            this.hostElement.removeEventListener('touchstart', this.touchStartListener);
        }
        if (this.touchEndListener) {
            this.hostElement.removeEventListener('touchend', this.touchEndListener);
        }
        if (this.pointerDownListener) {
            document.removeEventListener('pointerdown', this.pointerDownListener, true);
        }
        if (this.dockConfigListener) {
            window.removeEventListener('oled-dock-config-changed', this.dockConfigListener);
        }
        if (this.widgetOpenListener) {
            window.removeEventListener('oled-widget-open', this.widgetOpenListener);
        }
        if (this.scrollTopConfigListener) {
            window.removeEventListener('oled-scroll-top-config-changed', this.scrollTopConfigListener);
        }
        if (this.scrollTopRepositionTimer) {
            clearTimeout(this.scrollTopRepositionTimer);
            this.scrollTopRepositionTimer = undefined;
        }
        this.lastHeaderHidden = false;
        document.documentElement.classList.remove('oled-header-hidden');
        this.keyboardObserver?.off();
        this.badgeUpdateObserver?.off();
        this.resizeListener?.off();
    }

    /**
     * Selected tab has changed.
     *
     * @param event Event.
     * @param event.tab Selected tab.
     */
    tabChanged(event: { tab: string }): void {
        const prevTab = this.selectedTab;
        this.selectedTab = event.tab;
        this.firstSelectedTab = this.firstSelectedTab ?? event.tab;
        this.selectHistory.push(event.tab);
        CoreOledRuntimePrefs.activeMainMenuTab = event.tab;
        (window as unknown as { __oledActiveTab?: string }).__oledActiveTab = event.tab;
        if (!this.isDesktop && CoreOledRuntimePrefs.statusBarTheme === 'tab') {
            CoreApp.setStatusBarColor();
        }
        this.animateTabSlide(prevTab, event.tab);
        setTimeout(() => this.updateDockIndicator(), 0);
    }

    protected animateTabSlide(prevTab: string | undefined, nextTab: string): void {
        if (!prevTab || prevTab === nextTab || CoreOledRuntimePrefs.animationSpeed === 'instant') {
            return;
        }
        const tabBar = this.hostElement.querySelector('ion-tab-bar.mainmenu-tabs');
        const visibleTabs = tabBar
            ? Array.from(tabBar.querySelectorAll('ion-tab-button:not([hidden])'))
                .map((el) => el.getAttribute('data-tab') || el.getAttribute('tab') || '')
            : [];
        const prevIdx = visibleTabs.indexOf(prevTab);
        const nextIdx = visibleTabs.indexOf(nextTab);
        if (prevIdx === -1 || nextIdx === -1 || prevIdx === nextIdx) {
            return;
        }
        const dir = nextIdx > prevIdx ? 1 : -1;
        const reducedMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const rawDur = Number(document.documentElement.dataset['oledAnimDuration'] || 210);
        const duration = reducedMotion ? 120 : Math.min(220, Math.max(140, rawDur || 210));

        window.requestAnimationFrame(() => {
            const outlet = this.hostElement.querySelector('ion-tabs > .tabs-inner > ion-router-outlet')
                || this.hostElement.querySelector('ion-router-outlet');
            const activePage = outlet
                ? (Array.from(outlet.children).find((el) => !el.classList.contains('ion-page-hidden')) as HTMLElement | undefined)
                : undefined;
            if (!activePage || typeof activePage.animate !== 'function') {
                return;
            }
            this.activeTabSlideAnim?.cancel();
            this.activeTabSlideAnim = activePage.animate(
                reducedMotion
                    ? [{ opacity: 0.4 }, { opacity: 1 }]
                    : [
                        { transform: `translate3d(${dir * 28}px, 0, 0)`, opacity: 0.35 },
                        { transform: 'translate3d(0, 0, 0)', opacity: 1 },
                    ],
                {
                    duration,
                    easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
                    fill: 'none',
                },
            );
        });
    }

    protected updateDockIndicator(): void {
        if (this.tabsPlacement() !== CoreMainMenuPlacement.BOTTOM) {
            return;
        }
        const tabBar = this.hostElement.querySelector('ion-tab-bar.mainmenu-tabs') as HTMLElement | null;
        if (!tabBar) {
            return;
        }
        const activeBtn = (
            tabBar.querySelector(`ion-tab-button[data-tab="${this.selectedTab}"]:not([hidden])`)
            || tabBar.querySelector('ion-tab-button.tab-selected:not([hidden])')
            || tabBar.querySelector('ion-tab-button[aria-selected="true"]:not([hidden])')
        ) as HTMLElement | null;
        if (!activeBtn) {
            tabBar.style.setProperty('--dock-ind-opacity', '0');

            return;
        }
        const w = Math.max(0, activeBtn.offsetWidth - 8);
        if (w <= 0) {
            return;
        }
        const x = activeBtn.offsetLeft + 4;
        tabBar.style.setProperty('--dock-ind-x', `${x}px`);
        tabBar.style.setProperty('--dock-ind-w', `${w}px`);
        tabBar.style.setProperty('--dock-ind-opacity', '1');
    }

    /**
     * Back button clicked.
     *
     * @param event Event.
     */
    protected backButtonClicked(event: BackButtonEvent): void {
        event.detail.register(BackButtonPriority.MAIN_MENU, async (processNextHandler: () => void) => {
            // This callback can be called at the same time as Ionic's back navigation callback.
            // Check if user is already at the root of a tab.
            const isMainMenuRoot = await this.currentRouteIsMainMenuRoot();
            if (!isMainMenuRoot) {
                return; // Not at root level, let Ionic handle the navigation.
            }

            // No back navigation, already at root level. Check if we should change tab.
            if (this.selectHistory.length > 1) {
                // The previous page in history is not the last one, we need the previous one.
                const previousTab = this.selectHistory[this.selectHistory.length - 2];

                // Remove curent and previous tabs from history.
                this.selectHistory = this.selectHistory.filter((tab) => this.selectedTab != tab && previousTab != tab);

                this.mainTabs()?.select(previousTab);

                return;
            }

            if (this.firstSelectedTab && this.selectedTab != this.firstSelectedTab) {
                // All history is gone but we are not in the first selected tab.
                this.selectHistory = [];
                this.mainTabs()?.select(this.firstSelectedTab);

                return;
            }

            processNextHandler();
        });
    }

    /**
     * Check if current route is the root of the current main menu tab.
     *
     * @returns Promise.
     */
    protected async currentRouteIsMainMenuRoot(): Promise<boolean> {
        // Check if the current route is the root of the current main menu tab.
        return !!CoreNavigator.getCurrentRoute({ routeData: { mainMenuTabRoot: CoreNavigator.getCurrentMainMenuTab() } });
    }

}

/**
 * Helper class to manage rol tab.
 */
class CoreMainMenuRoleTab extends CoreAriaRoleTab<CoreMainMenuPage> {

    /**
     * @inheritdoc
     */
    getSelectableTabs(): CoreAriaRoleTabFindable[] {
        const allTabs: CoreAriaRoleTabFindable[] =
            this.componentInstance.tabs.filter((tab) => !tab.hide).map((tab) => ({
                id: tab.id || tab.page,
                findIndex: tab.page,
            }));

        allTabs.push({
            id: this.componentInstance.morePageName,
            findIndex: this.componentInstance.morePageName,
        });

        return allTabs;
    }

    /**
     * @inheritdoc
     */
    isHorizontal(): boolean {
        return this.componentInstance.tabsPlacement() === CoreMainMenuPlacement.BOTTOM;
    }

    /**
     * @inheritdoc
     */
    selectTab(tabId: string): void {
        this.componentInstance.mainTabs()?.select(tabId);
    }

}

type HandlerToDisplay = CoreMainMenuPageNavHandlerToDisplay & {
    /**
     * Hide tab. Used then resizing.
     */
    hide?: boolean;

    /**
     * Used to control tabs.
     */
    id?: string;
};
