// Timetable S2 automatic scanner & Sorbonne Université PDF grid parser.

import { CoreCourses, CoreEnrolledCourseData } from '@features/courses/services/courses';
import { CoreCourse } from '@features/course/services/course';
import { CoreGroups } from '@services/groups';
import { CoreSites } from '@services/sites';
import { CoreConfig } from '@services/config';
import { CoreOledRuntimePrefs } from '@features/settings/services/settings-helper';

export type TimetableDay = 'Lundi' | 'Mardi' | 'Mercredi' | 'Jeudi' | 'Vendredi';
export type TimetableSemester = 'S1' | 'S2';

export const TIMETABLE_DAYS: TimetableDay[] = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi'];

export type TimetableSlotType = 'CS' | 'TD' | 'TME' | 'TP' | 'REM' | 'OTHER';

export interface TimetableSlot {
    day: TimetableDay;
    startMinutes: number;
    endMinutes: number;
    startLabel: string;
    endLabel: string;
    type: TimetableSlotType;
    typeLabel: string;
    title: string;
    courseCode?: string;
    courseId?: number;
    room?: string;
    subGroup?: string;
    groups: string[];
    rawText: string;
    manual?: boolean;
}

export interface DetectedS2Course {
    id: number;
    shortname: string;
    fullname: string;
    groups: string[];
    normalizedGroup?: string;
}

export interface TimetableS2Data {
    scannedAt: number;
    s2Courses: DetectedS2Course[];
    enrolledCourseCodes?: string[];
    detectedGroup?: string;
    availableGroups: string[];
    pdfFilesFound: string[];
    manualPdfImported?: boolean;
    folderFound: boolean;
    slots: TimetableSlot[];
    error?: string;
}

