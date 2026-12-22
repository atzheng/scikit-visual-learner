import type { Doc, FromWorker, RunConfig, Site, ToWorker } from '@machines/log';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_RUN_CONFIG } from '../course';
import {
  RuntimeClient,
  decodeCurrentCall,
  docKey,
  planStop,
  statusAfterDone,
  type WorkerLike,
} from './client';
import { elapsedLabel, loadsMatplotlib, progressText, versionsText } from './status';

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  sent: ToWorker[] = [];
  terminated = false;
  postMessage(msg: ToWorker): void {
    this.sent.push(msg);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(msg: FromWorker): void {
    this.onmessage?.({ data: msg });
  }
  get init(): Extract<ToWorker, { type: 'init' }> {
    return this.sent.find((m) => m.type === 'init') as Extract<ToWorker, { type: 'init' }>;
  }
  get runs(): Extract<ToWorker, { type: 'run' }>[] {
    return this.sent.filter((m) => m.type === 'run') as Extract<ToWorker, { type: 'run' }>[];
  }
}

const site: Site = {
  id: 0,
  kind: 'call',
  line: 1,
  col: 0,
  end_line: 1,
  end_col: 5,
  text: 'f()',
  func_text: 'f',
  args: [],
};

interface Rig {
  client: RuntimeClient;
  workers: FakeWorker[];
  states: string[];
  frames: (() => void)[];
  errors: string[];
  readyCount: () => number;
}

function rig(opts: { isolated?: boolean } = {}): Rig {
  const workers: FakeWorker[] = [];
  const states: string[] = [];
  const frames: (() => void)[] = [];
  const errors: string[] = [];
  let ready = 0;
  const client = new RuntimeClient({
    workerUrl: new URL('http://localhost/worker.js'),
    onProgress: () => {},
    onReady: () => void ready++,
    onState: (s) => states.push(s),
    onError: (m, kind) => errors.push(`${kind}:${m}`),
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    schedule: (cb) => {
      frames.push(cb);
      return () => {
        const k = frames.indexOf(cb);
        if (k >= 0) frames.splice(k, 1);
      };
    },
    isolated: opts.isolated ?? true,
  });
  return { client, workers, states, frames, errors, readyCount: () => ready };
}

const cfg = (wall_ms = 30_000): RunConfig => ({ ...DEFAULT_RUN_CONFIG, wall_ms });
const last = <T>(xs: T[]): T => xs[xs.length - 1] as T;
const ready = (w: FakeWorker): void => w.emit({ type: 'ready', versions: { python: '3.14' } });
const batch = (runId: number, extra: Partial<Extract<FromWorker, { type: 'batch' }>> = {}) =>
  ({
    type: 'batch',
    runId,
    events: [],
    open: [],
    values: {},
    bindings: [],
    output: [],
    diagnostics: [],
    ...extra,
  }) satisfies FromWorker;

