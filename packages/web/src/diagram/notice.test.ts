import type { EventLog, GraphModel } from '@machines/log';
import { describe, expect, test } from 'vitest';
import { diagramNotice, nothingToDraw } from './notice';

const empty: GraphModel = { nodes: [], edges: [], steps: [] };
const full = { ...empty, nodes: [{ id: 'n' }] } as unknown as GraphModel;

/** The state while a layout is held back: `mounted` is what has been laid out, `model` what the run made. */
const notice = (
  running: boolean,
  mounted: GraphModel | null,
  model: GraphModel | null,
  failed = false,
) =>
  diagramNotice({
    running,
    mounted: mounted !== null,
    visible: mounted !== null && mounted.nodes.length > 0,
    failed,
    model,
    nothing: model !== null && model.nodes.length === 0,
  });

/** A log that only binds module names: `[event, name, token]`; a token not starting with `s` is an object. */
const bound = (...bindings: [number, string, string][]): EventLog =>
  ({
    sites: [],
    events: [],
    values: {},
    scopes: [{ id: 0, bindings }],
  }) as unknown as EventLog;

describe('diagramNotice', () => {
  test('never "nothing to draw" while the run goes, even with an empty drawing', () => {
    expect(notice(true, null, null)).toBe('waiting');
    expect(notice(true, null, empty)).toBe('waiting');
    expect(notice(true, empty, empty)).toBeNull();
    expect(notice(true, full, full)).toBeNull();
  });

  test('finished, the layout of the new model still pending: "drawing" until something shows', () => {
    expect(notice(false, null, full)).toBe('drawing');
    expect(notice(false, empty, full)).toBe('drawing'); // the drawing is still the early, empty one
    expect(notice(false, full, full)).toBeNull();
    expect(notice(false, null, full, true)).toBeNull(); // the error banner speaks
  });

  test('finished with nothing to draw, and before any run', () => {
    expect(notice(false, null, empty)).toBe('nothing');
    expect(notice(false, empty, empty)).toBe('nothing');
    expect(notice(false, null, null)).toBe('before');
  });
});

describe('nothingToDraw', () => {
  test('a value still bound at the end of a run without steps is a card', () => {
    expect(nothingToDraw(empty, bound([0, 'x', 's1']))).toBe(false);
  });

  test('cards no longer bound at the end of a run without steps are not', () => {
    // n = 1; while n < 3: n = n + 1; n = []
    const loop = bound([0, 'n', 's1'], [0, 'n', 's2'], [0, 'n', 's3'], [0, 'n', 'o1']);
    expect(nothingToDraw(empty, loop)).toBe(true);
    // x = 5; x = [1] (and x = {}, x = lambda: 0, x = open: an object or an untracked value)
    expect(nothingToDraw(empty, bound([0, 'x', 's1'], [0, 'x', 'o1']))).toBe(true);
    expect(nothingToDraw(empty, bound([0, 'x', 's1'], [0, 'x', '']))).toBe(true);
  });

  test('a card that only a middle step shows keeps the message away', () => {
    const stepped = { ...full, steps: [1, 2, 3] };
    expect(nothingToDraw(stepped, bound([1, 'x', 's1'], [2, 'x', 'o1']))).toBe(false);
  });
});