interface PdfTextItem {
    str: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

interface PdfRect {
    x1: number;
    x2: number;
    y1: number;
    y2: number;
}

const CACHE_KEY_PREFIX = 'CoreOledTimetableCache_';
const SELECTED_GROUP_KEY_PREFIX = 'CoreOledTimetableSelectedGroup_';

// S1 courses explicitly excluded per user request.
const EXCLUDED_S1_CODES = ['UL1INMA1', 'UL1IN001', 'UL1MA001', 'UL1IN011'];
const KNOWN_S2_CODES = ['UL1IN002', 'UL1MA002', 'UL1MA003'];

function normalizeText(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

export function formatMinutes(totalMin: number): string {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(totalMin)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;

    return `${String(h).padStart(2, '0')}h${String(m).padStart(2, '0')}`;
}

export function parseTimeToMinutes(value: string, fallback = 8 * 60 + 30): number {
    const match = (value || '').trim().match(/^(\d{1,2})\s*[:hH]\s*(\d{2})$/);
    if (!match) {
        return fallback;
    }
    const h = Math.max(0, Math.min(23, parseInt(match[1], 10)));
    const m = Math.max(0, Math.min(59, parseInt(match[2], 10)));

    return h * 60 + m;
}

export function parseGroupClass(value: string): { full: string; base: string; subLetter?: string } {
    const clean = (value || '').trim().toUpperCase();
    const match = clean.match(/^([A-Z]{2,4})[-\s]?(\d{1,2})\s*([A-Z])?$/);
    if (!match) {
        return { full: clean, base: clean };
    }
    const base = `${match[1]}-${parseInt(match[2], 10)}`;
    const subLetter = match[3] || undefined;

    return {
        full: subLetter ? `${base}${subLetter}` : base,
        base,
        subLetter,
    };
}

function extractNormalizedGroup(text: string): string | undefined {
    // Ignore amphi ranges like "MI 1-5" so "amphi MI 1-5, MI-4B" resolves to "MI-4B" instead of "MI-1".
    const withoutRanges = text.replace(/\b[A-Z]{2,4}[-\s]?\d{1,2}\s*-\s*\d{1,2}\b/gi, '');
    // Matches patterns like MI-1, MI-4B, MI4B, PC-2A, BG-4, etc.
    const match = withoutRanges.match(/\b([A-Z]{2,4})[-\s]?(\d{1,2})([A-Z])?\b/i);
    if (!match) {
        return undefined;
    }
    const base = `${match[1].toUpperCase()}-${parseInt(match[2], 10)}`;
    const sub = match[3] ? match[3].toUpperCase() : '';

    return `${base}${sub}`;
}

function extractCourseCodes(courses: CoreEnrolledCourseData[]): string[] {
    const codes = new Set<string>();
    for (const c of courses) {
        const text = `${c.shortname || ''} ${c.fullname || ''}`.toUpperCase();
        const matches = text.match(/\bUL\d[A-Z0-9]{4,8}\b/g);
        if (matches) {
            matches.forEach((m) => codes.add(m));
        }
    }

    return Array.from(codes);
}

function isCourseForSemester(course: CoreEnrolledCourseData, semester: TimetableSemester): boolean {
    const combined = `${course.shortname || ''} ${course.fullname || ''}`;
    const upper = combined.toUpperCase();
    const norm = normalizeText(combined);

    if (
        norm.includes('site de vie') ||
        norm.includes('cycle d\'integration') ||
        norm.includes('premiere annee') ||
        norm.includes('tutorat') ||
        norm.includes('vss') ||
        norm.includes('prescrisciences') ||
        norm.includes('ressources pour reussir')
    ) {
        return false;
    }

    if (semester === 'S1') {
        if (EXCLUDED_S1_CODES.some((code) => upper.includes(code))) {
            return true;
        }
        if (KNOWN_S2_CODES.some((code) => upper.includes(code))) {
            return false;
        }

        return /\bS1\b|[-_\s]S1[-_\s]|SEMESTRE\s*1/i.test(upper);
    }

    if (EXCLUDED_S1_CODES.some((code) => upper.includes(code))) {
        return false;
    }

    if (KNOWN_S2_CODES.some((code) => upper.includes(code))) {
        return true;
    }

    if (/\bS1\b|[-_\s]S1[-_\s]|SEMESTRE\s*1/i.test(upper)) {
        return false;
    }

    if (/\bS2\b|[-_\s]S2[-_\s]|SEMESTRE\s*2/i.test(upper)) {
        return true;
    }

    if (/\bUL\d[A-Z]{2}\d{3}\b/i.test(upper)) {
        return true;
    }

    return false;
}

function isCycleIntegrationCourse(course: CoreEnrolledCourseData): boolean {
    const norm = normalizeText(`${course.shortname || ''} ${course.fullname || ''}`);

    return norm.includes('cycle d\'integration') || norm.includes('premiere annee');
}

function parseSlotDetails(
    rawText: string,
    s2Courses: DetectedS2Course[],
): {
    type: TimetableSlotType;
    typeLabel: string;
    title: string;
    courseCode?: string;
    courseId?: number;
    room?: string;
    subGroup?: string;
} {
    const clean = rawText.replace(/\s+/g, ' ').trim();
    const roomMatch = clean.match(/\(([^)]+)\)\s*$/);
    const room = roomMatch ? roomMatch[1].trim() : undefined;
    const withoutRoom = roomMatch ? clean.slice(0, roomMatch.index).trim() : clean;

    const subGroupMatch = withoutRoom.match(/\b(Groupe\s+[A-Z0-9]+)\b/i);
    const subGroup = subGroupMatch ? subGroupMatch[1] : undefined;

    const codeMatch = withoutRoom.match(/\b(UL\d[A-Z0-9]{4,8})\b/i);
    const courseCode = codeMatch ? codeMatch[1].toUpperCase() : undefined;

    let type: TimetableSlotType = 'OTHER';
    let typeLabel = 'Cours';
    if (/^\s*(CS|CM)\b/i.test(withoutRoom)) {
        type = 'CS';
        typeLabel = 'Cours';
    } else if (/^\s*TME\b/i.test(withoutRoom)) {
        type = 'TME';
        typeLabel = 'TME';
    } else if (/^\s*TD\b/i.test(withoutRoom)) {
        type = 'TD';
        typeLabel = 'TD';
    } else if (/^\s*TP\b/i.test(withoutRoom)) {
        type = 'TP';
        typeLabel = 'TP';
    } else if (/rem[eé]diation/i.test(withoutRoom)) {
        type = 'REM';
        typeLabel = 'Remédiation';
    }

    let courseId: number | undefined;
    if (courseCode) {
        const matched = s2Courses.find((c) =>
            `${c.shortname} ${c.fullname}`.toUpperCase().includes(courseCode),
        );
        courseId = matched?.id;
    }

    return {
        type,
        typeLabel,
        title: withoutRoom || clean,
        courseCode,
        courseId,
        room,
        subGroup,
    };
}

function multiplyMatrix(m1: number[], m2: number[]): number[] {
    return [
        m1[0] * m2[0] + m1[2] * m2[1],
        m1[1] * m2[0] + m1[3] * m2[1],
        m1[0] * m2[2] + m1[2] * m2[3],
        m1[1] * m2[2] + m1[3] * m2[3],
        m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
        m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
    ];
}

function transformPoint(m: number[], x: number, y: number): [number, number] {
    return [
        m[0] * x + m[2] * y + m[4],
        m[1] * x + m[3] * y + m[5],
    ];
}

export class AddonCalendarTimetableS2 {

    protected static widgetDeviceReadyRegistered = false;

    static getDefaultSemester(): TimetableSemester {
        const m = new Date().getMonth(); // 0=Jan .. 11=Dec

        return (m >= 8 || m === 0) ? 'S1' : 'S2';
    }

    static filterSlotsForGroup(
        data: TimetableS2Data | null,
        group: string,
        semester: TimetableSemester,
        excludeHidden = true,
    ): TimetableSlot[] {
        if (!data?.slots?.length) {
            return [];
        }
        const enrolledCodes = data.enrolledCourseCodes || [];
        const enrolledSet = enrolledCodes.length > 0 ? new Set(enrolledCodes) : null;
        const selected = group ? parseGroupClass(group) : null;
        const subRegex = selected?.subLetter ? new RegExp(`\\b${selected.subLetter}\\b`, 'i') : null;

        let hiddenSet: Set<string> | null = null;
        if (excludeHidden) {
            try {
                const raw = localStorage.getItem('oled_hidden_slots');
                const list = raw ? (JSON.parse(raw) as string[]) : [];
                if (list.length > 0) {
                    hiddenSet = new Set(list);
                }
            } catch {
                // Ignore storage errors.
            }
        }

        return data.slots.filter((slot) => {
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
            if (hiddenSet && hiddenSet.has(`${semester}:${slot.day}:${slot.startMinutes}:${slot.title}`)) {
                return false;
            }

            return true;
        });
    }

