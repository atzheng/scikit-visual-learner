import { describe, expect, test } from 'vitest';
import { clampTo, colRange, SPLITTER_PX } from './columns';

const px = (width: number, cols: number) =>
  (clampTo(cols, colRange(width)) / 100) * (width - SPLITTER_PX);

describe('code column limits', () => {
  test('at least 360 px at tablet widths, whatever the chosen share', () => {
    for (const w of [768, 1024]) {
      expect(px(w, 35)).toBeCloseTo(360);
      expect(px(w, 20)).toBeCloseTo(360);
      expect(w - SPLITTER_PX - px(w, 80)).toBeGreaterThanOrEqual(279.9);
    }
  });

  test('a wide window keeps the 35% start and the 20 to 80 range', () => {
    expect(clampTo(35, colRange(1440))).toBe(35);
    expect(colRange(2000)).toEqual({ min: 20, max: 80 });
  });

  test('the narrowest page (640 px) splits the loss', () => {
    expect(px(640, 35)).toBeCloseTo(317);
    expect(colRange(640).max).toBeGreaterThanOrEqual(colRange(640).min);
  });
});