function startRun(r: Rig, wall = 30_000) {
  const w = last(r.workers);
  ready(w);
  const updates: unknown[] = [];
  const p = r.client.run('x = 1', cfg(wall), (l) => updates.push(l));
  const runId = last(w.runs).runId;
  w.emit({ type: 'started', runId, sites: [site] });
  return { w, p, runId, updates };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('state machine', () => {
  test('loading -> ready -> running -> ready', async () => {
    const r = rig();
    expect(r.client.state).toBe('loading');
    const { w, p, runId } = startRun(r);
    expect(r.client.state).toBe('running');
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    const log = await p;
    expect(log.status).toBe('ok');
    expect(r.client.state).toBe('ready');
    expect(r.states).toEqual(['ready', 'running', 'ready']);
  });

  test('init carries SharedArrayBuffers only when isolated', () => {
    const a = rig({ isolated: true });
    expect(a.workers[0]?.init.interruptBuffer).toBeInstanceOf(SharedArrayBuffer);
    expect(a.workers[0]?.init.currentCall).toBeInstanceOf(SharedArrayBuffer);
    const b = rig({ isolated: false });
    expect(b.workers[0]?.init.interruptBuffer).toBeUndefined();
  });

  test('run before ready is rejected', async () => {
    const r = rig();
    await expect(r.client.run('x', cfg(), () => {})).rejects.toThrow(/loading/);
  });

  test('a second run is rejected while one is running', async () => {
    const r = rig();
    const { w, p, runId } = startRun(r);
    await expect(r.client.run('y', cfg(), () => {})).rejects.toThrow(/running/);
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    await p;
  });

  test('run ids increase and messages for an old run are ignored', async () => {
    const r = rig();
    const first = startRun(r);
    first.w.emit({ type: 'done', runId: first.runId, status: 'ok', error: null });
    await first.p;
    const p2 = r.client.run('y', cfg(), () => {});
    const id2 = last(first.w.runs).runId;
    expect(id2).toBeGreaterThan(first.runId);
    // A late message from run 1, then run 2's own.
    first.w.emit({ type: 'done', runId: first.runId, status: 'error', error: null });
    expect(r.client.state).toBe('running');
    first.w.emit({ type: 'started', runId: id2, sites: [site] });
    first.w.emit({ type: 'done', runId: id2, status: 'ok', error: null });
    expect((await p2).status).toBe('ok');
  });
});

describe('streaming', () => {
  test('onUpdate is throttled to one call per frame, then the final log once', async () => {
    const r = rig();
    const { w, p, runId, updates } = startRun(r);
    w.emit(batch(runId, { output: [{ i: 0, stream: 'stdout', text: 'a' }] }));
    w.emit(batch(runId, { output: [{ i: 0, stream: 'stdout', text: 'b' }] }));
    expect(updates).toHaveLength(0);
    expect(r.frames).toHaveLength(1);
    r.frames.shift()?.();
    expect(updates).toHaveLength(1);
    w.emit(batch(runId));
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    await p;
    expect(updates).toHaveLength(2); // the pending frame was cancelled; final log delivered
    expect(r.frames).toHaveLength(0);
  });
});

describe('stop', () => {
  test('isolated: sets the interrupt flag, and a prompt done keeps the worker', async () => {
    const r = rig();
    const { w, p, runId } = startRun(r);
    r.client.stop();
    const sab = w.init.interruptBuffer as SharedArrayBuffer;
    expect(Atomics.load(new Int32Array(sab), 0)).toBe(2);
    expect(w.terminated).toBe(false);
    vi.advanceTimersByTime(1500);
    w.emit({ type: 'done', runId, status: 'stopped', error: null });
    const log = await p;
    expect(log.status).toBe('stopped');
    vi.advanceTimersByTime(5000);
    expect(w.terminated).toBe(false);
    expect(r.workers).toHaveLength(1);
    expect(r.client.state).toBe('ready');
  });

  test('isolated: no done within 2 s terminates, restarts, and finishes as stopped', async () => {
    const r = rig();
    const { w, p } = startRun(r);
    r.client.stop();
    vi.advanceTimersByTime(1999);
    expect(w.terminated).toBe(false);
    vi.advanceTimersByTime(2);
    expect(w.terminated).toBe(true);
    const log = await p;
    expect(log.status).toBe('stopped');
    expect(r.workers).toHaveLength(2);
    expect(r.client.state).toBe('restarting');
    ready(r.workers[1] as FakeWorker);
    expect(r.client.state).toBe('ready');
  });

  test('kill names the running call from the currentCall buffer', async () => {
    const r = rig();
    const { w, p } = startRun(r);
    new Int32Array(w.init.currentCall as SharedArrayBuffer).set([1, 0]); // i = 0, site 0
    r.client.stop();
    vi.advanceTimersByTime(2001);
    const log = await p;
    expect(log.events).toHaveLength(1);
    expect(log.events[0]).toMatchObject({ i: 0, interrupted: true, name: 'f' });
  });

  test('not isolated: terminates at once', async () => {
    const r = rig({ isolated: false });
    const { w, p } = startRun(r);
    r.client.stop();
    expect(w.terminated).toBe(true);
    expect((await p).status).toBe('stopped');
    expect(r.workers).toHaveLength(2);
  });

  test('stop with no run does nothing', () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    r.client.stop();
    expect(r.workers[0]?.terminated).toBe(false);
  });

  test('a done that arrives after the stop request but is not "stopped" keeps its status', async () => {
    const r = rig();
    const { w, p, runId } = startRun(r);
    r.client.stop();
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    expect((await p).status).toBe('ok');
  });
});

