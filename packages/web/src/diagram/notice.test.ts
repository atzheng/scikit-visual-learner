import type { GraphModel } from '@machines/log';
import { describe, expect, test } from 'vitest';
import { diagramNotice } from './notice';

const empty: GraphModel = { nodes: [], edges: [], steps: [] };
const full = { ...empty, nodes: [{ id: 'n' }] } as unknown as GraphModel;

/** The state while a layout is held back: `drawn` is what has been laid out, `model` what the run made. */
const notice = (running: boolean, drawn: boolean, model: GraphModel | null) =>
  diagramNotice({ running, drawn, model, nothing: model !== null && model.nodes.length === 0 });

describe('diagramNotice', () => {
  test('never "nothing to draw" while the run goes, even with an empty drawing', () => {
    expect(notice(true, false, null)).toBe('waiting');
    expect(notice(true, false, empty)).toBe('waiting');
    expect(notice(true, true, empty)).toBeNull();
    expect(notice(true, true, full)).toBeNull();
  });

  test('finished, the layout of the new model still pending: no message', () => {
    expect(notice(false, true, full)).toBeNull(); // the drawing is still the early, empty one
    expect(notice(false, false, full)).toBeNull(); // not "Run your code" either
  });

  test('finished with nothing to draw, and before any run', () => {
    expect(notice(false, false, empty)).toBe('nothing');
    expect(notice(false, true, empty)).toBe('nothing');
    expect(notice(false, false, null)).toBe('before');
  });
});
