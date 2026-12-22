import {
  buildGraph,
  type CallNode,
  type EventLog,
  type GraphModel,
  type InstanceNode,
} from '@machines/log';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { siteAt, siteRange } from '../editor/spans';
import {
  clampStep,
  endCue,
  hasLaterOutput,
  eventSiteId,
  nextStep,
  nodeForSite,
  stepAtEvent,
  stepForKey,
  stepForNode,
} from './steps';

const exec = (i: number) => ({
  i,
  ret: i,
  inputs: {},
  outputs: {},
  count: 1,
  owner: null,
  error: null,
  interrupted: false,
});
const call = (id: string, ...is: number[]): CallNode => ({
  id,
  kind: 'call',
  parent: null,
  order: 0,
  mergeKey: id,
  name: id,
  module: null,
  executions: is.map(exec),
  inPorts: [],
  outPorts: [],
  student: false,
});
const inst: InstanceNode = {
  id: 'm',
  kind: 'instance',
  parent: null,
  order: 1,
  className: 'M',
  varName: 'm',
  createdAt: 3,
  createdBy: null,
  params: [],
  versions: [{ i: 5, token: 'v1.1', kind: 'mutate' }],
};
// events 0..5; the steps are events 0, 2, 3, 5 (events 1 and 4 are not drawn)
const model: GraphModel = {
  nodes: [call('a', 0, 2), call('b', 3), inst],
  edges: [],
  steps: [0, 2, 3, 5],
};
const log = {
  events: [0, 1, 2, 3, 4, 5].map((i) => ({ i, site: 10 + i })),
} as unknown as EventLog;

describe('stepForKey', () => {
  test('arrows, home, end, paging, clamped', () => {
    expect(stepForKey({ key: 'ArrowRight' }, 2, 4)).toBe(3);
    expect(stepForKey({ key: 'ArrowRight' }, 4, 4)).toBe(4);
    expect(stepForKey({ key: 'ArrowLeft' }, 0, 4)).toBe(0);
    expect(stepForKey({ key: 'Home' }, 3, 4)).toBe(0);
    expect(stepForKey({ key: 'End' }, 1, 4)).toBe(4);
    expect(stepForKey({ key: 'PageDown' }, 1, 40)).toBe(11);
    expect(stepForKey({ key: 'PageUp' }, 3, 40)).toBe(0);
  });
  test('up/down only in vertical mode; modifiers and other keys ignored', () => {
    expect(stepForKey({ key: 'ArrowUp' }, 1, 4)).toBeNull();
    expect(stepForKey({ key: 'ArrowUp' }, 1, 4, { vertical: true })).toBe(2);
    expect(stepForKey({ key: 'ArrowDown' }, 1, 4, { vertical: true })).toBe(0);
    expect(stepForKey({ key: 'ArrowRight', shiftKey: true }, 1, 4)).toBeNull();
    expect(stepForKey({ key: 'ArrowRight', ctrlKey: true }, 1, 4)).toBeNull();
    expect(stepForKey({ key: 'a' }, 1, 4)).toBeNull();
  });
});

describe('step following', () => {
  test('clampStep', () => {
    expect(clampStep(-3, 4)).toBe(0);
    expect(clampStep(9, 4)).toBe(4);
    expect(clampStep(NaN, 4)).toBe(0);
  });
  test('a new run starts at step 1 and stays there as steps stream in; Back to 0 is kept', () => {
    expect(nextStep(0, 0, 0)).toBe(0); // nothing yet
    expect(nextStep(0, 0, 3)).toBe(1); // the first steps arrive
    expect(nextStep(1, 3, 9)).toBe(1); // more arrive: no jump to the end
    expect(nextStep(5, 5, 8)).toBe(5); // even a student at the end stays
    expect(nextStep(0, 3, 9)).toBe(0); // the student went back to "Before the program runs"
    expect(nextStep(7, 9, 3)).toBe(3);
  });
});

