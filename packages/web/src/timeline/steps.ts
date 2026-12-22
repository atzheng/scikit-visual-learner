/** Pure step logic: keyboard stepping, event/site/node lookups. No React, no DOM. */
import type { EventLog, GraphModel, RunStatus } from '@machines/log';
import { siteRange } from '../editor/spans';

export function clampStep(step: number, max: number): number {
  return Math.min(Math.max(0, Math.trunc(step) || 0), Math.max(0, max));
}

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

/**
 * The step a key moves to, or null when the key is not a stepping key. Left/Right step by one, Home/End
 * jump to the ends, PageUp/PageDown move by ten. `vertical` also accepts Up/Down (the slider's own keys).
 */
export function stepForKey(
  k: KeyLike,
  step: number,
  max: number,
  opts: { vertical?: boolean; rail?: boolean } = {},
): number | null {
  if (k.ctrlKey || k.metaKey || k.altKey) return null;
  let next: number;
  switch (k.key) {
    case 'ArrowLeft':
      if (k.shiftKey) return null;
      next = step - 1;
      break;
    case 'ArrowRight':
      if (k.shiftKey) return null;
      next = step + 1;
      break;
    case 'ArrowUp':
      // The rail runs top to bottom in time: Up is earlier. The slider's own Up is later.
      if (opts.rail) next = step - 1;
      else if (opts.vertical) next = step + 1;
      else return null;
      break;
    case 'ArrowDown':
      if (opts.rail) next = step + 1;
      else if (opts.vertical) next = step - 1;
      else return null;
      break;
    case 'j':
      if (k.shiftKey) return null;
      next = step + 1;
      break;
    case 'k':
      if (k.shiftKey) return null;
      next = step - 1;
      break;
    case 'PageUp':
      next = step - 10;
      break;
    case 'PageDown':
      next = step + 10;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = max;
      break;
    default:
      return null;
  }
  return clampStep(next, max);
}

/**
 * Where the slider goes when a streamed update arrives. A new run starts at its first step (step 1, the first
 * line) as soon as one exists, and stays at the student's step from then on: streaming never carries the slider
 * to the end. Step 0 stays reachable with Back and is kept if the student goes back to it.
 */
export function nextStep(prevStep: number, prevMax: number, newMax: number): number {
  if (prevMax === 0 && newMax > 0) return 1;
  return clampStep(prevStep, newMax);
}

