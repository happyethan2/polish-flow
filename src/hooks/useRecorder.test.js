import { describe, it, expect } from 'vitest';
import { levelFromSamples } from './useRecorder';

const tone = (rmsDb) => new Float32Array(1024).fill(10 ** (rmsDb / 20)); // constant signal: RMS = amplitude

describe('levelFromSamples', () => {
    it('maps silence to 0 and loud speech to 1', () => {
        expect(levelFromSamples(new Float32Array(1024))).toBe(0);
        expect(levelFromSamples(tone(-60))).toBe(0); // below the -55 dB floor
        expect(levelFromSamples(tone(-10))).toBe(1); // above the -15 dB ceiling
    });

    it('is linear in dB between floor and ceiling', () => {
        expect(levelFromSamples(tone(-35))).toBeCloseTo(0.5, 5);
        expect(levelFromSamples(tone(-25))).toBeCloseTo(0.75, 5);
    });
});