describe('event, node and site lookups', () => {
  test('stepAtEvent counts steps at or before the event', () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => stepAtEvent(model, i))).toEqual([1, 1, 2, 3, 3, 4]);
  });
  test('stepForNode: latest execution up to the current step, else the earliest later one', () => {
    expect(stepForNode(model, 'a', 4)).toBe(2);
    expect(stepForNode(model, 'a', 1)).toBe(1);
    expect(stepForNode(model, 'b', 1)).toBe(3);
    expect(stepForNode(model, 'm', 4)).toBe(4); // version at event 5
    expect(stepForNode(model, 'm', 3)).toBe(3); // creation (event 3)
    expect(stepForNode(model, 'nope', 3)).toBeNull();
  });
  test('eventSiteId and nodeForSite', () => {
    expect(eventSiteId(log, 3)).toBe(13);
    expect(eventSiteId(log, 99)).toBeNull();
    expect(nodeForSite(model, log, 12)).toBe('a');
    expect(nodeForSite(model, log, 13)).toBe('b'); // call box wins over the instance created at event 3
    expect(nodeForSite(model, log, 15)).toBeNull();
    expect(nodeForSite(model, log, 11)).toBeNull();
  });
  test('endCue words each status and is null for ok, running and empty runs', () => {
    expect(endCue('error', false, 7)).toBe('ends in an error at step 7');
    expect(endCue('stopped', false, 3)).toBe('stopped at step 3');
    expect(endCue('timeout', false, 3)).toBe('hit the time limit at step 3');
    expect(endCue('limit', false, 9)).toBe('stopped recording at step 9 (limit)');
    expect(endCue('ok', false, 7)).toBeNull();
    expect(endCue('error', true, 7)).toBeNull();
    expect(endCue('error', false, 0)).toBeNull();
  });
  test('hasLaterOutput appears while output is cut and goes away at the end', () => {
    expect(hasLaterOutput(1, 2)).toBe(true);
    expect(hasLaterOutput(2, 2)).toBe(false);
    expect(hasLaterOutput(0, 0)).toBe(false);
  });
});

describe('the box under the editor cursor', () => {
  // the starter program as recorded
  const nb = JSON.parse(
    readFileSync(new URL('../../../../fixtures/logs/notebook.json', import.meta.url), 'utf8'),
  ) as EventLog;
  const graph = buildGraph(nb, { expanded: new Set() });
  const source = readFileSync(
    new URL('../../../../fixtures/programs/notebook.py', import.meta.url),
    'utf8',
  );
  /** What is marked with the cursor just inside the first `needle` (plus `skip` characters). */
  const at = (needle: string, skip = 0, step?: number): string | null => {
    const offset = source.indexOf(needle) + skip + 1;
    const site = siteAt(nb.sites, offset, source);
    if (!site) return null;
    const id = nodeForSite(graph, nb, site.id, {
      cursor: { source, offset },
      ...(step === undefined ? {} : { step }),
    });
    const n = graph.nodes.find((x) => x.id === id);
    return !n ? null : n.kind === 'expr' ? `expr ${n.text}` : 'name' in n ? n.name : n.kind;
  };
  /** The step of the first execution of the box with this name or text. */
  const stepOf = (name: string): number => {
    for (const n of graph.nodes) {
      if (!('executions' in n)) continue;
      if (!(('name' in n && n.name === name) || ('text' in n && n.text === name))) continue;
      return graph.steps.indexOf(n.executions[0]!.i) + 1;
    }
    throw new Error(name);
  };

  test('a subscript argument shares the call site: the call, unless the cursor is in it', () => {
    expect(siteRange(source, nb.sites[0]!)).not.toBeNull();
    expect(at('enc.fit(', 4)).toBe('OneHotEncoder.fit');
    expect(at('X_train[["neighbourhood"]]', 2)).toBe('expr X_train[["neighbourhood"]]');
    expect(at('enc.transform(', 4)).toBe('OneHotEncoder.transform');
  });

  test('while the argument is worked out, the call it is for; before the line, nothing', () => {
    const arg = stepOf('X_train[["neighbourhood"]]');
    expect(at('enc.fit(', 4, arg)).toBe('OneHotEncoder.fit');
    expect(at('enc.fit(', 4, arg + 1)).toBe('OneHotEncoder.fit');
    expect(at('enc.fit(', 4, arg - 1)).toBeNull();
    expect(at('enc.fit(', 4, 0)).toBeNull();
    expect(at('X_train[["neighbourhood"]]', 2, graph.steps.length)).toBe(
      'expr X_train[["neighbourhood"]]',
    );
  });

  test('a line that is only an expression marks its box, anywhere on the line', () => {
    expect(at('y = df["price"]', 0)).toBe('expr df["price"]');
    expect(at('df["price"]', 3)).toBe('expr df["price"]');
    expect(at('df["price"]', 3, stepOf('df["price"]'))).toBe('expr df["price"]');
    expect(at('df["price"]', 3, 1)).toBeNull();
  });

  test('a call site with several boxes marks the one of the current step', () => {
    // for m in [a, b]: m.fit(X, y)  -> events 1 (a) and 2 (b) at one site, 3 elsewhere
    const loop: GraphModel = {
      nodes: [call('a', 1), call('b', 2)],
      edges: [],
      steps: [0, 1, 2, 3],
    };
    const log = {
      events: [0, 1, 2, 3].map((i) => ({ i, site: i === 1 || i === 2 ? 5 : 6 })),
      sites: [],
    } as unknown as EventLog;
    const mark = (step: number) => nodeForSite(loop, log, 5, { step });
    expect([1, 2, 3, 4].map(mark)).toEqual([null, 'a', 'b', 'b']);
  });
});