    static async syncAndroidWidget(opts?: {
        data?: TimetableS2Data | null;
        group?: string;
        semester?: TimetableSemester;
    }): Promise<void> {
        const win = window as unknown as {
            __TAURI__?: unknown;
            __TAURI_INTERNALS__?: unknown;
            cordova?: {
                plugins?: {
                    OledIcon?: {
                        updateWidget?: (title: string, subtitle: string, slotsJson?: string) => void;
                    };
                };
            };
        };
        if (win.__TAURI__ || win.__TAURI_INTERNALS__) {
            return;
        }
        const plugin = win.cordova?.plugins?.OledIcon as {
            updateWidget?: (title: string, subtitle: string, slotsJson?: string, configJson?: string) => void;
        } | undefined;
        if (!plugin?.updateWidget) {
            if (!this.widgetDeviceReadyRegistered) {
                this.widgetDeviceReadyRegistered = true;
                document.addEventListener('deviceready', () => {
                    this.widgetDeviceReadyRegistered = false;
                    void this.syncAndroidWidget(opts);
                }, { once: true });
            }

            return;
        }

        let semester = opts?.semester ?? this.getDefaultSemester();
        let data = opts?.data !== undefined ? opts.data : await this.getCachedData(semester);
        let group = opts?.data !== undefined
            ? (opts.group ?? '')
            : (await this.getSelectedGroup(semester) || data?.detectedGroup || data?.availableGroups[0] || '');

        let slots = this.filterSlotsForGroup(data, group, semester, true);

        if (opts?.data === undefined && slots.length === 0) {
            const fallbackSem: TimetableSemester = semester === 'S1' ? 'S2' : 'S1';
            const fallbackData = await this.getCachedData(fallbackSem);
            const fallbackGroup = await this.getSelectedGroup(fallbackSem)
                || fallbackData?.detectedGroup
                || fallbackData?.availableGroups[0]
                || '';
            const fallbackSlots = this.filterSlotsForGroup(fallbackData, fallbackGroup, fallbackSem, true);
            if (fallbackSlots.length > 0) {
                semester = fallbackSem;
                data = fallbackData;
                group = fallbackGroup;
                slots = fallbackSlots;
            }
        }

        if (slots.length === 0) {
            plugin.updateWidget('Aucun cours à venir', 'Ouvre Moodle OLED pour charger ton EDT', '[]');

            return;
        }

        const dayToNum: Record<string, number> = {
            Lundi: 1,
            Mardi: 2,
            Mercredi: 3,
            Jeudi: 4,
            Vendredi: 5,
            Samedi: 6,
        };
        const dayNames = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

        let ueColors: Record<string, string> = {};
        let typeColors: Record<string, string> = {};
        try {
            ueColors = JSON.parse(localStorage.getItem('oled_ue_colors') || '{}') as Record<string, string>;
        } catch {
            ueColors = {};
        }
        try {
            typeColors = JSON.parse(localStorage.getItem('oled_slot_type_colors') || '{}') as Record<string, string>;
        } catch {
            typeColors = {};
        }

        const primaryCss = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#3b82f6';
        const defaultTypeColor = (type: string): string => {
            switch (type) {
                case 'CS':
                    return '#a855f7';
                case 'TD':
                    return primaryCss;
                case 'TME':
                case 'TP':
                    return '#10b981';
                case 'REM':
                    return '#f43f5e';
                default:
                    return primaryCss;
            }
        };

        const wcfg = CoreOledRuntimePrefs.widgetConfig;
        const resolvedAccent = wcfg.accent && /^#[0-9a-f]{6}$/i.test(wcfg.accent) ? wcfg.accent : primaryCss;
        const configJson = JSON.stringify({
            ...wcfg,
            accent: resolvedAccent,
            appIsDark: document.documentElement.classList.contains('dark'),
        });

        const widgetSlots = slots
            .filter((s) => dayToNum[s.day] !== undefined)
            .map((s) => {
                const ueKey = (s.courseCode || s.title).toUpperCase().trim();
                const color = ueColors[ueKey] || typeColors[s.type] || defaultTypeColor(s.type);

                return {
                    day: dayToNum[s.day],
                    start: s.startMinutes,
                    end: s.endMinutes,
                    startLabel: s.startLabel,
                    endLabel: s.endLabel,
                    title: s.title,
                    room: s.room ? (s.room === 'CF' ? 'Salle : voir Moodle' : s.room) : '',
                    courseId: s.courseId || 0,
                    color,
                };
            });

        if (widgetSlots.length === 0) {
            plugin.updateWidget('Aucun cours à venir', 'Emploi du temps vide', '[]', configJson);

            return;
        }

        const now = new Date();
        const calDow = now.getDay(); // 0=Sun .. 6=Sat
        const todayWeekday = calDow === 0 ? 7 : calDow; // 1=Mon .. 7=Sun
        const nowMins = now.getHours() * 60 + now.getMinutes();

        let title = 'Aucun cours à venir';
        let subtitle = 'Emploi du temps vide';
        for (let offset = 0; offset <= 7; offset++) {
            const targetWeekday = ((todayWeekday - 1 + offset) % 7) + 1;
            const candidates = widgetSlots
                .filter((s) => s.day === targetWeekday && (offset > 0 || s.end > nowMins))
                .sort((a, b) => a.start - b.start);
            if (candidates.length > 0) {
                const best = candidates[0];
                const inProgress = offset === 0 && best.start <= nowMins && best.end > nowMins;
                const prefix = offset === 0
                    ? (inProgress ? 'En cours ·' : "Aujourd'hui")
                    : (offset === 1 ? 'Demain' : dayNames[targetWeekday]);
                title = best.title;
                subtitle = `${prefix} ${best.startLabel}–${best.endLabel}${best.room ? ` · ${best.room}` : ''}`;
                break;
            }
        }

        plugin.updateWidget(title, subtitle, JSON.stringify(widgetSlots), configJson);
    }

