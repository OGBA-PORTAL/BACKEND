/** Pure monitoring policy. The browser detects; the server decides what counts and when to auto-submit. */

/** Decided with the association: the 3rd counted warning submits the exam. */
export const MAX_VIOLATIONS = 3;
/** Two signals this close together (e.g. blur + tab hidden) are one incident. */
export const INCIDENT_WINDOW_MS = 3000;

export const COUNTED_TYPES = [
    'FACE_MISSING',
    'MULTIPLE_FACES',
    'LOOKING_AWAY',
    'TAB_SWITCH',
    'FULLSCREEN_EXIT',
] as const;
export const CAMERA_TYPES = ['CAMERA_OK', 'CAMERA_DENIED', 'CAMERA_UNAVAILABLE'] as const;
export const EVENT_TYPES = [...COUNTED_TYPES, ...CAMERA_TYPES] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export type CameraStatus = 'UNKNOWN' | 'ACTIVE' | 'DENIED' | 'UNAVAILABLE';

export const isCounted = (type: string): boolean => (COUNTED_TYPES as readonly string[]).includes(type);

export const cameraStatusFor = (type: string): CameraStatus | null =>
    type === 'CAMERA_OK'
        ? 'ACTIVE'
        : type === 'CAMERA_DENIED'
          ? 'DENIED'
          : type === 'CAMERA_UNAVAILABLE'
            ? 'UNAVAILABLE'
            : null;

export interface Evaluation {
    counted: boolean;
    violationCount: number;
    remaining: number;
    autoSubmit: boolean;
}

/** What a new event means for the attempt, given its current warning count and when the last warning was counted. */
export function evaluateEvent(
    type: string,
    currentCount: number,
    lastCountedAt: Date | null,
    now: Date = new Date(),
): Evaluation {
    const duplicate = !!lastCountedAt && now.getTime() - lastCountedAt.getTime() < INCIDENT_WINDOW_MS;
    const counted = isCounted(type) && !duplicate;
    const violationCount = currentCount + (counted ? 1 : 0);
    return {
        counted,
        violationCount,
        remaining: Math.max(MAX_VIOLATIONS - violationCount, 0),
        autoSubmit: violationCount >= MAX_VIOLATIONS,
    };
}