describe('stop before `started`', () => {
  const flag = (w: FakeWorker): number =>
    Atomics.load(new Int32Array(w.init.interruptBuffer as SharedArrayBuffer), 0);
  const begin = (r: Rig) => {
    const w = last(r.workers);
    ready(w);
    const p = r.client.run('import matplotlib', cfg(), () => {});
    return { w, p, runId: last(w.runs).runId };
  };

  test('the interrupt is held until `started`, then applied at once', async () => {
    const r = rig();
    const { w, p, runId } = begin(r);
    r.client.stop();
    expect(flag(w)).toBe(0); // the worker may be inside Pyodide's package installer
    vi.advanceTimersByTime(500);
    expect(flag(w)).toBe(0);
    w.emit({ type: 'started', runId, sites: [site] });
    expect(flag(w)).toBe(2);
    w.emit({ type: 'done', runId, status: 'stopped', error: null });
    expect((await p).status).toBe('stopped');
    expect(w.terminated).toBe(false);
  });

  test('the 2 s terminate timer runs from the stop request, not from `started`', async () => {
    const r = rig();
    const { w, p, runId } = begin(r);
    r.client.stop();
    vi.advanceTimersByTime(1500);
    w.emit({ type: 'started', runId, sites: [site] });
    expect(flag(w)).toBe(2);
    vi.advanceTimersByTime(499);
    expect(w.terminated).toBe(false);
    vi.advanceTimersByTime(2);
    expect(w.terminated).toBe(true);
    expect((await p).status).toBe('stopped');
  });

  test('no `started` within 2 s terminates, never setting the flag', async () => {
    const r = rig();
    const { w, p } = begin(r);
    r.client.stop();
    vi.advanceTimersByTime(2001);
    expect(flag(w)).toBe(0);
    expect(w.terminated).toBe(true);
    expect((await p).status).toBe('stopped');
    expect(r.workers).toHaveLength(2);
  });

  test('a stop before `started` is not applied to the next run', async () => {
    const r = rig();
    const { w, p, runId } = begin(r);
    r.client.stop();
    w.emit({ type: 'started', runId, sites: [site] });
    w.emit({ type: 'done', runId, status: 'stopped', error: null });
    await p;
    w.emit({ type: 'started', runId, sites: [site] }); // stale
    expect(r.client.state).toBe('ready');
  });
});

describe('timeout', () => {
  test('wall clock starts at `started` and interrupts, finishing as timeout', async () => {
    const r = rig();
    const { w, p, runId } = startRun(r, 1000);
    vi.advanceTimersByTime(999);
    expect(Atomics.load(new Int32Array(w.init.interruptBuffer as SharedArrayBuffer), 0)).toBe(0);
    vi.advanceTimersByTime(2);
    expect(Atomics.load(new Int32Array(w.init.interruptBuffer as SharedArrayBuffer), 0)).toBe(2);
    w.emit({ type: 'done', runId, status: 'stopped', error: null });
    expect((await p).status).toBe('timeout');
  });

  test('a worker that ignores the interrupt is terminated 2 s later, as timeout', async () => {
    const r = rig();
    const { w, p } = startRun(r, 1000);
    vi.advanceTimersByTime(1001 + 2001);
    expect(w.terminated).toBe(true);
    expect((await p).status).toBe('timeout');
    expect(r.workers).toHaveLength(2);
  });

  test('a run that finishes in time never times out', async () => {
    const r = rig();
    const { w, p, runId } = startRun(r, 1000);
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    await p;
    vi.advanceTimersByTime(10_000);
    expect(w.terminated).toBe(false);
  });

  test('a run that never reaches `started` is bounded by the start grace', async () => {
    const r = rig();
    const w = r.workers[0] as FakeWorker;
    ready(w);
    const p = r.client.run('x', cfg(1000), () => {});
    vi.advanceTimersByTime(1000 + 15_000 + 2001 + 1);
    expect(w.terminated).toBe(true);
    expect((await p).status).toBe('timeout');
  });
});