    static async getCachedData(semester: TimetableSemester = 'S2'): Promise<TimetableS2Data | null> {
        const raw = await CoreConfig.get<string>(`${CACHE_KEY_PREFIX}${semester}`, '');
        if (!raw) {
            return null;
        }
        try {
            return JSON.parse(raw) as TimetableS2Data;
        } catch {
            return null;
        }
    }

    static async getSelectedGroup(semester: TimetableSemester = 'S2'): Promise<string> {
        return await CoreConfig.get<string>(`${SELECTED_GROUP_KEY_PREFIX}${semester}`, '');
    }

    static async setSelectedGroup(group: string, semester: TimetableSemester = 'S2'): Promise<void> {
        await CoreConfig.set(`${SELECTED_GROUP_KEY_PREFIX}${semester}`, group);
    }

    static async saveData(data: TimetableS2Data, semester: TimetableSemester = 'S2'): Promise<void> {
        await CoreConfig.set(`${CACHE_KEY_PREFIX}${semester}`, JSON.stringify(data));
    }

    static async importLocalPdf(
        file: File,
        semester: TimetableSemester,
        existing: TimetableS2Data | null,
    ): Promise<TimetableS2Data> {
        const buffer = await file.arrayBuffer();
        let s2Courses = existing?.s2Courses || [];
        let enrolledCourseCodes = existing?.enrolledCourseCodes || [];

        // Fetch enrolled Moodle courses if not yet cached so non-enrolled UEs (e.g. OIP) are filtered out.
        if (enrolledCourseCodes.length === 0 || s2Courses.length === 0) {
            try {
                const site = CoreSites.getCurrentSite();
                if (site) {
                    const allCourses = await CoreCourses.getUserCourses(true, site.getId());
                    enrolledCourseCodes = extractCourseCodes(allCourses);
                    if (s2Courses.length === 0) {
                        const filtered = allCourses.filter((c) => isCourseForSemester(c, semester));
                        s2Courses = filtered.map((c) => ({
                            id: c.id,
                            shortname: c.shortname || '',
                            fullname: c.fullname || c.shortname || '',
                            groups: [],
                        }));
                    }
                }
            } catch {
                // Offline import still works with whatever is cached.
            }
        }

        const parsed = await this.parseSorbonneTimetablePdf(buffer, s2Courses);

        const groupSet = new Set<string>(existing?.availableGroups || []);
        parsed.groups.forEach((g) => groupSet.add(g));
        const availableGroups = Array.from(groupSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

        const pdfFilesFound = Array.from(new Set([...(existing?.pdfFilesFound || []), file.name]));

        const result: TimetableS2Data = {
            scannedAt: Date.now(),
            s2Courses,
            enrolledCourseCodes,
            detectedGroup: existing?.detectedGroup || availableGroups[0],
            availableGroups,
            pdfFilesFound,
            manualPdfImported: true,
            folderFound: true,
            slots: parsed.slots,
            error: parsed.slots.length === 0 ? `Aucun créneau détecté dans « ${file.name} ».` : undefined,
        };

        await CoreConfig.set(`${CACHE_KEY_PREFIX}${semester}`, JSON.stringify(result));

        return result;
    }

    static async scanAndBuildTimetable(semester: TimetableSemester = 'S2'): Promise<TimetableS2Data> {
        const previousCache = await this.getCachedData(semester);
        const site = CoreSites.getCurrentSite();
        if (!site) {
            return previousCache || {
                scannedAt: Date.now(),
                s2Courses: [],
                enrolledCourseCodes: [],
                availableGroups: [],
                pdfFilesFound: [],
                folderFound: false,
                slots: [],
                error: 'Non connecté à Moodle.',
            };
        }

        const allCourses = await CoreCourses.getUserCourses(false, site.getId());
        const enrolledCourseCodes = extractCourseCodes(allCourses);
        const s2RawCourses = allCourses.filter((c) => isCourseForSemester(c, semester));

        // 1. Fetch user's Moodle groups for each course in parallel.
        const groupVotes = new Map<string, number>();

        const s2Courses: DetectedS2Course[] = await Promise.all(
            s2RawCourses.map(async (course) => {
                let groupNames: string[] = [];
                try {
                    const groups = await CoreGroups.getUserGroupsInCourse(course.id, site.getId());
                    groupNames = groups.map((g) => g.name).filter(Boolean);
                } catch {
                    // Course may not have groups enabled yet.
                }

                let normalizedGroup: string | undefined;
                for (const g of groupNames) {
                    const norm = extractNormalizedGroup(g);
                    if (norm) {
                        normalizedGroup = norm;
                        groupVotes.set(norm, (groupVotes.get(norm) || 0) + 1);
                    }
                }

                return {
                    id: course.id,
                    shortname: course.shortname || '',
                    fullname: course.fullname || course.shortname || '',
                    groups: groupNames,
                    normalizedGroup,
                };
            }),
        );

        // Also check Cycle d'intégration course groups if no group found yet in S2 UEs.
        const integrationCourse = allCourses.find(isCycleIntegrationCourse);
        if (integrationCourse && groupVotes.size === 0) {
            try {
                const groups = await CoreGroups.getUserGroupsInCourse(integrationCourse.id, site.getId());
                for (const g of groups) {
                    const norm = extractNormalizedGroup(g.name);
                    if (norm) {
                        groupVotes.set(norm, (groupVotes.get(norm) || 0) + 1);
                    }
                }
            } catch {
                // Ignore if no groups.
            }
        }

        let detectedGroup: string | undefined;
        let maxVotes = 0;
        for (const [grp, votes] of groupVotes.entries()) {
            if (votes > maxVotes) {
                maxVotes = votes;
                detectedGroup = grp;
            }
        }

        // 2. Locate "Emploi du temps du semestre 2" folder in "Première année - Cycle d'intégration".
        const pdfUrls: { filename: string; url: string }[] = [];
        let folderFound = false;

        const coursesToSearchForPdf = integrationCourse
            ? [integrationCourse, ...s2RawCourses]
            : s2RawCourses;

        const semNum = semester === 'S1' ? '1' : '2';
        const semTag = semester.toLowerCase();

        for (const course of coursesToSearchForPdf) {
            try {
                const sections = await CoreCourse.getSections(course.id, false, true);
                for (const section of sections) {
                    const sectionNorm = normalizeText(section.name || '');
                    const isPlanningSection =
                        sectionNorm.includes('planning') ||
                        sectionNorm.includes('emploi du temps') ||
                        sectionNorm.includes(`semestre ${semNum}`);

                    const modules = CoreCourse.getSectionsModules([section]);
                    for (const mod of modules) {
                        const modNorm = normalizeText(mod.name || '');
                        const matchesSem =
                            modNorm.includes(`semestre ${semNum}`) ||
                            modNorm.includes(`periode ${semNum}`) ||
                            new RegExp(`\\b${semTag}\\b`).test(modNorm);
                        const isTimetableModule =
                            (modNorm.includes('emploi du temps') || modNorm.includes('planning')) && matchesSem;

                        if (!isTimetableModule && !(isPlanningSection && matchesSem)) {
                            continue;
                        }

                        folderFound = true;
                        for (const content of mod.contents || []) {
                            const fname = content.filename || '';
                            if (content.fileurl && fname.toLowerCase().endsWith('.pdf')) {
                                pdfUrls.push({ filename: fname, url: content.fileurl });
                            }
                        }
                    }
                }
            } catch {
                // Skip unreadable courses.
            }

            if (pdfUrls.length > 0 && integrationCourse && course.id === integrationCourse.id) {
                break;
            }
        }

        // 3. Parse every PDF found locally with pdfjs-dist.
        const allSlots: TimetableSlot[] = [];
        const allGroupsSet = new Set<string>();
        if (detectedGroup) {
            allGroupsSet.add(detectedGroup);
        }

        for (const pdf of pdfUrls) {
            try {
                const fixedUrl = await site.fixPluginfileURL(pdf.url);
                const resp = await fetch(fixedUrl);
                if (!resp.ok) {
                    continue;
                }
                const buffer = await resp.arrayBuffer();
                const parsed = await this.parseSorbonneTimetablePdf(buffer, s2Courses);
                parsed.groups.forEach((g) => allGroupsSet.add(g));
                allSlots.push(...parsed.slots);
            } catch {
                // Skip malformed PDF.
            }
        }

        // Preserve manually imported PDF slots if Moodle scan returned no slots.
        const keepImported = previousCache?.manualPdfImported && previousCache.slots.length > 0 && allSlots.length === 0;
        const finalSlots = keepImported ? previousCache.slots : allSlots;
        const finalPdfFiles = keepImported
            ? Array.from(new Set([...previousCache.pdfFilesFound, ...pdfUrls.map((p) => p.filename)]))
            : pdfUrls.map((p) => p.filename);

        if (keepImported && previousCache.availableGroups) {
            previousCache.availableGroups.forEach((g) => allGroupsSet.add(g));
        }

        const availableGroups = Array.from(allGroupsSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

        const result: TimetableS2Data = {
            scannedAt: Date.now(),
            s2Courses,
            enrolledCourseCodes,
            detectedGroup,
            availableGroups,
            pdfFilesFound: finalPdfFiles,
            manualPdfImported: keepImported || false,
            folderFound: folderFound || Boolean(keepImported),
            slots: finalSlots,
        };

        await CoreConfig.set(`${CACHE_KEY_PREFIX}${semester}`, JSON.stringify(result));

        return result;
    }

    /**
     * Parses a Sorbonne Université 2D timetable PDF (hours on X axis, Days & Groups on Y axis).
     */
    static async parseSorbonneTimetablePdf(
        data: ArrayBuffer,
        s2Courses: DetectedS2Course[],
    ): Promise<{ groups: string[]; slots: TimetableSlot[] }> {
        // Use legacy build with in-memory worker so it runs reliably inside Cordova Android WebView without external files.
        const pdfjs = await import('pdfjs-dist/legacy/build/pdf');
        if (!(globalThis as Record<string, unknown>).pdfjsWorker) {
            const workerModule = await import('pdfjs-dist/legacy/build/pdf.worker.min.js');
            (globalThis as Record<string, unknown>).pdfjsWorker = workerModule?.WorkerMessageHandler
                ? workerModule
                : (workerModule?.default ?? workerModule);
        }
        const getDoc = pdfjs.getDocument as (params: Record<string, unknown>) => ReturnType<typeof pdfjs.getDocument>;
        const loadingTask = getDoc({
            data: new Uint8Array(data),
            disableWorker: true,
            isEvalSupported: false,
            useSystemFonts: true,
        });
        const pdfDoc = await loadingTask.promise;

        const slots: TimetableSlot[] = [];
        const foundGroups = new Set<string>();

        try {
        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
            const page = await pdfDoc.getPage(pageNum);
            const textContent = await page.getTextContent();
            const rects = await this.extractPageRectangles(page, pdfjs.OPS);
            page.cleanup();

            const items: PdfTextItem[] = [];
            for (const raw of textContent.items) {
                if (!('str' in raw) || !raw.str || !raw.str.trim()) {
                    continue;
                }
                const tx = raw.transform;
                items.push({
                    str: raw.str.trim(),
                    x: tx[4],
                    y: tx[5],
                    width: raw.width || 0,
                    height: Math.abs(tx[3]) || 8,
                });
            }

            // 1. Calibrate X axis from hour ticks ("8 30", "9 00", ..., "18" or "8h30").
            const timeTicks: { x: number; minutes: number }[] = [];
            for (const it of items) {
                const m = it.str.match(/^(\d{1,2})\s*(?:h|:|\s)\s*(00|30)$/i) || it.str.match(/^(8|9|1\d)$/);
                if (!m) {
                    continue;
                }
                const h = parseInt(m[1], 10);
                const min = m[2] ? parseInt(m[2], 10) : 0;
                if (h >= 7 && h <= 20) {
                    timeTicks.push({ x: it.x + it.width / 2, minutes: h * 60 + min });
                }
            }

            const xToMinutes = this.buildXToMinutesMapper(timeTicks);
            if (!xToMinutes) {
                continue;
            }

            // 2. Locate day headers (Lundi..Vendredi) sorted top-to-bottom (descending Y in PDF coords).
            const dayHeaders: { day: TimetableDay; y: number }[] = [];
            for (const it of items) {
                const norm = normalizeText(it.str);
                const matchedDay = TIMETABLE_DAYS.find((d) => normalizeText(d) === norm);
                if (matchedDay) {
                    dayHeaders.push({ day: matchedDay, y: it.y });
                }
            }
            dayHeaders.sort((a, b) => b.y - a.y);

            if (dayHeaders.length === 0) {
                continue;
            }

            // 3. Locate group labels on the left column (e.g. MI-1..MI-5).
            const minTimeX = Math.min(...timeTicks.map((t) => t.x));
            const groupRows: { day: TimetableDay; group: string; y: number }[] = [];

            for (const it of items) {
                if (it.x > minTimeX + 10) {
                    continue;
                }
                const normGrp = extractNormalizedGroup(it.str);
                if (!normGrp) {
                    continue;
                }
                const day = this.findDayForY(it.y, dayHeaders);
                if (day) {
                    foundGroups.add(normGrp);
                    groupRows.push({ day, group: normGrp, y: it.y });
                }
            }

            // 4. Merge adjacent text fragments belonging to the same course cell.
            const contentItems = items.filter((it) => {
                if (it.x < minTimeX - 15) {
                    return false;
                }
                const norm = normalizeText(it.str);
                if (TIMETABLE_DAYS.some((d) => normalizeText(d) === norm)) {
                    return false;
                }
                if (/^(\d{1,2})\s*(?:h|:|\s)?\s*(00|30)?$/i.test(it.str)) {
                    return false;
                }
                const day = this.findDayForY(it.y, dayHeaders);

                return !!day && it.y < dayHeaders[0].y;
            });

            const mergedCells = this.mergeTextCells(contentItems, rects);

            for (const cell of mergedCells) {
                const day = this.findDayForY(cell.cy, dayHeaders);
                if (!day) {
                    continue;
                }

                // Skip footer / legend text.
                const normText = normalizeText(cell.text);
                if (
                    normText.includes('consultez le moodle') ||
                    normText.includes('planning periode') ||
                    normText.includes('annee universitaire') ||
                    normText.length < 3
                ) {
                    continue;
                }

                const dayGroupRows = groupRows.filter((r) => r.day === day);
                if (dayGroupRows.length === 0) {
                    continue;
                }

                // Determine start/end time from enclosing rectangle (or fallback to text bounds).
                const x1 = cell.rect ? cell.rect.x1 : cell.x1;
                const x2 = cell.rect ? cell.rect.x2 : cell.x2;
                const rawStart = xToMinutes(x1);
                const rawEnd = xToMinutes(x2);

                // Round to nearest 15 minutes.
                const startMinutes = Math.round(rawStart / 15) * 15;
                let endMinutes = Math.round(rawEnd / 15) * 15;
                if (endMinutes <= startMinutes) {
                    endMinutes = startMinutes + 120;
                }

                const details = parseSlotDetails(cell.text, s2Courses);

                // Determine which groups this cell covers.
                let coveredGroups: string[] = [];
                if (cell.rect) {
                    coveredGroups = dayGroupRows
                        .filter((r) => r.y >= cell.rect!.y1 - 3 && r.y <= cell.rect!.y2 + 3)
                        .map((r) => r.group);
                }

                // CS (Cours magistral) spans all groups in the day block if it didn't match a single row cleanly.
                if (details.type === 'CS' && coveredGroups.length <= 1) {
                    coveredGroups = dayGroupRows.map((r) => r.group);
                }

                if (coveredGroups.length === 0) {
                    // Fallback: closest group row by Y coordinate.
                    let closest = dayGroupRows[0];
                    let minDist = Math.abs(closest.y - cell.cy);
                    for (const row of dayGroupRows) {
                        const dist = Math.abs(row.y - cell.cy);
                        if (dist < minDist) {
                            minDist = dist;
                            closest = row;
                        }
                    }
                    coveredGroups = [closest.group];
                }

                slots.push({
                    day,
                    startMinutes,
                    endMinutes,
                    startLabel: formatMinutes(startMinutes),
                    endLabel: formatMinutes(endMinutes),
                    type: details.type,
                    typeLabel: details.typeLabel,
                    title: details.title,
                    courseCode: details.courseCode,
                    courseId: details.courseId,
                    room: details.room,
                    subGroup: details.subGroup,
                    groups: Array.from(new Set(coveredGroups)),
                    rawText: cell.text,
                });
            }
        }
        } finally {
            await pdfDoc.destroy();
        }

        // Deduplicate & sort by day and start time.
        slots.sort((a, b) => {
            const dayDiff = TIMETABLE_DAYS.indexOf(a.day) - TIMETABLE_DAYS.indexOf(b.day);
            if (dayDiff !== 0) {
                return dayDiff;
            }

            return a.startMinutes - b.startMinutes;
        });

        return {
            groups: Array.from(foundGroups),
            slots,
        };
    }

    protected static buildXToMinutesMapper(
        ticks: { x: number; minutes: number }[],
    ): ((x: number) => number) | null {
        if (ticks.length < 4) {
            return null;
        }

        // Use median X per distinct minute value (top & bottom axes both have ticks).
        const byMin = new Map<number, number[]>();
        for (const t of ticks) {
            const arr = byMin.get(t.minutes) || [];
            arr.push(t.x);
            byMin.set(t.minutes, arr);
        }

        const pts: { x: number; m: number }[] = [];
        for (const [m, xs] of byMin.entries()) {
            xs.sort((a, b) => a - b);
            pts.push({ x: xs[Math.floor(xs.length / 2)], m });
        }

        if (pts.length < 4) {
            return null;
        }

        // Ordinary least squares linear regression: m = slope * x + intercept.
        const n = pts.length;
        const sumX = pts.reduce((acc, p) => acc + p.x, 0);
        const sumM = pts.reduce((acc, p) => acc + p.m, 0);
        const sumXX = pts.reduce((acc, p) => acc + p.x * p.x, 0);
        const sumXM = pts.reduce((acc, p) => acc + p.x * p.m, 0);
        const denom = n * sumXX - sumX * sumX;
        if (Math.abs(denom) < 1e-6) {
            return null;
        }

        const slope = (n * sumXM - sumX * sumM) / denom;
        const intercept = (sumM - slope * sumX) / n;

        return (x: number) => slope * x + intercept;
    }

    protected static findDayForY(
        y: number,
        dayHeaders: { day: TimetableDay; y: number }[],
    ): TimetableDay | undefined {
        // Day header sits ABOVE its rows (higher Y in PDF coordinates).
        for (let i = 0; i < dayHeaders.length; i++) {
            const current = dayHeaders[i];
            const next = dayHeaders[i + 1];
            const upperY = current.y;
            const lowerY = next ? next.y : -Infinity;
            if (y < upperY && y > lowerY) {
                return current.day;
            }
        }

        return undefined;
    }

    protected static async extractPageRectangles(
        page: { getOperatorList: () => Promise<{ fnArray: number[]; argsArray: unknown[][] }> },
        OPS: Record<string, number>,
    ): Promise<PdfRect[]> {
        const rects: PdfRect[] = [];
        try {
            const opList = await page.getOperatorList();
            let ctm = [1, 0, 0, 1, 0, 0];
            const stack: number[][] = [];

            for (let i = 0; i < opList.fnArray.length; i++) {
                const fn = opList.fnArray[i];
                const args = opList.argsArray[i];

                if (fn === OPS.save) {
                    stack.push([...ctm]);
                } else if (fn === OPS.restore) {
                    ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
                } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
                    ctm = multiplyMatrix(ctm, args as number[]);
                } else if (fn === OPS.rectangle && Array.isArray(args) && args.length === 4) {
                    this.pushTransformedRect(rects, ctm, args as number[]);
                } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
                    const ops = args[0] as number[];
                    const coords = args[1] as number[];
                    let idx = 0;
                    for (const subOp of ops) {
                        if (subOp === OPS.moveTo || subOp === OPS.lineTo) {
                            idx += 2;
                        } else if (subOp === OPS.curveTo) {
                            idx += 6;
                        } else if (subOp === OPS.curveTo2 || subOp === OPS.curveTo3) {
                            idx += 4;
                        } else if (subOp === OPS.rectangle) {
                            this.pushTransformedRect(rects, ctm, coords.slice(idx, idx + 4));
                            idx += 4;
                        }
                    }
                }
            }
        } catch {
            // Operator list parsing is best-effort.
        }

