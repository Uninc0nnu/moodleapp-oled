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

import { Component, OnInit, OnDestroy, inject, viewChild } from '@angular/core';
import { CoreNetwork } from '@services/network';
import { CoreEventObserver, CoreEvents } from '@static/events';
import { CoreSites } from '@services/sites';
import { CoreCoursesHelper } from '@features/courses/services/courses-helper';
import { AddonCalendar } from '../../services/calendar';
import { AddonCalendarOffline } from '../../services/calendar-offline';
import { AddonCalendarSync } from '../../services/calendar-sync';
import { AddonCalendarFilter, AddonCalendarHelper } from '../../services/calendar-helper';
import { Translate } from '@singletons';
import { CoreEnrolledCourseData } from '@features/courses/services/courses';
import { ActivatedRoute, Params } from '@angular/router';
import { AddonCalendarCalendarComponent } from '../../components/calendar/calendar';
import { AddonCalendarUpcomingEventsComponent } from '../../components/upcoming-events/upcoming-events';
import { CoreNavigator } from '@services/navigator';
import { CoreSyncIcon } from '@/core/constants';
import { CoreModals } from '@services/overlays/modals';
import {
    ADDON_CALENDAR_AUTO_SYNCED,
    ADDON_CALENDAR_DELETED_EVENT_EVENT,
    ADDON_CALENDAR_EDIT_EVENT_EVENT,
    ADDON_CALENDAR_FILTER_CHANGED_EVENT,
    ADDON_CALENDAR_MANUAL_SYNCED,
    ADDON_CALENDAR_NEW_EVENT_DISCARDED_EVENT,
    ADDON_CALENDAR_NEW_EVENT_EVENT,
    ADDON_CALENDAR_UNDELETED_EVENT_EVENT,
} from '@addons/calendar/constants';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreSharedModule } from '@/core/shared.module';
import { CoreMainMenuUserButtonComponent } from '@features/mainmenu/components/user-menu-button/user-menu-button';
import { CoreCourseHelper } from '@features/course/services/course-helper';
import { CoreOledRuntimePrefs, triggerOledHaptic } from '@features/settings/services/settings-helper';
import {
    AddonCalendarTimetableS2,
    TIMETABLE_DAYS,
    TimetableDay,
    TimetableSemester,
    TimetableS2Data,
    TimetableSlot,
    TimetableSlotType,
    formatMinutes,
    parseGroupClass,
    parseTimeToMinutes,
} from '../../services/timetable-s2';
import { Subscription } from 'rxjs';

/**
 * Page that displays the calendar events.
 */
@Component({
    selector: 'page-addon-calendar-index',
    templateUrl: 'index.html',
    styleUrl: 'index.scss',
    imports: [
        CoreSharedModule,
        AddonCalendarCalendarComponent,
        AddonCalendarUpcomingEventsComponent,
        CoreMainMenuUserButtonComponent,
    ],
})
export default class AddonCalendarIndexPage implements OnInit, OnDestroy {

    readonly calendarComponent = viewChild(AddonCalendarCalendarComponent);
    readonly upcomingEventsComponent = viewChild(AddonCalendarUpcomingEventsComponent);

    protected currentSiteId: string;
    protected initialized = false;

    // Observers.
    protected newEventObserver?: CoreEventObserver;
    protected discardedObserver?: CoreEventObserver;
    protected editEventObserver?: CoreEventObserver;
    protected deleteEventObserver?: CoreEventObserver;
    protected undeleteEventObserver?: CoreEventObserver;
    protected syncObserver?: CoreEventObserver;
    protected manualSyncObserver?: CoreEventObserver;
    protected filterChangedObserver?: CoreEventObserver;
    protected route = inject(ActivatedRoute);
    protected routeSubscription?: Subscription;
    protected timetableTodayListener?: () => void;
    protected slotSwipeStart?: { x: number; y: number; locked: boolean; el: HTMLElement };