describe('restart and crashes', () => {
  test('restart terminates, spawns and resolves on ready', async () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    const p = r.client.restart();
    expect(r.workers[0]?.terminated).toBe(true);
    expect(r.client.state).toBe('restarting');
    ready(r.workers[1] as FakeWorker);
    await p;
    expect(r.client.state).toBe('ready');
    expect(r.readyCount()).toBe(2);
  });

  test('restart during a run finishes the run as stopped', async () => {
    const r = rig();
    const { p } = startRun(r);
    const rp = r.client.restart();
    expect((await p).status).toBe('stopped');
    ready(r.workers[1] as FakeWorker);
    await rp;
  });

  test('messages from the old worker after a restart are ignored', () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    void r.client.restart();
    ready(r.workers[0] as FakeWorker);
    expect(r.client.state).toBe('restarting');
  });

  test('a crash mid-run finishes with status error and respawns', async () => {
    const r = rig();
    const { w, p } = startRun(r);
    w.onerror?.({ message: 'boom' });
    const log = await p;
    expect(log.status).toBe('error');
    expect(log.error?.message).toBe('boom');
    expect(r.errors).toEqual(['crash:boom']);
    expect(r.workers).toHaveLength(2);
    expect(r.client.state).toBe('restarting');
  });

  test('a crash while idle reports it (prefix stripped) and respawns', () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    r.workers[0]?.onerror?.({ message: 'Uncaught Error: Python crashed' });
    expect(r.errors).toEqual(['crash:Python crashed']);
    expect(r.workers).toHaveLength(2);
    expect(r.client.state).toBe('restarting');
  });

  test('a crash while loading reports the error and does not loop; restart retries', async () => {
    const r = rig();
    (r.workers[0] as FakeWorker).onerror?.({ message: 'no wasm' });
    expect(r.errors).toEqual(['load:no wasm']);
    expect(r.workers).toHaveLength(1);
    expect(r.client.state).toBe('loading');
    const p = r.client.restart();
    expect(r.workers).toHaveLength(2);
    ready(r.workers[1] as FakeWorker);
    await p;
    expect(r.client.state).toBe('ready');
  });
});

describe('writeFile', () => {
  test('resolves with the row count from fileWritten', async () => {
    const r = rig();
    const w = r.workers[0] as FakeWorker;
    ready(w);
    const p = r.client.writeFile('a.csv', new ArrayBuffer(4));
    expect(last(w.sent)).toMatchObject({ type: 'file', name: 'a.csv' });
    w.emit({ type: 'fileWritten', name: 'a.csv', rows: 3 });
    await expect(p).resolves.toEqual({ rows: 3 });
  });

  test('rejects when the worker is restarted first', async () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    const p = r.client.writeFile('a.csv', new ArrayBuffer(4));
    void r.client.restart();
    await expect(p).rejects.toThrow(/restarted/);
  });
});

