import { describe, expect, it } from 'vitest';
import { cameraStatusFor, evaluateEvent, isCounted, MAX_VIOLATIONS } from '../../src/domain/proctoring.js';

const t0 = new Date('2026-12-10T10:00:00Z');
const later = (s: number) => new Date(t0.getTime() + s * 1000);

describe('evaluateEvent', () => {
    it('counts a violation and reports what is left', () => {
        expect(evaluateEvent('TAB_SWITCH', 0, null, t0)).toEqual({
            counted: true,
            violationCount: 1,
            remaining: 2,
            autoSubmit: false,
        });
    });
    it('auto-submits on the 3rd counted warning', () => {
        expect(MAX_VIOLATIONS).toBe(3);
        expect(evaluateEvent('FACE_MISSING', 2, later(-60), t0)).toMatchObject({
            violationCount: 3,
            remaining: 0,
            autoSubmit: true,
        });
    });
    it('treats signals within seconds of each other as one incident', () => {
        expect(evaluateEvent('FULLSCREEN_EXIT', 1, later(-1), t0)).toMatchObject({
            counted: false,
            violationCount: 1,
            autoSubmit: false,
        });
        expect(evaluateEvent('TAB_SWITCH', 1, later(-4), t0).counted).toBe(true);
    });
    it('never counts camera status events', () => {
        expect(evaluateEvent('CAMERA_DENIED', 0, null, t0)).toMatchObject({ counted: false, violationCount: 0 });
        expect(evaluateEvent('CAMERA_OK', 2, null, t0).autoSubmit).toBe(false);
    });
    it('knows which types are warnings and which map to a camera status', () => {
        expect(isCounted('LOOKING_AWAY')).toBe(true);
        expect(isCounted('CAMERA_OK')).toBe(false);
        expect(cameraStatusFor('CAMERA_UNAVAILABLE')).toBe('UNAVAILABLE');
        expect(cameraStatusFor('TAB_SWITCH')).toBeNull();
    });
});