        // Filter out tiny lines or full-page backgrounds.
        return rects.filter((r) => {
            const w = r.x2 - r.x1;
            const h = r.y2 - r.y1;

            return w >= 25 && w <= 450 && h >= 8 && h <= 160;
        });
    }

    protected static pushTransformedRect(rects: PdfRect[], ctm: number[], args: number[]): void {
        if (args.length < 4) {
            return;
        }
        const [x, y, w, h] = args;
        const [x1, y1] = transformPoint(ctm, x, y);
        const [x2, y2] = transformPoint(ctm, x + w, y + h);
        rects.push({
            x1: Math.min(x1, x2),
            x2: Math.max(x1, x2),
            y1: Math.min(y1, y2),
            y2: Math.max(y1, y2),
        });
    }

    protected static mergeTextCells(
        items: PdfTextItem[],
        rects: PdfRect[],
    ): { text: string; x1: number; x2: number; cy: number; rect?: PdfRect }[] {
        // Group items by enclosing rectangle when possible, otherwise by horizontal proximity on same line.
        const byRect = new Map<PdfRect, PdfTextItem[]>();
        const unboxed: PdfTextItem[] = [];

        for (const it of items) {
            const cx = it.x + it.width / 2;
            const cy = it.y + it.height / 3;

            let bestRect: PdfRect | undefined;
            let bestArea = Infinity;
            for (const r of rects) {
                if (cx >= r.x1 - 2 && cx <= r.x2 + 2 && cy >= r.y1 - 2 && cy <= r.y2 + 2) {
                    const area = (r.x2 - r.x1) * (r.y2 - r.y1);
                    if (area < bestArea) {
                        bestArea = area;
                        bestRect = r;
                    }
                }
            }

            if (bestRect) {
                const list = byRect.get(bestRect) || [];
                list.push(it);
                byRect.set(bestRect, list);
            } else {
                unboxed.push(it);
            }
        }

        const cells: { text: string; x1: number; x2: number; cy: number; rect?: PdfRect }[] = [];

        for (const [rect, list] of byRect.entries()) {
            list.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? b.y - a.y : a.x - b.x));
            const text = list.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
            if (text) {
                cells.push({
                    text,
                    x1: rect.x1,
                    x2: rect.x2,
                    cy: (rect.y1 + rect.y2) / 2,
                    rect,
                });
            }
        }

        // Fallback grouping for unboxed items on the same line within 20px horizontally.
        unboxed.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? b.y - a.y : a.x - b.x));
        let cur: PdfTextItem[] = [];
        const flushUnboxed = () => {
            if (!cur.length) {
                return;
            }
            const x1 = Math.min(...cur.map((i) => i.x));
            const x2 = Math.max(...cur.map((i) => i.x + i.width));
            const cy = cur.reduce((s, i) => s + i.y, 0) / cur.length;
            const text = cur.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
            if (text) {
                cells.push({ text, x1, x2, cy });
            }
            cur = [];
        };

        for (const it of unboxed) {
            if (!cur.length) {
                cur.push(it);
                continue;
            }
            const prev = cur[cur.length - 1];
            const sameLine = Math.abs(it.y - prev.y) <= 4;
            const closeX = it.x - (prev.x + prev.width) <= 20;
            if (sameLine && closeX) {
                cur.push(it);
            } else {
                flushUnboxed();
                cur.push(it);
            }
        }
        flushUnboxed();

        return cells;
    }

}