describe('docs', () => {
  const doc = (qualname: string): Doc => ({
    qualname,
    kind: 'function',
    signature: null,
    summary: 'S',
    description: '',
    sections: [],
    url: null,
    source: 'plain',
  });
  const docRequests = (w: FakeWorker) =>
    w.sent.filter((m) => m.type === 'docs') as Extract<ToWorker, { type: 'docs' }>[];

  test('round trip, cached per target, in-flight requests shared', async () => {
    const r = rig();
    const w = r.workers[0] as FakeWorker;
    ready(w);
    const t = { module: 'numpy', name: 'mean' };
    const a = r.client.docs(t);
    const b = r.client.docs({ ...t });
    expect(docRequests(w)).toHaveLength(1);
    const req = docRequests(w)[0] as Extract<ToWorker, { type: 'docs' }>;
    expect(req.target).toEqual(t);
    w.emit({ type: 'docs', reqId: req.reqId, doc: doc('numpy.mean') });
    await expect(a).resolves.toMatchObject({ qualname: 'numpy.mean' });
    await expect(b).resolves.toMatchObject({ qualname: 'numpy.mean' });
    await r.client.docs(t);
    expect(docRequests(w)).toHaveLength(1); // cache hit
    void r.client.docs({ module: 'numpy', name: 'sum' });
    expect(docRequests(w)).toHaveLength(2);
  });

  test('"no documentation" is asked again: a later run may have loaded the module', async () => {
    const r = rig();
    const w = r.workers[0] as FakeWorker;
    ready(w);
    const t = { module: null, name: 'sklearn.svm' };
    const a = r.client.docs(t);
    w.emit({
      type: 'docs',
      reqId: docRequests(w)[0]?.reqId ?? 0,
      doc: { ...doc('sklearn.svm'), source: 'none' },
    });
    await a;
    void r.client.docs(t);
    expect(docRequests(w)).toHaveLength(2);
  });

  test('"unloaded" holds only until a program starts in the worker (svl-wh1)', async () => {
    const r = rig();
    const t = { module: 'sklearn.cluster', name: 'KMeans' };
    const ask = (w: FakeWorker) => {
      const p = r.client.docs(t);
      const reqId = docRequests(w).at(-1)?.reqId ?? 0;
      w.emit({
        type: 'docs',
        reqId,
        doc: { ...doc('sklearn.cluster.KMeans'), source: 'none', unloaded: true },
      });
      return p;
    };
    ready(r.workers[0] as FakeWorker);
    expect((await ask(r.workers[0] as FakeWorker)).unloaded).toBe(true);
    void r.client.run('x', DEFAULT_RUN_CONFIG, () => {});
    const w0 = r.workers[0] as FakeWorker;
    const runId = w0.runs[0]?.runId ?? 0;
    // a syntax error, or a Stop while packages load: `started` with no sites, and nothing ran
    w0.emit({ type: 'started', runId, sites: [] });
    w0.emit({ type: 'done', runId, status: 'error', error: null });
    expect((await ask(w0)).unloaded).toBe(true);
    void r.client.run('x', DEFAULT_RUN_CONFIG, () => {});
    const second = w0.runs[1]?.runId ?? 0;
    w0.emit({ type: 'started', runId: second, sites: [site] });
    w0.emit({ type: 'done', runId: second, status: 'ok', error: null });
    expect((await ask(w0)).unloaded).toBeUndefined();
    // a new worker has run nothing
    void r.client.restart();
    const w1 = r.workers[1] as FakeWorker;
    ready(w1);
    expect((await ask(w1)).unloaded).toBe(true);
  });

  test('after a failed load, a request is rejected and not left waiting (svl-wh1)', async () => {
    const r = rig();
    const waiting = r.client.docs({ module: 'numpy', name: 'a' });
    r.workers[0]?.onerror?.({ message: 'no wasm' });
    await expect(waiting).rejects.toThrow(/no wasm/);
    await expect(r.client.docs({ module: 'numpy', name: 'b' })).rejects.toThrow(
      /failed to load: no wasm/,
    );
    // a retry asks the new worker again
    void r.client.restart();
    void r.client.docs({ module: 'numpy', name: 'b' });
    expect(docRequests(r.workers[1] as FakeWorker)).toHaveLength(1);
  });

  test('a request waiting when the worker crashes is rejected', async () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    const waiting = r.client.docs({ module: 'numpy', name: 'a' });
    r.workers[0]?.onerror?.({ message: 'boom' });
    await expect(waiting).rejects.toThrow(/boom/);
  });

  test('a student definition is keyed by its line too', () => {
    const t = { module: '__main__', name: 'f', source: 'a' };
    expect(docKey({ ...t, line: 1 })).not.toBe(docKey({ ...t, line: 4 }));
  });

  test('answers match requests by id', async () => {
    const r = rig();
    const w = r.workers[0] as FakeWorker;
    ready(w);
    const a = r.client.docs({ module: 'numpy', name: 'a' });
    const b = r.client.docs({ module: 'numpy', name: 'b' });
    const ra = docRequests(w)[0] as { reqId: number };
    const rb = docRequests(w)[1] as { reqId: number };
    w.emit({ type: 'docs', reqId: rb.reqId, doc: doc('b') });
    w.emit({ type: 'docs', reqId: ra.reqId, doc: doc('a') });
    expect((await a).qualname).toBe('a');
    expect((await b).qualname).toBe('b');
  });

  test('works while idle and does not disturb a run', async () => {
    const r = rig();
    const { w, p, runId, updates } = startRun(r);
    const d = r.client.docs({ module: 'numpy', name: 'mean' });
    w.emit({ type: 'docs', reqId: docRequests(w)[0]?.reqId ?? 0, doc: doc('numpy.mean') });
    await d;
    expect(r.client.state).toBe('running');
    w.emit({ type: 'done', runId, status: 'ok', error: null });
    await p;
    expect(updates.length).toBeGreaterThan(0);
  });

  test('student targets are keyed by program text; library targets are not', () => {
    const t = { module: '__main__', name: 'f' };
    expect(docKey({ ...t, source: 'a' })).not.toBe(docKey({ ...t, source: 'b' }));
    const lib = { module: 'numpy', name: 'mean' };
    expect(docKey({ ...lib, source: 'a' })).toBe(docKey({ ...lib, source: 'b' }));
  });

  test('an attribute target is not the method of the same name', () => {
    const m = { module: 'sklearn.linear_model', name: 'Ridge.fit' };
    expect(docKey({ ...m, attr: true })).not.toBe(docKey(m));
  });

  test('rejects when the worker restarts, and the next ask retries', async () => {
    const r = rig();
    ready(r.workers[0] as FakeWorker);
    const p = r.client.docs({ module: 'numpy', name: 'mean' });
    void r.client.restart();
    await expect(p).rejects.toThrow(/restarted/);
    const w2 = r.workers[1] as FakeWorker;
    ready(w2);
    void r.client.docs({ module: 'numpy', name: 'mean' });
    expect(docRequests(w2)).toHaveLength(1);
  });
});