/** Number of steps whose event index is <= i: the step at which event i is current (0 before any step). */
export function stepAtEvent(model: GraphModel, i: number): number {
  let lo = 0;
  let hi = model.steps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (model.steps[mid]! <= i) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function executionEvents(model: GraphModel, nodeId: string): number[] | null {
  const n = model.nodes.find((x) => x.id === nodeId);
  if (!n) return null;
  if (
    n.kind === 'call' ||
    n.kind === 'expr' ||
    n.kind === 'store' ||
    n.kind === 'import' ||
    n.kind === 'def'
  )
    return n.executions.map((e) => e.i);
  if (n.kind === 'instance') return [n.createdAt, ...n.versions.map((v) => v.i)];
  return null;
}

/**
 * The step to show when a box is clicked: its latest execution at or before `currentStep` (so clicking a
 * box that was just drawn lands on it), else its earliest later one. Null for boxes with no execution
 * (sources). Events that are not steps map to the step they happen under.
 */
export function stepForNode(model: GraphModel, nodeId: string, currentStep: number): number | null {
  const evs = executionEvents(model, nodeId);
  if (!evs || evs.length === 0) return null;
  const steps = evs.map((i) => stepAtEvent(model, i)).filter((s) => s >= 1);
  if (steps.length === 0) return null;
  const upTo = steps.filter((s) => s <= currentStep);
  return upTo.length ? Math.max(...upTo) : Math.min(...steps);
}

const siteByEvent = new WeakMap<EventLog, Map<number, number>>();

/** Site id of event `i` (cached per log; the log object is never mutated). */
export function eventSiteId(log: EventLog, i: number): number | null {
  let m = siteByEvent.get(log);
  if (!m) {
    m = new Map(log.events.map((e) => [e.i, e.site]));
    siteByEvent.set(log, m);
  }
  return m.get(i) ?? null;
}

/** One run of a box at a call site. `text` is set for an expression or store box. */
interface SiteExec {
  id: string;
  i: number;
  expr: boolean;
  text?: string;
}

const execsBySite = new WeakMap<GraphModel, { log: EventLog; map: Map<number, SiteExec[]> }>();

function siteExecs(model: GraphModel, log: EventLog): Map<number, SiteExec[]> {
  let c = execsBySite.get(model);
  if (c && c.log === log) return c.map;
  const map = new Map<number, SiteExec[]>();
  const add = (i: number, id: string, expr: boolean, text?: string): void => {
    const s = eventSiteId(log, i);
    if (s === null) return;
    let list = map.get(s);
    if (!list) map.set(s, (list = []));
    list.push({ id, i, expr, ...(text === undefined ? {} : { text }) });
  };
  for (const n of model.nodes) {
    if (n.kind === 'expr' || n.kind === 'store')
      for (const e of n.executions) add(e.i, n.id, true, n.text);
    else if (n.kind === 'call' || n.kind === 'import' || n.kind === 'def')
      for (const e of n.executions) add(e.i, n.id, false);
  }
  // an instance stands for its site when no box does: a constructor call (whose arguments may have expression
  // boxes), or a statement without one
  for (const n of model.nodes)
    if (n.kind === 'instance') {
      const s = eventSiteId(log, n.createdAt);
      if (s === null) continue;
      const boxes = map.get(s) ?? [];
      const free =
        log.sites?.[s]?.kind === 'call' ? boxes.every((x) => x.expr) : boxes.length === 0;
      if (free) add(n.createdAt, n.id, false);
    }
  c = { log, map };
  execsBySite.set(model, c);
  return map;
}

/** Where the editor cursor is: an offset into the source that was run. */
export interface SiteCursor {
  source: string;
  offset: number;
}

/**
 * The expression boxes the cursor is inside: those whose text stands exactly once in the site's source (so
 * that it can be told apart) around the cursor, the shortest text first.
 */
function underCursor(execs: SiteExec[], log: EventLog, siteId: number, at: SiteCursor): SiteExec[] {
  const site = log.sites[siteId];
  const range = site ? siteRange(at.source, site) : null;
  if (!range) return [];
  const code = at.source.slice(range.from, range.to);
  const offset = at.offset - range.from;
  const inside = execs.filter(({ text }) => {
    if (!text) return false;
    const from = code.indexOf(text);
    if (from < 0 || code.indexOf(text, from + 1) >= 0) return false;
    return offset >= from && offset <= from + text.length;
  });
  const best = Math.min(...inside.map((x) => x.text!.length));
  return inside.filter((x) => x.text!.length === best);
}

/**
 * The box drawn for a call site (the editor cursor's site), or null. A call box wins over the expression
 * boxes of its arguments, which share its site, unless `cursor` is inside such an expression. With `step`, the
 * box of the site's execution at that step (else the latest before it, else none); while an argument of the
 * call is being worked out, the call it is for.
 */
export function nodeForSite(
  model: GraphModel,
  log: EventLog,
  siteId: number,
  { cursor, step }: { cursor?: SiteCursor; step?: number } = {},
): string | null {
  const all = siteExecs(model, log).get(siteId) ?? [];
  const exprs = all.filter((x) => x.expr);
  const calls = all.filter((x) => !x.expr);
  let pool = calls.length ? calls : exprs;
  if (cursor && exprs.length) {
    const inside = underCursor(exprs, log, siteId, cursor);
    if (inside.length) pool = inside;
  }
  if (step === undefined) return pool[0]?.id ?? null;
  const now = step >= 1 ? model.steps[Math.min(step, model.steps.length) - 1] : undefined;
  if (now === undefined) return null;
  const pick = (from: SiteExec[], better: (a: number, b: number) => boolean): string | null =>
    from.reduce<SiteExec | null>((a, x) => (a === null || better(x.i, a.i) ? x : a), null)?.id ??
    null;
  if (pool === calls && exprs.some((x) => x.i === now)) {
    const next = pick(
      calls.filter((x) => x.i > now),
      (a, b) => a < b,
    );
    if (next !== null) return next;
  }
  return pick(
    pool.filter((x) => x.i <= now),
    (a, b) => a > b,
  );
}

/**
 * The timeline's note about how the run ended: "ends in an error at step 7". Null for a run that finished
 * normally, is still running, or has no steps. The run ends at its last step.
 */
export function endCue(status: RunStatus, running: boolean, max: number): string | null {
  if (running || max < 1) return null;
  switch (status) {
    case 'error':
      return `ends in an error at step ${max}`;
    case 'stopped':
      return `stopped at step ${max}`;
    case 'timeout':
      return `hit the time limit at step ${max}`;
    case 'limit':
      return `stopped recording at step ${max} (limit)`;
    default:
      return null;
  }
}

/** True when the output at the last step has more entries than at the current step (output only grows). */
export function hasLaterOutput(currentCount: number, lastCount: number): boolean {
  return lastCount > currentCount;
}