    year?: number;
    month?: number;
    canCreate = false;
    courses: CoreEnrolledCourseData[] = [];
    loaded = false;
    hasOffline = false;
    readonly isOnline = CoreNetwork.onlineSignal;
    readonly isDesktop = Boolean(
        (window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI__
        || (window as unknown as { __TAURI__?: unknown; __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__,
    );
    syncIcon = CoreSyncIcon.LOADING;
    showCalendar = true;
    loadUpcoming = false;
    showTimetable = true;
    timetableLoading = false;
    timetableData: TimetableS2Data | null = null;
    timetableDays = TIMETABLE_DAYS;
    selectedSemester: TimetableSemester = (() => {
        const m = new Date().getMonth(); // 0=Jan .. 11=Dec

        return (m >= 8 || m === 0) ? 'S1' : 'S2';
    })();
    selectedDay: TimetableDay | 'ALL' = 'Lundi';
    selectedTimetableGroup = '';
    manualGroupInput = '';
    timetableEditMode = false;
    showSlotEditor = false;
    editingSlotRef: TimetableSlot | null = null;
    slotForm: {
        day: TimetableDay;
        startTime: string;
        endTime: string;
        type: TimetableSlotType;
        title: string;
        room: string;
        subGroup: string;
    } = {
        day: 'Lundi',
        startTime: '08:30',
        endTime: '10:30',
        type: 'TD',
        title: '',
        room: '',
        subGroup: '',
    };
    filter: AddonCalendarFilter = {
        filtered: false,
        courseId: undefined,
        categoryId: undefined,
        course: true,
        group: true,
        site: true,
        user: true,
        category: true,
    };

    constructor() {
        this.currentSiteId = CoreSites.getCurrentSiteId();

        // Listen for events added. When an event is added, reload the data.
        this.newEventObserver = CoreEvents.on(
            ADDON_CALENDAR_NEW_EVENT_EVENT,
            (data) => {
                if (data && data.eventId) {
                    this.loaded = false;
                    this.refreshData(true, false, true);
                }
            },
            this.currentSiteId,
        );

        // Listen for new event discarded event. When it does, reload the data.
        this.discardedObserver = CoreEvents.on(ADDON_CALENDAR_NEW_EVENT_DISCARDED_EVENT, () => {
            this.loaded = false;
            this.refreshData(true, false, true);
        }, this.currentSiteId);

        // Listen for events edited. When an event is edited, reload the data.
        this.editEventObserver = CoreEvents.on(
            ADDON_CALENDAR_EDIT_EVENT_EVENT,
            (data) => {
                if (data && data.eventId) {
                    this.loaded = false;
                    this.refreshData(true, false, true);
                }
            },
            this.currentSiteId,
        );

        // Refresh data if calendar events are synchronized automatically.
        this.syncObserver = CoreEvents.on(ADDON_CALENDAR_AUTO_SYNCED, () => {
            this.loaded = false;
            this.refreshData(false, false, true);
        }, this.currentSiteId);

        // Refresh data if calendar events are synchronized manually but not by this page.
        this.manualSyncObserver = CoreEvents.on(ADDON_CALENDAR_MANUAL_SYNCED, (data) => {
            if (data && data.source !== 'index') {
                this.loaded = false;
                this.refreshData(false, false, true);
            }
        }, this.currentSiteId);

        // Update the events when an event is deleted.
        this.deleteEventObserver = CoreEvents.on(ADDON_CALENDAR_DELETED_EVENT_EVENT, () => {
            this.loaded = false;
            this.refreshData(false, false, true);
        }, this.currentSiteId);

        // Update the "hasOffline" property if an event deleted in offline is restored.
        this.undeleteEventObserver = CoreEvents.on(ADDON_CALENDAR_UNDELETED_EVENT_EVENT, async () => {
            this.hasOffline = await AddonCalendarOffline.hasOfflineData();
        }, this.currentSiteId);

        this.filterChangedObserver = CoreEvents.on(
            ADDON_CALENDAR_FILTER_CHANGED_EVENT,
            async (filterData) => {
                this.filter = { ...filterData };

                // Course viewed has changed, check if the user can create events for this course calendar.
                this.canCreate = await AddonCalendarHelper.canEditEvents(this.filter.courseId);
            },
        );
    }

    /**
     * @inheritdoc
     */
    ngOnInit(): void {
        this.loadUpcoming = !!CoreNavigator.getRouteBooleanParam('upcoming');
        this.showCalendar = !this.loadUpcoming;

        // Default selected day to today (Mon-Fri), or Lundi on weekend.
        const jsDay = new Date().getDay();
        if (jsDay >= 1 && jsDay <= 5) {
            this.selectedDay = TIMETABLE_DAYS[jsDay - 1];
        }
        this.initTimetable();

        this.timetableTodayListener = () => {
            const sem = AddonCalendarTimetableS2.getDefaultSemester();
            const jsDayNow = new Date().getDay();
            this.selectedDay = (jsDayNow >= 1 && jsDayNow <= 5) ? TIMETABLE_DAYS[jsDayNow - 1] : 'Lundi';
            if (this.selectedSemester !== sem) {
                void this.switchSemester(sem);
            }
        };
        window.addEventListener('oled-timetable-today', this.timetableTodayListener);

        this.routeSubscription = this.route.queryParams.subscribe(() => {
            this.filter.courseId = CoreNavigator.getRouteNumberParam('courseId');
            this.year = CoreNavigator.getRouteNumberParam('year');
            this.month = CoreNavigator.getRouteNumberParam('month');
            this.filter.filtered = !!this.filter.courseId;

            this.fetchData(true, false);

            const calendarComponent = this.calendarComponent();
            if (this.year !== undefined && this.month !== undefined && calendarComponent) {
                calendarComponent.viewMonth(this.month, this.year);
            }
        });

        CoreSites.loginNavigationFinished();
    }

    toggleTimetableMode(): void {
        this.showTimetable = !this.showTimetable;
    }

    protected async initTimetable(): Promise<void> {
        const [cached, savedGroup] = await Promise.all([
            AddonCalendarTimetableS2.getCachedData(this.selectedSemester),
            AddonCalendarTimetableS2.getSelectedGroup(this.selectedSemester),
        ]);

        this.timetableData = cached;
        this.selectedTimetableGroup = savedGroup || cached?.detectedGroup || cached?.availableGroups[0] || '';
        this.manualGroupInput = this.selectedTimetableGroup;
        this.scheduleClassReminders();
    }

    async switchSemester(semester: TimetableSemester): Promise<void> {
        if (this.selectedSemester === semester) {
            return;
        }
        this.selectedSemester = semester;
        this.timetableData = null;
        await this.initTimetable();
    }

    async scanTimetable(): Promise<void> {
        if (this.timetableLoading) {
            return;
        }
        this.timetableLoading = true;
        try {
            const data = await AddonCalendarTimetableS2.scanAndBuildTimetable(this.selectedSemester);
            this.timetableData = data;
            const savedGroup = await AddonCalendarTimetableS2.getSelectedGroup(this.selectedSemester);
            if (savedGroup) {
                this.selectedTimetableGroup = savedGroup;
            } else {
                this.selectedTimetableGroup = data.detectedGroup || data.availableGroups[0] || '';
            }
            this.manualGroupInput = this.selectedTimetableGroup;
            this.scheduleClassReminders();
        } finally {
            this.timetableLoading = false;
        }
    }

    async refreshTimetable(refresher?: HTMLIonRefresherElement): Promise<void> {
        await this.scanTimetable();
        refresher?.complete();
    }

    async onTimetableGroupChange(): Promise<void> {
        await AddonCalendarTimetableS2.setSelectedGroup(this.selectedTimetableGroup, this.selectedSemester);
        this.scheduleClassReminders();
    }

    async applyManualGroup(): Promise<void> {
        const parsed = parseGroupClass(this.manualGroupInput);
        this.selectedTimetableGroup = parsed.full;
        this.manualGroupInput = parsed.full;
        await AddonCalendarTimetableS2.setSelectedGroup(parsed.full, this.selectedSemester);
        this.scheduleClassReminders();
    }

    async selectTimetableGroup(group: string): Promise<void> {
        const parsed = parseGroupClass(group);
        this.selectedTimetableGroup = parsed.full;
        this.manualGroupInput = parsed.full;
        await AddonCalendarTimetableS2.setSelectedGroup(parsed.full, this.selectedSemester);
        this.scheduleClassReminders();
    }

    async onPdfFileSelected(event: Event): Promise<void> {
        const input = event.target as HTMLInputElement | null;
        const file = input?.files?.[0];
        if (!file) {
            return;
        }

        this.timetableLoading = true;
        try {
            const data = await AddonCalendarTimetableS2.importLocalPdf(file, this.selectedSemester, this.timetableData);
            this.timetableData = data;
            if (!this.selectedTimetableGroup && data.availableGroups.length > 0) {
                this.selectedTimetableGroup = data.detectedGroup || data.availableGroups[0];
                this.manualGroupInput = this.selectedTimetableGroup;
                await AddonCalendarTimetableS2.setSelectedGroup(this.selectedTimetableGroup, this.selectedSemester);
            }
            this.scheduleClassReminders();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (this.timetableData) {
                this.timetableData = { ...this.timetableData, error: `Erreur lecture PDF : ${msg}` };
            }
        } finally {
            this.timetableLoading = false;
            if (input) {
                input.value = '';
            }
        }
    }

    protected cachedSlotsSource?: TimetableS2Data | null;
    protected cachedSlotsRef?: TimetableSlot[];
    protected cachedSlotsLen = -1;
    protected cachedSlotsGroup = '';
    protected cachedFilteredSlots: TimetableSlot[] = [];
    protected cachedSlotsByDay: Record<TimetableDay, TimetableSlot[]> = {
        Lundi: [],
        Mardi: [],
        Mercredi: [],
        Jeudi: [],
        Vendredi: [],
    };

    protected ensureTimetableSlotsCache(): void {
        const data = this.timetableData;
        const slots = data?.slots;
        const len = slots?.length ?? -1;
        const group = this.selectedTimetableGroup;

        if (
            this.cachedSlotsSource === data &&
            this.cachedSlotsRef === slots &&
            this.cachedSlotsLen === len &&
            this.cachedSlotsGroup === group
        ) {
            return;
        }

        this.cachedSlotsSource = data;
        this.cachedSlotsRef = slots;
        this.cachedSlotsLen = len;
        this.cachedSlotsGroup = group;

        const byDay: Record<TimetableDay, TimetableSlot[]> = {
            Lundi: [],
            Mardi: [],
            Mercredi: [],
            Jeudi: [],
            Vendredi: [],
        };

        if (!data || !slots) {
            this.cachedFilteredSlots = [];
            this.cachedSlotsByDay = byDay;

            return;
        }

        const enrolledCodes = data.enrolledCourseCodes || [];
        const enrolledSet = enrolledCodes.length > 0 ? new Set(enrolledCodes) : null;
        const selected = group ? parseGroupClass(group) : null;
        const subRegex = selected?.subLetter ? new RegExp(`\\b${selected.subLetter}\\b`, 'i') : null;

        const filtered = slots.filter((slot) => {
            if (!slot.manual && enrolledSet && slot.courseCode && !enrolledSet.has(slot.courseCode)) {
                return false;
            }

            if (selected && selected.base) {
                const matchesBase =
                    slot.groups.length === 0 ||
                    slot.groups.includes(selected.full) ||
                    slot.groups.includes(selected.base);
                if (!matchesBase) {
                    return false;
                }

                if (!slot.manual && subRegex && slot.subGroup && !subRegex.test(slot.subGroup)) {
                    return false;
                }
            }

            return true;
        });

        for (const slot of filtered) {
            byDay[slot.day]?.push(slot);
        }

        this.cachedFilteredSlots = filtered;
        this.cachedSlotsByDay = byDay;
    }

    filteredSlots(): TimetableSlot[] {
        this.ensureTimetableSlotsCache();

        return this.cachedFilteredSlots;
    }

    slotKey(slot: TimetableSlot): string {
        return `${this.selectedSemester}:${slot.day}:${slot.startMinutes}:${slot.title}`;
    }

    isSlotHidden(slot: TimetableSlot): boolean {
        try {
            const raw = localStorage.getItem('oled_hidden_slots');
            const list = raw ? (JSON.parse(raw) as string[]) : [];

            return list.includes(this.slotKey(slot));
        } catch {
            return false;
        }
    }

    toggleSlotHidden(slot: TimetableSlot, ev?: Event): void {
        ev?.stopPropagation();
        try {
            const key = this.slotKey(slot);
            const raw = localStorage.getItem('oled_hidden_slots');
            const set = new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
            if (set.has(key)) {
                set.delete(key);
            } else {
                set.add(key);
            }
            localStorage.setItem('oled_hidden_slots', JSON.stringify(Array.from(set)));
            this.scheduleClassReminders();
        } catch {
            // Ignore storage errors.
        }
    }

    isSlotPast(slot: TimetableSlot): boolean {
        const now = new Date();
        const days = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
        if (days[now.getDay()] !== slot.day) {
            return false;
        }
        const nowMins = now.getHours() * 60 + now.getMinutes();

        return nowMins > slot.endMinutes;
    }

    gapAfterSlot(day: TimetableDay, index: number): string | null {
        const list = this.slotsForDay(day);
        if (index < 0 || index >= list.length - 1) {
            return null;
        }
        const gap = list[index + 1].startMinutes - list[index].endMinutes;
        if (gap < 30) {
            return null;
        }

        return this.formatDurationMinutes(gap);
    }

    ueColorKey(slot: TimetableSlot): string {
        return (slot.courseCode || slot.title).toUpperCase().trim();
    }

    getUeColor(slot: TimetableSlot): string | null {
        try {
            const raw = localStorage.getItem('oled_ue_colors');
            if (!raw) {
                return null;
            }
            const map = JSON.parse(raw) as Record<string, string>;

            return map[this.ueColorKey(slot)] || null;
        } catch {
            return null;
        }
    }

    setUeColor(slot: TimetableSlot, color: string, ev?: Event): void {
        ev?.stopPropagation();
        try {
            const raw = localStorage.getItem('oled_ue_colors');
            const map: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) : {};
            map[this.ueColorKey(slot)] = color;
            localStorage.setItem('oled_ue_colors', JSON.stringify(map));
        } catch {
            // Ignore storage errors.
        }
    }

    slotsForDay(day: TimetableDay): TimetableSlot[] {
        this.ensureTimetableSlotsCache();

        return this.cachedSlotsByDay[day] || [];
    }

    formatDurationMinutes(totalMinutes: number): string {
        const mins = Math.max(0, Math.round(totalMinutes));
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        if (m === 0) {
            return `${h}h`;
        }

        return `${h}h${m < 10 ? '0' : ''}${m}`;
    }

    totalHoursSummary(): { total: string; day: string | null; byType: { label: string; value: string; cls: string }[] } {
        const slots = this.filteredSlots();
        let totalMins = 0;
        const typeMins: Record<string, number> = { CS: 0, TD: 0, TME: 0, TP: 0, REM: 0, OTHER: 0 };

        for (const s of slots) {
            const dur = Math.max(0, s.endMinutes - s.startMinutes);
            totalMins += dur;
            typeMins[s.type] = (typeMins[s.type] || 0) + dur;
        }

        let dayStr: string | null = null;
        if (this.selectedDay !== 'ALL') {
            const dayMins = this.slotsForDay(this.selectedDay).reduce(
                (acc, s) => acc + Math.max(0, s.endMinutes - s.startMinutes),
                0,
            );
            dayStr = this.formatDurationMinutes(dayMins);
        }

        const tmeTpMins = (typeMins['TME'] || 0) + (typeMins['TP'] || 0);
        const byType: { label: string; value: string; cls: string }[] = [];
        if (typeMins['CS'] > 0) {
            byType.push({ label: 'Cours', value: this.formatDurationMinutes(typeMins['CS']), cls: 'cs' });
        }
        if (typeMins['TD'] > 0) {
            byType.push({ label: 'TD', value: this.formatDurationMinutes(typeMins['TD']), cls: 'td' });
        }
        if (tmeTpMins > 0) {
            byType.push({ label: 'TME/TP', value: this.formatDurationMinutes(tmeTpMins), cls: 'tme' });
        }
        if (typeMins['REM'] > 0) {
            byType.push({ label: 'Rem.', value: this.formatDurationMinutes(typeMins['REM']), cls: 'rem' });
        }
        if (typeMins['OTHER'] > 0) {
            byType.push({ label: 'Autre', value: this.formatDurationMinutes(typeMins['OTHER']), cls: 'other' });
        }

        return { total: this.formatDurationMinutes(totalMins), day: dayStr, byType };
    }

    openTimetableSlot(slot: TimetableSlot): void {
        if (this.timetableEditMode) {
            this.openEditSlot(slot);

            return;
        }
        if (slot.courseId) {
            CoreCourseHelper.openCourse({ id: slot.courseId });
        }
    }

    toggleTimetableEditMode(): void {
        this.timetableEditMode = !this.timetableEditMode;
        if (!this.timetableEditMode) {
            this.showSlotEditor = false;
            this.editingSlotRef = null;
        }
    }

    openAddSlot(): void {
        this.timetableEditMode = true;
        this.editingSlotRef = null;
        this.slotForm = {
            day: this.selectedDay === 'ALL' ? 'Lundi' : this.selectedDay,
            startTime: '08:30',
            endTime: '10:30',
            type: 'TD',
            title: '',
            room: '',
            subGroup: '',
        };
        this.showSlotEditor = true;
    }

    openEditSlot(slot: TimetableSlot, event?: Event): void {
        event?.stopPropagation();
        this.editingSlotRef = slot;
        this.slotForm = {
            day: slot.day,
            startTime: slot.startLabel.replace('h', ':'),
            endTime: slot.endLabel.replace('h', ':'),
            type: slot.type,
            title: slot.title,
            room: slot.room || '',
            subGroup: slot.subGroup || '',
        };
        this.showSlotEditor = true;
    }

    cancelSlotEditor(): void {
        this.showSlotEditor = false;
        this.editingSlotRef = null;
    }

    protected slotTypeLabel(type: TimetableSlotType): string {
        switch (type) {
            case 'CS':
                return 'Cours';
            case 'TD':
                return 'TD';
            case 'TME':
                return 'TME';
            case 'TP':
                return 'TP';
            case 'REM':
                return 'Remédiation';
            default:
                return 'Autre';
        }
    }

    /**
     * Schedule weekly repeating local notifications 15 min before each class (Android only).
     */
    protected scheduleClassReminders(): void {
        if (this.isDesktop) {
            return;
        }
        this.updateAndroidWidget();
        const ln = (window as unknown as {
            cordova?: {
                plugins?: {
                    notification?: {
                        local?: {
                            cancel?: (ids: number[], cb?: () => void) => void;
                            schedule?: (notifs: Record<string, unknown>[]) => void;
                        };
                    };
                };
            };
        }).cordova?.plugins?.notification?.local;
        if (!ln?.schedule) {
            return;
        }

        const baseId = 91000;
        const cancelIds = Array.from({ length: 60 }, (_, i) => baseId + i);
        const doSchedule = (): void => {
            const slots = this.filteredSlots().filter((s) => !this.isSlotHidden(s));
            const dayToWeekday: Record<string, number> = {
                Lundi: 1,
                Mardi: 2,
                Mercredi: 3,
                Jeudi: 4,
                Vendredi: 5,
                Samedi: 6,
            };
            const vibrateStyle = CoreOledRuntimePrefs.reminderVibrateStyle;
            const notifications: Record<string, unknown>[] = [];
            slots.slice(0, 60).forEach((s, idx) => {
                const weekday = dayToWeekday[s.day];
                if (!weekday) {
                    return;
                }
                const remindMins = Math.max(0, s.startMinutes - 15);
                const hour = Math.floor(remindMins / 60);
                const minute = remindMins % 60;
                const room = s.room ? (s.room === 'CF' ? 'Salle : voir Moodle' : s.room) : '';
                notifications.push({
                    id: baseId + idx,
                    title: `${s.title} dans 15 min`,
                    text: `${s.startLabel}–${s.endLabel}${room ? ` · ${room}` : ''}`,
                    trigger: {
                        every: { weekday, hour, minute },
                    },
                    foreground: false,
                    silent: vibrateStyle === 'silent',
                    vibrate: vibrateStyle !== 'silent',
                    ...(vibrateStyle === 'silent' ? { sound: null } : {}),
                    ...(vibrateStyle === 'double' ? { priority: 2, led: { color: '#3b82f6', on: 300, off: 300 } } : {}),
                });
            });
            if (notifications.length > 0) {
                ln.schedule?.(notifications);
            }
        };

        if (ln.cancel) {
            ln.cancel(cancelIds, doSchedule);
        } else {
            doSchedule();
        }
    }

    protected updateAndroidWidget(): void {
        void AddonCalendarTimetableS2.syncAndroidWidget({
            data: this.timetableData,
            group: this.selectedTimetableGroup,
            semester: this.selectedSemester,
        });
    }

    async saveSlotEditor(): Promise<void> {
        const title = this.slotForm.title.trim();
        if (!title) {
            return;
        }

        const startMinutes = parseTimeToMinutes(this.slotForm.startTime, 8 * 60 + 30);
        const endMinutes = Math.max(startMinutes + 15, parseTimeToMinutes(this.slotForm.endTime, startMinutes + 120));
        const startLabel = formatMinutes(startMinutes);
        const endLabel = formatMinutes(endMinutes);
        const type = this.slotForm.type;
        const typeLabel = this.slotTypeLabel(type);
        const room = this.slotForm.room.trim() || undefined;
        const subGroup = this.slotForm.subGroup.trim() || undefined;

        if (!this.timetableData) {
            this.timetableData = {
                scannedAt: Date.now(),
                s2Courses: [],
                enrolledCourseCodes: [],
                availableGroups: this.selectedTimetableGroup ? [this.selectedTimetableGroup] : [],
                pdfFilesFound: [],
                folderFound: false,
                slots: [],
            };
        }

        const codeMatch = title.match(/\b(UL\d[A-Z0-9]{4,8})\b/i);
        const courseCode = codeMatch ? codeMatch[1].toUpperCase() : this.editingSlotRef?.courseCode;
        let courseId = this.editingSlotRef?.courseId;
        if (courseCode && !courseId) {
            const matched = this.timetableData.s2Courses.find((c) =>
                `${c.shortname} ${c.fullname}`.toUpperCase().includes(courseCode),
            );
            courseId = matched?.id;
        }

        const selectedParsed = this.selectedTimetableGroup ? parseGroupClass(this.selectedTimetableGroup) : null;
        const groups = this.editingSlotRef
            ? this.editingSlotRef.groups
            : (selectedParsed?.base ? [selectedParsed.base] : []);

        const updatedSlot: TimetableSlot = {
            day: this.slotForm.day,
            startMinutes,
            endMinutes,
            startLabel,
            endLabel,
            type,
            typeLabel,
            title,
            courseCode,
            courseId,
            room,
            subGroup,
            groups,
            rawText: title,
            manual: true,
        };

        const slots = [...this.timetableData.slots];
        if (this.editingSlotRef) {
            const idx = slots.indexOf(this.editingSlotRef);
            if (idx >= 0) {
                slots[idx] = updatedSlot;
            } else {
                slots.push(updatedSlot);
            }
        } else {
            slots.push(updatedSlot);
        }

        slots.sort((a, b) => {
            const dayDiff = TIMETABLE_DAYS.indexOf(a.day) - TIMETABLE_DAYS.indexOf(b.day);
            if (dayDiff !== 0) {
                return dayDiff;
            }

            return a.startMinutes - b.startMinutes;
        });

        this.timetableData = {
            ...this.timetableData,
            slots,
            error: undefined,
        };
        await AddonCalendarTimetableS2.saveData(this.timetableData, this.selectedSemester);
        this.scheduleClassReminders();

        this.selectedDay = updatedSlot.day;
        this.showSlotEditor = false;
        this.editingSlotRef = null;
    }

    async deleteTimetableSlot(slot: TimetableSlot, event?: Event): Promise<void> {
        event?.stopPropagation();
        if (!this.timetableData) {
            return;
        }

        const slots = this.timetableData.slots.filter((s) => s !== slot);
        this.timetableData = {
            ...this.timetableData,
            slots,
        };
        if (this.editingSlotRef === slot) {
            this.showSlotEditor = false;
            this.editingSlotRef = null;
        }
        await AddonCalendarTimetableS2.saveData(this.timetableData, this.selectedSemester);
        this.scheduleClassReminders();
    }

    openS2Course(courseId: number): void {
        CoreCourseHelper.openCourse({ id: courseId });
    }

    /**
     * Fetch all the data required for the view.
     *
     * @param sync Whether it should try to synchronize offline events.
     * @param showErrors Whether to show sync errors to the user.
     * @returns Promise resolved when done.
     */
    async fetchData(sync?: boolean, showErrors?: boolean): Promise<void> {

        this.syncIcon = CoreSyncIcon.LOADING;

        let refreshComponent = false;

        if (sync) {
            // Try to synchronize offline events.
            try {
                const result = await AddonCalendarSync.syncEvents();
                if (result.warnings && result.warnings.length) {
                    CoreAlerts.show({ message: result.warnings[0] });
                }

                if (result.updated) {
                    // Trigger a manual sync event.
                    refreshComponent = this.initialized; // Refresh component only if it was already initialized.
                    result.source = 'index';

                    CoreEvents.trigger(
                        ADDON_CALENDAR_MANUAL_SYNCED,
                        result,
                        this.currentSiteId,
                    );
                }
            } catch (error) {
                if (showErrors) {
                    CoreAlerts.showError(error, { default: Translate.instant('core.errorsync') });
                }
            }
        }

        try {
            const promises: Promise<void>[] = [];

            this.hasOffline = false;

            // Load courses for the popover.
            promises.push(CoreCoursesHelper.getCoursesForPopover(this.filter.courseId).then((data) => {
                this.courses = data.courses;

                return;
            }));

            // Check if user can create events.
            promises.push(AddonCalendarHelper.canEditEvents(this.filter.courseId).then((canEdit) => {
                this.canCreate = canEdit;

                return;
            }));

            // Check if there is offline data.
            promises.push(AddonCalendarOffline.hasOfflineData().then((hasOffline) => {
                this.hasOffline = hasOffline;

                return;
            }));

            if (refreshComponent) {
                promises.push(this.refreshComponentData(true));
            }

            await Promise.all(promises);
        } catch (error) {
            if (!this.showTimetable) {
                CoreAlerts.showError(error, { default: Translate.instant('addon.calendar.errorloadevents') });
            }
        }

        this.loaded = true;
        this.initialized = true;
        this.syncIcon = CoreSyncIcon.SYNC;
    }

    /**
     * Refresh the data.
     *
     * @param refresher Refresher.
     * @param done Function to call when done.
     * @param showErrors Whether to show sync errors to the user.
     * @returns Promise resolved when done.
     */
    async doRefresh(refresher?: HTMLIonRefresherElement, done?: () => void, showErrors?: boolean): Promise<void> {
        if (!this.loaded) {
            return;
        }

        await this.refreshData(true, showErrors).finally(() => {
            refresher?.complete();
            done && done();
        });
    }

    /**
     * Refresh the data.
     *
     * @param sync Whether it should try to synchronize offline events.
     * @param showErrors Whether to show sync errors to the user.
     * @param afterChange Whether the refresh is done after an event has changed or has been synced.
     * @returns Promise resolved when done.
     */
    async refreshData(sync = false, showErrors = false, afterChange = false): Promise<void> {
        this.syncIcon = CoreSyncIcon.LOADING;

        const promises: Promise<void>[] = [];

        promises.push(AddonCalendar.invalidateAllowedEventTypes());

        promises.push(this.refreshComponentData(afterChange));

        await Promise.all(promises).finally(() => this.fetchData(sync, showErrors));
    }

    /**
     * Refresh the data of the component if loaded (either calendar or upcoming events).
     *
     * @param afterChange Whether the refresh is done after an event has changed or has been synced.
     */
    protected async refreshComponentData(afterChange = false): Promise<void> {
        if (this.showCalendar) {
            await this.calendarComponent()?.refreshData(afterChange);
        } else {
            await this.upcomingEventsComponent()?.refreshData();
        }
    }

    /**
     * Navigate to a particular event.
     *
     * @param eventId Event to load.
     */
    gotoEvent(eventId: number): void {
        CoreNavigator.navigateToSitePath(`/calendar/event/${eventId}`);
    }

    /**
     * View a certain day.
     *
     * @param data Data with the year, month and day.
     * @param data.day Day of the month.
     * @param data.month Month of the year.
     * @param data.year Year.
     */
    gotoDay(data: { day: number; month: number; year: number }): void {
        const params: Params = {
            day: data.day,
            month: data.month,
            year: data.year,
        };

        Object.keys(this.filter).forEach((key) => {
            params[key] = this.filter[key];
        });

        CoreNavigator.navigateToSitePath('/calendar/day', { params });
    }

    /**
     * Show the filter menu.
     */
    async openFilter(): Promise<void> {
        const { AddonCalendarFilterComponent } = await import('../../components/filter/filter');

        await CoreModals.openSideModal({
            component: AddonCalendarFilterComponent,
            componentProps: {
                courses: this.courses,
                filter: this.filter,
            },
        });
    }

    /**
     * Open page to create/edit an event.
     *
     * @param eventId Event ID to edit.
     */
    openEdit(eventId?: number): void {
        const params: Params = {};
        eventId = eventId || 0;

        if (this.filter.courseId) {
            params.courseId = this.filter.courseId;
        }

        CoreNavigator.navigateToSitePath(`/calendar/edit/${eventId}`, { params });
    }

    /**
     * Open calendar events settings.
     */
    openSettings(): void {
        CoreNavigator.navigateToSitePath('/calendar/calendar-settings');
    }

    /**
     * Toogle display: monthly view or upcoming events.
     */
    toggleDisplay(): void {
        this.showCalendar = !this.showCalendar;

        if (!this.showCalendar) {
            this.loadUpcoming = true;
        }
    }

    onSlotTouchStart(ev: TouchEvent): void {
        if (!CoreOledRuntimePrefs.timetableSwipeHide || this.timetableEditMode || ev.touches.length !== 1) {
            this.slotSwipeStart = undefined;

            return;
        }
        const el = ev.currentTarget as HTMLElement | null;
        if (!el) {
            return;
        }
        this.slotSwipeStart = {
            x: ev.touches[0].clientX,
            y: ev.touches[0].clientY,
            locked: false,
            el,
        };
    }

    onSlotTouchMove(ev: TouchEvent): void {
        const s = this.slotSwipeStart;
        if (!s || ev.touches.length !== 1) {
            return;
        }
        const dx = ev.touches[0].clientX - s.x;
        const dy = ev.touches[0].clientY - s.y;
        if (!s.locked) {
            if (Math.abs(dx) < 12) {
                return;
            }
            if (Math.abs(dx) <= Math.abs(dy) * 1.4) {
                this.slotSwipeStart = undefined;

                return;
            }
            s.locked = true;
            s.el.style.transition = 'none';
        }
        ev.stopPropagation();
        const clamped = Math.max(-110, Math.min(110, dx));
        s.el.style.transform = `translate3d(${clamped}px, 0, 0)`;
        s.el.style.opacity = String(Math.max(0.45, 1 - Math.abs(clamped) / 180));
    }

    onSlotTouchEnd(slot: TimetableSlot, ev: TouchEvent): void {
        const s = this.slotSwipeStart;
        this.slotSwipeStart = undefined;
        if (!s) {
            return;
        }
        s.el.style.transition = '';
        s.el.style.transform = '';
        s.el.style.opacity = '';
        if (!s.locked || ev.changedTouches.length !== 1) {
            return;
        }
        const dx = ev.changedTouches[0].clientX - s.x;
        if (Math.abs(dx) >= 72) {
            ev.stopPropagation();
            triggerOledHaptic(14);
            this.toggleSlotHidden(slot);
        }
    }

    onSlotTouchCancel(_ev: TouchEvent): void {
        const s = this.slotSwipeStart;
        this.slotSwipeStart = undefined;
        if (s) {
            s.el.style.transition = '';
            s.el.style.transform = '';
            s.el.style.opacity = '';
        }
    }

    /**
     * Page destroyed.
     */
    ngOnDestroy(): void {
        this.newEventObserver?.off();
        this.discardedObserver?.off();
        this.editEventObserver?.off();
        this.deleteEventObserver?.off();
        this.undeleteEventObserver?.off();
        this.syncObserver?.off();
        this.manualSyncObserver?.off();
        this.filterChangedObserver?.off();
        this.routeSubscription?.unsubscribe();
        if (this.timetableTodayListener) {
            window.removeEventListener('oled-timetable-today', this.timetableTodayListener);
        }
    }

}