describe('pure helpers', () => {
  test('planStop', () => {
    expect(planStop(true)).toBe('interrupt');
    expect(planStop(false)).toBe('terminate');
  });
  test('statusAfterDone only replaces stopped', () => {
    expect(statusAfterDone('stopped', 'timeout')).toBe('timeout');
    expect(statusAfterDone('stopped', 'stopped')).toBe('stopped');
    expect(statusAfterDone('ok', 'timeout')).toBeUndefined();
    expect(statusAfterDone('stopped', undefined)).toBeUndefined();
  });
  test('decodeCurrentCall', () => {
    expect(decodeCurrentCall(undefined)).toBeNull();
    expect(decodeCurrentCall(new Int32Array([0, 5]))).toBeNull();
    expect(decodeCurrentCall(new Int32Array([4, 2]))).toEqual({ i: 3, site: 2 });
  });
  test('status text', () => {
    expect(progressText({ type: 'progress', phase: 'packages', done: 2, total: 5 })).toContain(
      '(2/5)',
    );
    expect(versionsText({ python: '3.14.0', numpy: '2.0', pandas: '3.0', sklearn: '1.8' })).toBe(
      'Python 3.14.0 · numpy 2.0 · pandas 3.0 · scikit-learn 1.8',
    );
    expect(progressText({ type: 'progress', phase: 'matplotlib', done: 0, total: 1 })).toBe(
      'Loading matplotlib…',
    );
    expect(progressText({ type: 'progress', phase: 'matplotlib', done: 1, total: 1 })).toBe(
      'Running…',
    );
    expect(loadsMatplotlib('Loading numpy, matplotlib, pytz')).toBe(true);
    expect(loadsMatplotlib('Loading numpy, pandas')).toBe(false);
    expect(loadsMatplotlib('Loaded matplotlib')).toBe(false);
    expect(elapsedLabel(1999)).toBeNull();
    expect(elapsedLabel(3400)).toBe('3 s');
  });
});
