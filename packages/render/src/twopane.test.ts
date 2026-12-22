// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { buildGraph, lineStageAt, shelfAt, stageAt, stateAt, valueCards } from '@machines/log';
import type { EventLog, GraphModel, StageParticipant } from '@machines/log';
import {
  ARG_MAX_CHARS,
  argRows,
  capAttrRows,
  oneLine,
  cardKey,
  currentFocus,
  diffWires,
  MAX_CARD_ROWS,
  FLY_Z,
  MOVE_MS,
  PH_MAX_H,
  mountTwoPane,
  planCreations,
  planMoves,
  planStage,
  VALUE_CARD_MAX_CHARS,
  valueCardShown,
  valueCardSize,
  valueLine,
} from './twopane';
import type { PlanWire, Rect, TwoPaneController } from './twopane';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'logs');
const names = readdirSync(ROOT)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -5))
  .sort();
const readLog = (n: string): EventLog =>
  JSON.parse(readFileSync(join(ROOT, `${n}.json`), 'utf8')) as EventLog;
const measure = (t: string): number => t.length * 7;

let host: HTMLElement;
let tp: TwoPaneController | undefined;
beforeAll(() => {
  Element.prototype.getBoundingClientRect = () => new DOMRect(10, 20, 30, 10);
});
// `setStep` catches a layout that throws and shows a row of cards: here that must fail the test
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error');
});
afterEach(() => {
  tp?.destroy();
  host?.remove();
  tp = undefined;
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});
async function open(name: string): Promise<{ model: GraphModel; log: EventLog }> {
  const log = readLog(name);
  const model = buildGraph(log, { expanded: new Set() });
  host = document.createElement('div');
  document.body.append(host);
  tp = await mountTwoPane(host, model, log, { measure });
  return { model, log };
}
const visible = (sel: string): Element[] =>
  [...host.querySelectorAll(sel)].filter((e) => !e.closest('[hidden]'));
const slot = (node: string): HTMLElement => host.querySelector(`[data-slot="${node}"]`)!;

describe('planStage (pure)', () => {
  test('golden_linreg: inputs left of the box, outputs right of it or under it, wires only to the box', () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    let withBox = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      const st = stageAt(model, log, s);
      if (!st) continue;
      const boxed = st.kind === 'call';
      const plan = planStage(
        st,
        () => ({ w: 100, h: 60 }),
        boxed ? { w: 120, h: 60, ports: {} } : null,
        () => false,
        log,
      );
      const keys = new Set(['box', ...plan.items.map((i) => i.key)]);
      for (const w of plan.wires) {
        expect(keys.has(w.from) && keys.has(w.to)).toBe(true);
        expect(w.points.length).toBeGreaterThanOrEqual(2);
        for (const [x, y] of w.points) expect(x >= 0 && y >= 0).toBe(true);
      }
      for (const it of plan.items) {
        expect(it.rect.x).toBeGreaterThanOrEqual(0);
        expect(it.rect.x + it.rect.w).toBeLessThanOrEqual(plan.width);
        expect(it.rect.y + it.rect.h).toBeLessThanOrEqual(plan.height);
      }
      if (plan.box) {
        withBox++;
        for (const it of plan.items) {
          const p = it.participant;
          if (p.role === 'input' || p.role === 'owner' || p.role === 'callee')
            expect(it.rect.x + it.rect.w).toBeLessThanOrEqual(plan.box.x);
          if (p.role === 'output' || p.role === 'created')
            expect(
              it.rect.x >= plan.box.x + plan.box.w || it.rect.y >= plan.box.y + plan.box.h,
            ).toBe(true);
        }
      } else expect(plan.wires).toEqual([]);
    }
    expect(withBox).toBeGreaterThan(0);
  });

  test('plan snapshot: one input, one output, an owner and a value', () => {
    const base = {
      kind: 'instance',
      object: null,
      token: null,
      port: null,
      param: null,
      edge: null,
      changed: false,
    } as const;
    const plan = planStage(
      {
        node: 'c1',
        kind: 'call',
        execution: null,
        i: 3,
        line: 4,
        error: null,
        failed: false,
        dropped: 0,
        participants: [
          { ...base, role: 'owner', node: 'm' },
          { ...base, role: 'input', node: 'x', port: 'in:0', param: 'X', edge: 'e1' },
          { ...base, role: 'output', node: 'y', port: 'out:0', param: '0', edge: 'e2' },
        ],
        values: [
          {
            role: 'input',
            port: 'in:1',
            param: 'k',
            token: null,
            text: '3',
            type: null,
            edge: null,
          },
        ],
      },
      () => ({ w: 100, h: 50 }),
      { w: 140, h: 60, ports: { 'in:0': 70, 'out:0': 70 } },
      () => false,
    );
    expect(plan).toMatchSnapshot();
  });

  test('keys: merged loop boxes get one card per object, chips their edge', () => {
    const p = { kind: 'instance', node: 'n1', object: 'v3', edge: null } as StageParticipant;
    expect(cardKey(p, false)).toBe('n1');
    expect(cardKey(p, true)).toBe('n1#v3');
    expect(cardKey({ ...p, kind: 'chip', node: 'c', edge: 'e7' }, true)).toBe('chip:e7');
  });

  test('value lines say in/out in words', () => {
    expect(
      valueLine({
        role: 'input',
        port: 'in:1',
        param: 'test_size',
        token: null,
        text: '0.2',
        type: null,
        edge: null,
      }),
    ).toBe('in   test_size = 0.2');
    expect(
      valueLine({
        role: 'output',
        port: 'out:0',
        param: 'score',
        token: 's1',
        text: '0.93',
        type: 'float',
        edge: 'e1',
      }),
    ).toBe('out  score = 0.93 : float');
  });
});

// svl-c10: an inline value was cut to "in  shape =…", which says nothing
describe('argument and value cards are readable on every fixture step', () => {
  /** Advance of the 12px mono font (Menlo, DejaVu Sans Mono), and the cards' padding plus border (theme.css). */
  const CHAR = 7.23;
  const ARG_CHROME = 19;
  const VCARD_CHROME = 23;
  const literal = (text: string, type: string | null = null) =>
    ({ role: 'input', port: 'in:0', param: 'shape', token: null, text, type, edge: null }) as const;

  test('rows: whole value, else two rows; a value the recorder lacks is said to be missing', () => {
    expect(argRows(literal('1'))).toEqual(['in  shape = 1']);
    expect(argRows({ ...literal('"listings.csv"'), param: 'filepath_or_buffer' })).toEqual([
      'in  filepath_or_buffer =',
      '  "listings.csv"',
    ]);
    expect(argRows(literal('{"alpha": [0.1, 1.0, 10.0]}'))[1]).toBe('  {"alpha": […, 10.0]}');
    expect(argRows(literal('0.123456789012345678901234567'))[1]).toBe('  0.1234567890123456789…');
    expect(argRows({ ...literal(''), text: null, type: 'list' })).toEqual([
      'in  shape',
      '  not recorded : list',
    ]);
  });

  const rowsOf = (text: string): string[] => argRows(literal(text));
  const valueOf = (text: string): string => rowsOf(text).at(-1)!.trim().replace(/^.*= /, '');

  test('a multi-line literal is one line per row; newlines inside strings are escaped, spaces kept', () => {
    expect(oneLine('[\n    1,  # one\n    2,\n]')).toBe('[1, 2,]');
    expect(oneLine('{"a":\n     1}')).toBe('{"a": 1}');
    expect(oneLine('"""two  spaces\n\tand a tab"""')).toBe('"""two  spaces\\n\\tand a tab"""');
    expect(oneLine('("a \\\nb", r"c\\\nd", "# no", \'x\\\'\')')).toBe(
      '("a b", r"c\\\\nd", "# no", \'x\\\'\')',
    );
    for (const text of ['[\n    100,\n    200,\n    300,\n    400,\n]', '"""a\nb\r\nc"""']) {
      for (const r of rowsOf(text)) expect(r).not.toMatch(/[\n\r\t]/);
      expect(valueLine(literal(text))).not.toMatch(/[\n\r\t]/);
    }
    expect(valueLine(literal('"a  b"'))).toBe('in   shape = "a  b"');
  });

  test('a cut number still says its size', () => {
    expect(valueOf('1.2345678901234567890123e-05')).toBe('1.234567890123456…e-05');
    expect(valueOf('-9.87654321098765432109876e+100')).toBe('-9.8765432109876…e+100');
    expect(valueOf('123456789012345678901234567')).toBe('1234567890…(27 digits)');
    expect(valueOf('-123456789012345678901234567')).toBe('-123456789…(27 digits)');
    expect(valueOf('123456789012345678901234567…')).toBe('123456789…(27+ digits)');
    expect(valueOf('1234567.89012345678901234567')).toBe('1234567.8901234567890…');
    for (const list of [
      '[1.2345678901e-05, 2.5e-05, 100000000, 3.5e-07]',
      '[100000000, 200000000, 300000000, 400000000]',
      '[123456789012345678901234567890]',
      '[-1.234567890123456789012345e-05]',
    ]) {
      const shown = valueOf(list);
      // every number left is whole, or says what was cut
      for (const n of shown.match(/-?\d[\d.]*(e[+-]\d+)?/g) ?? [])
        if (!shown.includes(`${n}…`) && !shown.includes('digits')) expect(list).toContain(n);
      expect(shown).toMatch(/\d/);
      expect(shown.length).toBeLessThanOrEqual(ARG_MAX_CHARS - 2);
    }
    expect(valueOf('[-1.234567890123456789012345e-05]')).toContain('e-05');
  });

  test('a long name keeps the exponent and the digit count of a value card', () => {
    const card = (text: string) => ({
      id: 'val:x:0',
      name: 'x',
      names: [{ name: 'a_rather_long_variable_name_here', from: 0, until: null }],
      token: 's1',
      type: 'float',
      text,
      at: 0,
      until: null,
      order: 0,
    });
    expect(valueCardShown(card('1.2345678901234567e-05'))).toBe('a_rath…e_here = 1.234…e-05');
    expect(valueCardShown(card('123456789012345678901234567'))).toBe(
      'a_rath…e_here = 1…(27 digits)',
    );
  });

  test('cuts fall between code points', () => {
    const lone = /\p{Surrogate}/u;
    for (let n = 20; n < 32; n++) {
      for (const r of rowsOf(`"${'\u{1F600}'.repeat(n)}"`)) expect(r).not.toMatch(lone);
      for (const r of rowsOf(`"a${'\u{1F600}'.repeat(n)}"`)) expect(r).not.toMatch(lone);
    }
  });

  test('the title and the label of an argument card are the same text', async () => {
    const { model } = await open('golden_linreg');
    let seen = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      tp!.setStep(s);
      for (const c of host.querySelectorAll<HTMLElement>('.md-stage-value')) {
        expect(c.getAttribute('aria-label')).toBe(c.title);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  test('a long name leaves room for the value on a value card', () => {
    const card = {
      id: 'val:x:0',
      name: 'x',
      names: [{ name: 'a_rather_long_variable_name_here', from: 0, until: null }],
      token: 's1',
      type: 'float',
      text: '0.14301225707642218',
      at: 0,
      until: null,
      order: 0,
    };
    expect(valueCardShown(card)).toBe('a_rath…e_here = 0.1430122…');
    expect(valueCardShown(card).length).toBeLessThanOrEqual(VALUE_CARD_MAX_CHARS);
  });

  test('sweep', () => {
    let args = 0;
    let cards = 0;
    for (const n of names) {
      const log = readLog(n);
      const model = buildGraph(log, { expanded: new Set() });
      for (let s = 1; s <= model.steps.length; s++) {
        const stage = stageAt(model, log, s);
        if (!stage) continue;
        for (const v of stage.values) {
          const where = `${n} step ${s}: ${valueLine(v)}`;
          const rows = argRows(v);
          args++;
          for (const r of rows) {
            expect(r.length, where).toBeLessThanOrEqual(ARG_MAX_CHARS);
            expect(r.trim().replace(/^(\.\.\.|…)$/, ''), where).not.toBe('');
          }
          expect(rows[0], where).toContain(v.param.slice(0, 8));
          const shown = rows.join(' ');
          if (v.text === null) expect(shown, where).toContain('not recorded');
          else expect(shown, where).toContain(v.text.slice(0, 8));
          const plan = planStage(
            stage,
            () => ({ w: 100, h: 60 }),
            { w: 120, h: 60, ports: {} },
            () => false,
            log,
          );
          const longest = Math.max(...plan.values!.cards.flat().map((r) => r.length));
          expect(plan.values!.w - ARG_CHROME, where).toBeGreaterThanOrEqual(longest * CHAR);
        }
      }
      for (const c of valueCards(log)) {
        const shown = valueCardShown(c);
        cards++;
        expect(shown.length, `${n}: ${shown}`).toBeLessThanOrEqual(VALUE_CARD_MAX_CHARS);
        expect(valueCardSize(c).w - VCARD_CHROME).toBeGreaterThanOrEqual(shown.length * CHAR);
        if (c.text !== null) expect(shown).toContain(` = ${c.text.slice(0, 8)}`);
        else expect(shown.replace(/…/g, '')).not.toBe('');
      }
    }
    expect(args).toBeGreaterThan(100);
    expect(cards).toBeGreaterThan(5);
  });
});

describe('every fixture, every step', () => {
  for (const name of names) {
    test(name, { timeout: 180000 }, async () => {
      const { model, log } = await open(name);
      for (let s = 0; s <= model.steps.length; s++) {
        tp!.setStep(s);
        const on = shelfAt(model, s, log);
        const shown = [...host.querySelectorAll('.md-slot')].filter(
          (e) => !(e as HTMLElement).hidden,
        );
        expect(shown.map((e) => (e as HTMLElement).dataset.slot)).toEqual(on.map((e) => e.node));
        for (const sl of shown) {
          const ph = sl.querySelector('.md-slot-ph') as HTMLElement;
          expect(
            ph.hidden ? sl.querySelector('.md-card') !== null : !sl.querySelector('.md-card'),
          ).toBe(true);
        }
        const keys = [...host.querySelectorAll('.md-card, .md-chipcard')].map(
          (e) => (e as HTMLElement).dataset.card,
        );
        expect(new Set(keys).size).toBe(keys.length);
        const stage = stageAt(model, log, s);
        expect((host.querySelector('.md-stage-empty') as HTMLElement).hidden).toBe(stage !== null);
        expect(host.querySelectorAll('.md-shelf .md-wire')).toHaveLength(0);
        // cards() agrees with what is visible, and a card on the stage has a stage rectangle
        for (const c of tp!.cards()) {
          const el = tp!.card(c.key)!;
          const hidden = el.closest('[hidden]') !== null;
          expect(c.where === 'hidden').toBe(hidden);
          if (c.where === 'stage') expect(c.stage).not.toBeNull();
          if (c.where === 'shelf') expect(el.parentElement!.matches('.md-slot')).toBe(true);
        }
        // one Tab stop per pane; every visible focus target has its own name
        for (const pane of ['.md-shelf', '.md-stage-canvas']) {
          const stops = [...host.querySelectorAll(`${pane} [tabindex="0"]`)].filter(
            (e) => !e.closest('[hidden]') && !e.closest('.md-hidden'),
          );
          expect(stops.length).toBeLessThanOrEqual(1);
        }
        const names = [...host.querySelectorAll('.md-node[aria-label], .md-chip-toggle, .md-vcard')]
          .filter((e) => !e.closest('[hidden]') && !e.classList.contains('md-hidden'))
          .map((e) => e.getAttribute('aria-label'));
        expect(names.filter((n, k) => names.indexOf(n) !== k)).toEqual([]);
        expect(host.querySelector('[aria-label="Diagram of the program"]')).toBeNull();
        if (stage?.dropped)
          expect(host.querySelector('.md-stage-notes')!.textContent).toContain('not shown');
      }
    });
  }
});

describe('mount', () => {
  test('I on a focused card selects its node, and the card advertises it', async () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const picked: string[] = [];
    tp = await mountTwoPane(host, model, log, { measure, onSelectNode: (id) => picked.push(id) });
    tp.setStep(model.steps.length);
    const g = host.querySelector<SVGElement>(
      '.md-stage-canvas .md-card:not([hidden]) g.md-node[data-node]',
    )!;
    expect(g.getAttribute('aria-keyshortcuts')).toContain('I');
    g.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }));
    expect(picked).toEqual([g.getAttribute('data-node')]);
  });

  test('a card that goes back to its slot loses the stage offset', async () => {
    const { model } = await open('golden_linreg');
    for (let s = 1; s <= model.steps.length; s++) tp!.setStep(s);
    for (const c of tp!.cards()) {
      if (c.where !== 'shelf') continue;
      const el = tp!.card(c.key)!;
      expect(el.parentElement?.classList.contains('md-slot')).toBe(true);
      expect(el.style.position).toBe('');
      expect(el.style.left).toBe('');
    }
  });

  test('a called function moves from the shelf onto the stage (svl-jl3)', async () => {
    const { model, log } = await open('edge_student_fn');
    let seen = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      const callee = stageAt(model, log, s)?.participants.find((p) => p.role === 'callee');
      if (!callee) continue;
      seen++;
      tp!.setStep(s);
      const card = tp!.card(callee.node)!;
      expect(card.parentElement).toBe(tp!.stageEl); // the shelf card itself moved
      expect(slot(callee.node).dataset.state).toBe('stage');
      expect((slot(callee.node).querySelector('.md-slot-ph') as HTMLElement).hidden).toBe(false);
      expect(tp!.plan!.wires.some((w) => w.label?.name === 'calls')).toBe(false);
      expect(tp!.plan!.calleeBox).toBe(true);
      tp!.setStep(s + 1 <= model.steps.length ? s + 1 : s);
    }
    expect(seen).toBe(2); // load and Pipeline; pipe.run is a method, so it has no callee
  });

  test('"?" on a callee card: the call on the stage, the import on the shelf (svl-2k0)', async () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const opened: string[] = [];
    tp = await mountTwoPane(host, model, log, { measure, onOpenDocs: (t) => opened.push(t.name) });
    const ask = (node: string): void => {
      tp!
        .card(node)!
        .querySelector(`g.md-node[data-node="${node}"]`)!
        .dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    };
    let asked = false;
    for (let s = 1; s <= model.steps.length && !asked; s++) {
      const stage = stageAt(model, log, s);
      const callee = stage?.participants.find((p) => p.role === 'callee');
      const call = model.nodes.find((n) => n.id === stage?.node);
      if (!callee || call?.kind !== 'call') continue;
      tp.setStep(s);
      ask(callee.node);
      expect(opened).toEqual([call.name]);
      tp.setStep(model.steps.length);
      if (slot(callee.node).dataset.state === 'stage') continue;
      ask(callee.node);
      expect(opened[1]).toBe(
        (model.nodes.find((n) => n.id === callee.node) as { name: string }).name,
      );
      asked = true;
    }
    expect(asked).toBe(true);
  });

  test('an instance card says where its class comes from (svl-2k0)', async () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const opened: (string | null)[] = [];
    tp = await mountTwoPane(host, model, log, {
      measure,
      onOpenDocs: (t) => opened.push(t.module),
    });
    tp.setStep(model.steps.length);
    const inst = model.nodes.find(
      (n) => n.kind === 'instance' && n.className === 'LinearRegression',
    )!;
    tp.card(inst.id)!
      .querySelector(`g.md-node[data-node="${inst.id}"]`)!
      .dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(opened).toEqual(['sklearn.linear_model._base']);
  });

  test('a def step shows the function card with its signature, and a class its methods', async () => {
    const { model } = await open('edge_student_fn');
    const stepOf = (name: string): number =>
      model.steps.findIndex((i) =>
        model.nodes.some((n) => n.kind === 'def' && n.name === name && n.executions[0]!.i === i),
      ) + 1;
    tp!.setStep(stepOf('load'));
    const fn = visible('.md-stage-canvas .md-def')
      .map((e) => e.textContent ?? '')
      .join(' ');
    expect(fn).toContain('def load');
    expect(fn).toContain('load(path)');
    tp!.setStep(stepOf('Pipeline'));
    const cls = visible('.md-stage-canvas .md-def')
      .map((e) => e.textContent ?? '')
      .join(' ');
    expect(cls).toContain('class Pipeline');
    expect(cls).toContain('methods: run');
  });

  test('golden_linreg: import, fit and predict', async () => {
    const { model, log } = await open('golden_linreg');
    expect(visible('.md-slot')).toHaveLength(0);
    tp!.setStep(1);
    expect(visible('.md-stage-canvas .md-card[data-node]').length).toBeGreaterThan(0);

    let fit = 0;
    for (let s = 1; s <= model.steps.length; s++)
      if (stageAt(model, log, s)?.participants.some((p) => p.changed && p.role === 'owner'))
        fit = s;
    expect(fit).toBeGreaterThan(0);
    tp!.setStep(fit);
    const stage = stageAt(model, log, fit)!;
    const owner = stage.participants.find((p) => p.role === 'owner')!;
    const card = tp!.card(owner.node)!;
    expect(card.parentElement).toBe(tp!.stageEl);
    const ph = slot(owner.node).querySelector('.md-slot-ph') as HTMLElement;
    expect(ph.hidden).toBe(false);
    // not colour alone: the dashed outline (`.md-slot-ph`) is the cue; it is said to screen readers
    const name = ph.querySelector('.md-slot-ph-name')!.textContent!;
    expect(ph.textContent).toBe(name);
    expect(ph.getAttribute('role')).toBe('img');
    expect(ph.getAttribute('aria-label')).toBe(`${name}, in use in the current line`);
    expect(ph.title).toBe(ph.getAttribute('aria-label'));
    expect(slot(owner.node).dataset.state).toBe('stage');
    expect(card.querySelector('.md-attr.md-changed')).not.toBeNull();
    expect(host.querySelectorAll('.md-stage-wires .md-edge').length).toBe(tp!.plan!.wires.length);

    // some object that is on the shelf, then on the stage: the same element moves
    let moved = 0;
    for (const e of shelfAt(model, model.steps.length)) {
      const el = tp!.card(e.node)!;
      for (let t = 1; t <= model.steps.length; t++) {
        const uses = lineStageAt(model, log, t)?.calls.some((c) =>
          c.stage.participants.some((p) => p.node === e.node),
        );
        if (uses || !shelfAt(model, t).some((x) => x.node === e.node)) continue;
        tp!.setStep(t);
        expect(tp!.card(e.node)).toBe(el);
        expect(el.parentElement).toBe(slot(e.node));
        expect((slot(e.node).querySelector('.md-slot-ph') as HTMLElement).hidden).toBe(true);
        moved++;
      }
    }
    expect(moved).toBeGreaterThan(0);
  });

  test('cards report where they are and both rectangles', async () => {
    const { model, log } = await open('golden_linreg');
    for (let s = 1; s <= model.steps.length; s++) {
      const owner = stageAt(model, log, s)?.participants.find((p) => p.role === 'owner');
      if (!owner) continue;
      tp!.setStep(s);
      const info = tp!.cards().find((c) => c.key === owner.node)!;
      expect(info.where).toBe('stage');
      expect(info.stage).not.toBeNull();
      expect(info.shelf).not.toBeNull();
      return;
    }
    throw new Error('no owner step');
  });

  test('a loop box is one shelf entry with a count and one stage card per object', async () => {
    const { model, log } = await open('edge_loop');
    const merged = shelfAt(model, model.steps.length).find((e) => e.objects > 1);
    if (!merged) return; // this fixture merges no objects
    tp!.setStep(model.steps.length);
    expect(slot(merged.node).querySelector('.md-slot-cap')!.textContent).toContain(
      `${merged.objects} objects`,
    );
    for (let s = 1; s <= model.steps.length; s++)
      for (const p of stageAt(model, log, s)?.participants ?? [])
        if (p.node === merged.node && p.objectOf) {
          tp!.setStep(s);
          expect(tp!.card(`${p.node}#${p.object}`)).not.toBeNull();
        }
  });

  test('keyboard and labels', async () => {
    const { model } = await open('golden_linreg');
    tp!.setStep(model.steps.length);
    expect(host.querySelector('[aria-label="Current line"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Objects"]')).not.toBeNull();
    expect(host.querySelectorAll('.md-shelf [tabindex="0"]').length).toBeGreaterThan(0);
  });

  test('keyboard: arrows move between shelf cards, Enter dives in, labels say the role', async () => {
    const { model } = await open('golden_linreg');
    tp!.setStep(model.steps.length);
    const stops = [...host.querySelectorAll<HTMLElement>('.md-shelf .md-node')].filter(
      (e) => !e.closest('[hidden]'),
    );
    expect(stops.filter((e) => e.getAttribute('tabindex') === '0')).toHaveLength(1);
    const first = stops.find((e) => e.getAttribute('tabindex') === '0')!;
    first.focus();
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    const second = host.ownerDocument.activeElement as HTMLElement;
    expect(second).not.toBe(first);
    expect(second.getAttribute('tabindex')).toBe('0');
    expect(first.getAttribute('tabindex')).toBe('-1');
    expect(second.getAttribute('aria-label')).toContain('on the shelf');
    // the stage names each card's role
    tp!.setStep(10);
    const labels = [...host.querySelectorAll('.md-stage-canvas .md-node')].map((e) =>
      e.getAttribute('aria-label'),
    );
    expect(labels.some((l) => /input to X/.test(l ?? ''))).toBe(true);
    expect(labels.some((l) => /owner of/.test(l ?? ''))).toBe(true);
  });

  test('destroy removes everything', async () => {
    await open('golden_linreg');
    tp!.destroy();
    expect(host.children).toHaveLength(0);
    tp = undefined;
  });
});

describe('instance cards hold their method boxes (svl-faf)', () => {
  const linreg = (model: GraphModel): { id: string; kids: string[] } => {
    const inst = model.nodes.find(
      (n) => n.kind === 'instance' && n.className === 'LinearRegression',
    )!;
    return {
      id: inst.id,
      kids: model.nodes.filter((n) => n.kind === 'call' && n.parent === inst.id).map((n) => n.id),
    };
  };
  const shown = (card: Element, kind: string): Element[] =>
    [...card.querySelectorAll(`.md-node.md-${kind}`)].filter(
      (g) => !g.classList.contains('md-hidden'),
    );

  test('the shelf card draws its method boxes, no wires, and the more-methods button, as the full view does', async () => {
    const { model } = await open('golden_linreg');
    const { id, kids } = linreg(model);
    expect(kids.length).toBeGreaterThan(1);
    tp!.setStep(model.steps.length); // the end of the run: the card is on the shelf
    const card = tp!.card(id)!;
    expect(card.querySelectorAll('.md-edge').length).toBe(0);
    // every method box is drawn inside the instance's rectangle
    const laidIds = [...card.querySelectorAll('.md-node.md-call')].map((g) =>
      g.getAttribute('data-node'),
    );
    expect(laidIds.sort()).toEqual([...kids].sort());
    expect(card.querySelector('.md-more')).not.toBeNull();
  });

  test('methods not called yet show the cue; called ones do not (the full view at the same step)', async () => {
    const { model, log } = await open('golden_linreg');
    const { id, kids } = linreg(model);
    const e = model.steps.length;
    let sawUncalled = false;
    for (let s = 1; s <= e; s++) {
      tp!.setStep(s);
      const card = tp!.card(id)!;
      if (card.hidden) continue;
      const st = stateAt(model, log, s);
      for (const k of kids) {
        const g = card.querySelector(`.md-node[data-node="${k}"]`)!;
        expect(!g.classList.contains('md-hidden')).toBe(st.visibleNodes.has(k));
        expect(g.classList.contains('md-uncalled')).toBe(st.uncalled.has(k));
        if (st.uncalled.has(k) && st.visibleNodes.has(k)) sawUncalled = true;
      }
    }
    expect(sawUncalled).toBe(true);
  });

  test('the placeholder of a card on the stage is at most one shelf row tall', async () => {
    const { model } = await open('golden_linreg');
    const { id } = linreg(model);
    tp!.setStep(model.steps.length); // the model is the owner at the last line
    const ph = slot(id).querySelector<HTMLElement>('.md-slot-ph')!;
    expect(ph.hidden).toBe(false);
    expect(parseFloat(ph.style.height)).toBeLessThanOrEqual(PH_MAX_H);
    expect(ph.style.width).not.toBe('');
  });

  test('the card is as wide as the measured text needs', async () => {
    const wide = async (m: (t: string) => number): Promise<number> => {
      const log = readLog('golden_linreg');
      const model = buildGraph(log, { expanded: new Set() });
      const h = document.createElement('div');
      document.body.append(h);
      const t = await mountTwoPane(h, model, log, { measure: m });
      t.setStep(model.steps.length);
      const w = parseFloat(t.card(linreg(model).id)!.style.width);
      t.destroy();
      h.remove();
      return w;
    };
    const narrow = await wide((t) => t.length * 5);
    const broad = await wide((t) => t.length * 10);
    expect(broad).toBeGreaterThan(narrow);
  });

  test('keyboard: Tab stops at the card; ArrowDown reaches rows, methods and more-methods; Escape returns', async () => {
    const { model } = await open('golden_linreg');
    const { id, kids } = linreg(model);
    tp!.setStep(model.steps.length);
    const card = tp!.card(id)!;
    const box = card.querySelector<SVGElement>(`.md-node[data-node="${id}"]`)!;
    // methods and the button are not tab stops
    for (const k of kids)
      expect(card.querySelector(`.md-node[data-node="${k}"]`)!.getAttribute('tabindex')).toBe('-1');
    expect(card.querySelector('.md-more-ctl')!.getAttribute('tabindex')).toBe('-1');
    box.focus();
    const down = (): void => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
    };
    const seen: Element[] = [];
    for (let i = 0; i < 40; i++) {
      down();
      const a = document.activeElement!;
      if (seen.at(-1) === a) break;
      seen.push(a);
    }
    const methods = seen.filter((e) => e.matches('.md-node.md-call'));
    expect(methods.length).toBe(shown(card, 'call').length);
    expect(seen.at(-1)!.matches('.md-more-ctl')).toBe(true);
    seen
      .at(-1)!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    expect(document.activeElement).toBe(box);
  });

  test('an instance with no methods drawn still mounts, and a method box on a card names its instance', async () => {
    const { model } = await open('golden_linreg');
    const { id } = linreg(model);
    tp!.setStep(model.steps.length);
    const g = tp!.card(id)!.querySelector('.md-node.md-call:not(.md-hidden)')!;
    expect(g.getAttribute('aria-label')).toMatch(/, in /);
  });
});

describe('a method is drawn inside its owner (svl-a9e)', () => {
  const stepOfCall = (model: GraphModel, log: EventLog, re: RegExp): number => {
    for (let s = 1; s <= model.steps.length; s++) {
      const n = model.nodes.find((x) => x.id === stageAt(model, log, s)?.node);
      if (n?.kind === 'call' && re.test(n.name)) return s;
    }
    throw new Error(`no step for ${re}`);
  };

  test('planStage: owner in the middle, inputs left and outputs right, wires on the method edges', () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    for (const re of [/\.fit$/, /\.predict$/, /\.score$/]) {
      const st = stageAt(model, log, stepOfCall(model, log, re))!;
      const plan = planStage(
        st,
        () => ({ w: 200, h: 220 }),
        null,
        () => false,
        log,
        { rect: { x: 12, y: 150, w: 160, h: 36 } },
      );
      expect(plan.nested).toBe(true);
      const owner = plan.items.find((i) => i.participant.role === 'owner')!;
      const m = plan.box!;
      // the method box lies inside the owner's box
      expect(m.x).toBeGreaterThanOrEqual(owner.rect.x);
      expect(m.x + m.w).toBeLessThanOrEqual(owner.rect.x + owner.rect.w);
      expect(m.y).toBeGreaterThanOrEqual(owner.rect.y);
      expect(m.y + m.h).toBeLessThanOrEqual(owner.rect.y + owner.rect.h);
      // no owner line: every wire is a graph edge with an arrow (a named value made by the call may have no edge)
      expect(plan.wires.every((w) => (w.edge !== null || w.to.startsWith('val:')) && w.arrow)).toBe(
        true,
      );
      for (const w of plan.wires) {
        const first = w.points[0]!;
        const last = w.points[w.points.length - 1]!;
        const [near, far] = w.to === 'box' ? [last, first] : [first, last];
        expect(near[0] === m.x || near[0] === m.x + m.w).toBe(true);
        expect(near[1]).toBeGreaterThanOrEqual(m.y);
        expect(near[1]).toBeLessThanOrEqual(m.y + m.h);
        expect(far[0] < m.x || far[0] > m.x + m.w).toBe(true);
      }
      for (const it of plan.items) {
        const p = it.participant;
        if (p.role === 'input') expect(it.rect.x + it.rect.w).toBeLessThanOrEqual(owner.rect.x);
        if (p.role === 'output')
          expect(it.rect.x).toBeGreaterThanOrEqual(owner.rect.x + owner.rect.w);
        expect(it.rect.y).toBeGreaterThanOrEqual(0);
        expect(it.rect.y + it.rect.h).toBeLessThanOrEqual(plan.height);
      }
    }
  });

  test('mount: fit and predict draw the method in the owner card, with no call card and no owner line', async () => {
    const { model, log } = await open('golden_linreg');
    for (const [re, ins, outs] of [
      [/\.fit$/, 2, 0], // returns self: no output wire
      [/\.predict$/, 1, 1],
    ] as const) {
      const s = stepOfCall(model, log, re);
      tp!.setStep(s);
      const st = stageAt(model, log, s)!;
      const owner = st.participants.find((p) => p.role === 'owner')!;
      expect(tp!.plan!.nested).toBe(true);
      expect(tp!.card(st.node)).toBeNull(); // no card of its own for the method
      expect(host.querySelectorAll('.md-owner-line')).toHaveLength(0);
      expect(host.querySelectorAll('.md-stage-wires [data-edge]')).toHaveLength(ins + outs);
      const card = tp!.card(owner.node)!;
      expect(card.parentElement).toBe(tp!.stageEl);
      const inner = card.querySelector(`.md-node[data-node="${st.node}"]`)!;
      expect(inner.classList.contains('md-current')).toBe(true);
      const label = inner.getAttribute('aria-label')!;
      expect(label).toMatch(/current call, inputs /);
      expect(label).toMatch(/, in object model: LinearRegression/);
      // the owner keeps its changed-attribute highlight
      if (st.participants.some((p) => p.changed && p.role === 'owner'))
        expect(card.querySelector('.md-changed')).not.toBeNull();
      // the stage's canvas raises the wires above the cards so they reach the method box
      expect(tp!.stageEl.classList.contains('md-nested')).toBe(true);
    }
  });

  test('constructors and functions are the block card itself, with no call box and no calls line (svl-u3v)', async () => {
    const { model, log } = await open('golden_linreg');
    for (const [re, label] of [
      [/^LinearRegression$/, 'LinearRegression'],
      [/^read_csv$/, 'read_csv'],
      [/^train_test_split$/, 'train_test_split'],
    ] as const) {
      const s = stepOfCall(model, log, re);
      tp!.setStep(s);
      const st = stageAt(model, log, s)!;
      const callee = st.participants.find((p) => p.role === 'callee')!;
      const plan = tp!.plan!;
      expect(plan.nested).toBeUndefined();
      expect(plan.calleeBox).toBe(true);
      expect(tp!.card(st.node)).toBeNull(); // no card for the call itself
      const card = tp!.card(callee.node)!;
      expect(card.parentElement).toBe(tp!.stageEl); // the shelf card moved
      expect(card.querySelector('g.md-node')!.classList.contains('md-current')).toBe(true);
      expect(plan.items.find((i) => i.participant.role === 'callee')!.rect).toEqual(plan.box);
      expect(plan.wires.some((w) => w.label?.name === 'calls' || w.edge === null)).toBe(false);
      expect(host.querySelectorAll('.md-owner-line')).toHaveLength(0);
      // the call's name is drawn beside the card only when the card does not already say it
      expect([...host.querySelectorAll('.md-call-label')].map((e) => e.textContent)).toEqual(
        label === 'read_csv' ? ['.read_csv()'] : [],
      );
      // inputs end on the card's left edge; outputs leave its right edge, or its bottom when put under it
      for (const w of plan.wires) {
        const [end, start] = [w.points[w.points.length - 1]!, w.points[0]!];
        if (w.to === 'box') expect(end[0]).toBe(plan.box!.x);
        else
          expect(
            start[0] === plan.box!.x + plan.box!.w || start[1] === plan.box!.y + plan.box!.h,
          ).toBe(true);
      }
      expect(tp!.stageEl.classList.contains('md-nested')).toBe(false);
    }
  });

  test('a call without a certain callee keeps its plain call box', async () => {
    const { model, log } = await open('golden_linreg');
    const s = stepOfCall(model, log, /^DataFrame\.dropna$/);
    tp!.setStep(s);
    expect(tp!.plan!.calls!.find((c) => c.current)!.calleeBox).toBeUndefined();
    expect(tp!.card(stageAt(model, log, s)!.node)).not.toBeNull();
  });

  test('a method of a student class is drawn the same way', async () => {
    const { model, log } = await open('edge_student_fn');
    const s = stepOfCall(model, log, /\.run$/);
    tp!.setStep(s);
    expect(tp!.plan!.nested).toBe(true);
    expect(host.querySelectorAll('.md-owner-line')).toHaveLength(0);
  });

  test('a method on a temporary (a chip owner) keeps its own call box', async () => {
    const { model, log } = await open('golden_linreg');
    const s = stepOfCall(model, log, /^DataFrame\.dropna$/);
    tp!.setStep(s);
    expect(tp!.plan!.nested).toBeUndefined();
    expect(tp!.plan!.box).not.toBeNull();
    expect(tp!.card(stageAt(model, log, s)!.node)).not.toBeNull();
  });

  test('stepping onto and off a method step restores the owner card to its slot', async () => {
    const { model, log } = await open('golden_linreg');
    const s = stepOfCall(model, log, /\.fit$/);
    const owner = stageAt(model, log, s)!.participants.find((p) => p.role === 'owner')!;
    tp!.setStep(s);
    expect(slot(owner.node).dataset.state).toBe('stage');
    tp!.setStep(s + 1);
    expect(slot(owner.node).dataset.state).toBe('stage'); // predict: the owner is on the stage again
    tp!.setStep(1); // an import: the model does not exist yet
    expect(slot(owner.node).dataset.state).toBe('hidden');
    expect(tp!.card(owner.node)!.parentElement).toBe(slot(owner.node));
    expect(tp!.card(owner.node)!.style.position).toBe('');
  });
});

describe('a line keeps every call on the stage (svl-qol)', () => {
  const stepOf = (model: GraphModel, log: EventLog, re: RegExp): number => {
    for (let s = 1; s <= model.steps.length; s++) {
      const n = model.nodes.find((x) => x.id === stageAt(model, log, s)?.node);
      if (n?.kind === 'call' && re.test(n.name)) return s;
    }
    throw new Error(`no step for ${re}`);
  };

  test('planLine: every wire joins cards or call boxes of the plan, and a chip is drawn once', async () => {
    const names2 = ['golden_linreg', 'edge_nosig', 'edge_fit_chain', 'edge_alias', 'edge_mpl'];
    let groups = 0;
    for (const name of names2) {
      const { model, log } = await open(name);
      for (let s = 1; s <= model.steps.length; s++) {
        tp!.setStep(s);
        const line = lineStageAt(model, log, s)!;
        const plan = tp!.plan!;
        if (line.calls.length < 2 || !plan.calls) continue;
        groups++;
        const keys = new Set(plan.items.map((i) => i.key));
        expect(keys.size).toBe(plan.items.length); // one card per object
        const tags = new Set(plan.calls.map((c) => `box#${c.call}`));
        for (const w of plan.wires) {
          expect(keys.has(w.from) || tags.has(w.from)).toBe(true);
          expect(keys.has(w.to) || tags.has(w.to)).toBe(true);
          expect(w.points.length).toBeGreaterThanOrEqual(2);
          for (const [x, y] of w.points) expect(x >= 0 && y >= 0).toBe(true);
        }
        // no wire the calls' own stages did not report
        const edges = new Set(line.calls.flatMap((c) => c.stage.participants.map((p) => p.edge)));
        for (const w of plan.wires) if (w.edge !== null) expect(edges.has(w.edge)).toBe(true);
        expect(plan.calls.filter((c) => c.current)).toHaveLength(1);
        for (const it of plan.items) expect(it.rect.y + it.rect.h).toBeLessThanOrEqual(plan.height);
      }
    }
    expect(groups).toBeGreaterThan(5);
  });

  test('golden_linreg: dropna keeps read_csv on the stage with the chip wire between them', async () => {
    const { model, log } = await open('golden_linreg');
    const read = stepOf(model, log, /^read_csv$/);
    const drop = stepOf(model, log, /\.dropna$/);
    tp!.setStep(read);
    // the line's first step: one call, standing where the whole line's plan puts it
    expect(tp!.plan!.calls).toHaveLength(1);
    tp!.setStep(drop);
    const plan = tp!.plan!;
    expect(plan.calls!.map((c) => [c.node, c.current])).toEqual([
      [stageAt(model, log, read)!.node, false],
      [stageAt(model, log, drop)!.node, true],
    ]);
    // read_csv's call box is the `pd` block's card (svl-u3v); dropna has a call box of its own
    expect(plan.calls![0]!.calleeBox).toBe(true);
    const pd = stageAt(model, log, read)!.participants.find((p) => p.role === 'callee')!;
    const readCard = tp!.card(pd.node)!;
    expect(readCard.parentElement).toBe(tp!.stageEl);
    expect(tp!.card(plan.calls![0]!.node)).toBeNull();
    expect(readCard.querySelector('g.md-node')!.classList.contains('md-current')).toBe(false);
    const dropCard = tp!.card(plan.calls![1]!.node)!;
    expect(dropCard.parentElement).toBe(tp!.stageEl);
    expect(dropCard.querySelector('g.md-node')!.classList.contains('md-current')).toBe(true);
    expect(host.querySelectorAll('.md-call-label')).toHaveLength(1);
    // one chip, wired out of the first call and into the second
    const chips = plan.items.filter((i) => i.participant.kind === 'chip');
    expect(chips).toHaveLength(1);
    const chip = chips[0]!.key;
    expect(plan.wires.filter((w) => w.to === chip).map((w) => w.from)).toEqual(['box#0']);
    expect(plan.wires.filter((w) => w.from === chip).map((w) => w.to)).toEqual(['box#1']);
    const e = plan.wires.filter((w) => w.from === chip || w.to === chip).map((w) => w.edge);
    expect(e[0]).toBe(e[1]);
    expect(host.querySelectorAll('.md-chipcard')).toHaveLength(1);
    // the names tell the calls apart
    const names = [...host.querySelectorAll('.md-stage-canvas .md-node[aria-label]')].map((g) =>
      g.getAttribute('aria-label'),
    );
    expect(names.some((n) => /the call of read_csv, call 1 of 2/.test(n ?? ''))).toBe(true);
    expect(names.some((n) => /current call/.test(n ?? ''))).toBe(true);

    // stepping back within the line removes the later call
    tp!.setStep(read);
    expect(host.querySelectorAll('.md-chipcard')).toHaveLength(1); // read_csv's own output chip
    expect(tp!.card(stageAt(model, log, drop)!.node)!.hidden).toBe(true);
    expect(tp!.card(pd.node)!.parentElement).toBe(tp!.stageEl);
    // the next line sends every card of this one back to the shelf
    tp!.setStep(drop + 1);
    expect(tp!.plan!.calls).toBeUndefined();
    expect(host.querySelectorAll('.md-chipcard')).toHaveLength(0);
    expect(tp!.card(pd.node)!.parentElement).toBe(slot(pd.node)); // back on the shelf
  });

  test('fit and predict of one chain share the owner card, one method box each', async () => {
    const { model, log } = await open('edge_fit_chain');
    const predict = stepOf(model, log, /\.predict$/);
    tp!.setStep(predict);
    const line = lineStageAt(model, log, predict)!;
    expect(line.calls.length).toBe(2);
    const plan = tp!.plan!;
    expect(plan.calls!.every((c) => c.nested)).toBe(true);
    const owner = line.current.participants.find((p) => p.role === 'owner')!;
    const card = tp!.card(owner.node)!;
    expect(card.parentElement).toBe(tp!.stageEl);
    for (const c of plan.calls!)
      expect(card.querySelector(`.md-node[data-node="${c.node}"]`)).not.toBeNull();
    expect(host.querySelectorAll('.md-owner-line')).toHaveLength(0);
    expect(plan.items.filter((i) => i.participant.role === 'owner')).toHaveLength(1);
  });

  test('no wire crosses a card, box or argument card it does not start or end at, and no wire label covers one', async () => {
    let checked = 0;
    const bad: string[] = [];
    for (const name of names) {
      const { model } = await open(name);
      for (let s = 1; s <= model.steps.length; s++) {
        tp!.setStep(s);
        const plan = tp!.plan;
        if (!plan?.box) continue;
        const calls = plan.calls ?? [
          { call: -1, rect: plan.box, nested: plan.nested, calleeBox: plan.calleeBox },
        ];
        const tagOf = (c: { call: number }): string => (c.call < 0 ? 'box' : `box#${c.call}`);
        const callRect = new Map(calls.map((c) => [tagOf(c), c.rect]));
        const inside = (a: Rect, b: Rect): boolean =>
          a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
        const rects: { id: string; r: Rect }[] = [
          ...plan.items.map((i) => ({ id: i.key, r: i.rect })),
          ...calls
            .filter((c) => !c.nested && !c.calleeBox)
            .map((c) => ({ id: tagOf(c), r: c.rect })),
          ...(plan.valuesAll ?? (plan.values ? [plan.values] : [])).map((v, k) => ({
            id: `values ${k}`,
            r: v as Rect,
          })),
        ];
        const hits = (r: Rect, x0: number, y0: number, x1: number, y1: number): boolean =>
          x1 > r.x + 1 && x0 < r.x + r.w - 1 && y1 > r.y + 1 && y0 < r.y + r.h - 1;
        for (const w of plan.wires) {
          checked++;
          const ends = new Set([w.from, w.to]);
          // a wire into a method box nested in an owner's card may cross that card (and only there)
          const hosts = [...ends]
            .map((e) => callRect.get(e))
            .filter((r): r is Rect => r !== undefined);
          const own = (id: string, r: Rect): boolean =>
            ends.has(id) || hosts.some((h) => inside(h, r));
          for (const { id, r } of rects) {
            if (own(id, r)) continue;
            for (let k = 1; k < w.points.length; k++) {
              const [ax, ay] = w.points[k - 1]!;
              const [bx, by] = w.points[k]!;
              if (hits(r, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)))
                bad.push(`${name} ${s}: wire ${w.from}>${w.to} crosses ${id}`);
            }
          }
          const l = w.label;
          if (!l || !(l.type || l.name)) continue;
          const width = l.type.length * 6.6 + l.name.length * 6 + (l.type && l.name ? 4 : 0);
          const x = l.anchor === 'end' ? l.x - width : l.x;
          if (x < 0 || x + width > plan.width + 1 || l.y < 9 || l.y > plan.height)
            bad.push(`${name} ${s}: label of ${w.from}>${w.to} off the canvas`);
          // the text's box, a little inside the 11px line
          for (const { id, r } of rects)
            if (!hosts.some((h) => inside(h, r)) && hits(r, x + 1, l.y - 7, x + width - 1, l.y))
              bad.push(`${name} ${s}: label of ${w.from}>${w.to} covers ${id}`);
        }
      }
    }
    expect(bad.slice(0, 12)).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  }, 240000);

  test('an owner that an earlier call used as an input keeps every call on the stage', async () => {
    const { model, log } = await open('edge_reserved');
    let seen = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      const line = lineStageAt(model, log, s)!;
      if (line.calls.length < 2) continue;
      tp!.setStep(s);
      const plan = tp!.plan!;
      // every call of the group has a box on the stage (a call box or a method box in its owner's card)
      expect(plan.calls?.map((c) => c.node)).toEqual(line.calls.map((c) => c.stage.node));
      for (const c of plan.calls!) {
        const g = host.querySelector(
          `.md-stage-canvas .md-node[data-node="${c.node}"]:not(.md-hidden)`,
        );
        expect(g).not.toBeNull();
      }
      // one current call on the stage, however many places its box is drawn in
      const cur = new Set(
        [...host.querySelectorAll('.md-stage-canvas .md-current')]
          .filter((e) => !e.closest('.md-hidden, [hidden]'))
          .map((e) => e.closest('[data-node]')?.getAttribute('data-node')),
      );
      expect([...cur]).toEqual([line.current.node]);
      expect(
        [...host.querySelectorAll('.md-stage-canvas .md-node.md-current')].filter(
          (e) => !e.closest('.md-hidden, [hidden]'),
        ),
      ).toHaveLength(1);
      expect(host.querySelectorAll('.md-stage-canvas [aria-current="step"]')).toHaveLength(1);
      if (line.calls.some((c, k) => k > 0 && c.stage.participants.some((p) => p.role === 'owner')))
        seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });

  test('edge_line_calls: m.predict twice on one line is one group; no call disappears', async () => {
    const { model, log } = await open('edge_line_calls');
    const nameOf = (id: string): string => {
      const n = model.nodes.find((x) => x.id === id);
      return n && n.kind === 'call' ? n.name : (n?.kind ?? '');
    };
    const lineOf = (s: number): number | null => stageAt(model, log, s)?.line ?? null;
    let predicts = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      const ln = lineStageAt(model, log, s)!;
      tp!.setStep(s);
      // every call of the group so far has its box on the stage
      expect(tp!.plan?.calls ?? ln.calls.slice(0, 1).map(() => null)).not.toBeNull();
      if (ln.calls.length > 1)
        expect(tp!.plan!.calls!.map((c) => c.node)).toEqual(ln.calls.map((c) => c.stage.node));
      for (const c of ln.calls) {
        const callee = c.stage.participants.find((p) => p.role === 'callee');
        const g = host.querySelector(
          `.md-stage-canvas .md-node[data-node="${callee ? callee.node : c.stage.node}"]:not(.md-hidden)`,
        );
        expect(g).not.toBeNull();
      }
      if (lineOf(s) === 11 && nameOf(stageAt(model, log, s)!.node) === 'LinearRegression.predict')
        predicts = Math.max(
          predicts,
          ln.calls.filter((c) => nameOf(c.stage.node).endsWith('predict')).length,
        );
    }
    expect(predicts).toBe(2); // both predicts, the second step's group holds the first
    // the group at the last call of line 11 holds predict, sum, predict, mean in step order
    const last9 = [...model.steps.keys()]
      .map((k) => k + 1)
      .filter((s) => lineOf(s) === 11)
      .pop()!;
    expect(lineStageAt(model, log, last9)!.calls.map((c) => nameOf(c.stage.node))).toEqual([
      'LinearRegression.predict',
      'ndarray.sum',
      'LinearRegression.predict',
      'ndarray.mean',
    ]);
  });

  test('edge_line_calls: statements joined by ; are one group', async () => {
    const { model, log } = await open('edge_line_calls');
    const last = [...model.steps.keys()]
      .map((k) => k + 1)
      .filter((s) => stageAt(model, log, s)?.line === 14)
      .pop()!;
    expect(lineStageAt(model, log, last)!.calls.length).toBeGreaterThan(1);
  });

  test('a loop starts a new group on each pass', async () => {
    const { model, log } = await open('edge_loop');
    for (let s = 2; s <= model.steps.length; s++) {
      const a = stageAt(model, log, s - 1);
      const b = stageAt(model, log, s);
      if (a && b && a.node === b.node) {
        tp!.setStep(s);
        expect(lineStageAt(model, log, s)!.first).toBe(s);
        expect(tp!.plan!.calls?.some((c) => c.node === b.node && !c.current) ?? false).toBe(false);
      }
    }
  });
});

describe('planMoves (pure)', () => {
  const R = (x: number, y: number): Rect => ({ x, y, w: 50, h: 30 });
  test('step forward: shelf to stage; stepping back is the mirror', () => {
    const shelf = new Map([
      ['a', R(0, 100)],
      ['b', R(60, 100)],
      ['c', R(120, 100)],
    ]);
    const stage = new Map([
      ['a', R(10, 20)],
      ['b', R(60, 100)],
      ['n', R(200, 20)],
    ]);
    expect(planMoves(shelf, stage)).toEqual([
      { key: 'a', kind: 'move', dx: -10, dy: 80, phase: 1 },
      { key: 'n', kind: 'enter', dx: 0, dy: 0, phase: 2 },
    ]);
    // back: a goes stage -> shelf, n disappears (no animation), c comes back
    expect(planMoves(stage, shelf)).toEqual([
      { key: 'a', kind: 'move', dx: 10, dy: -80, phase: 1 },
      { key: 'c', kind: 'enter', dx: 0, dy: 0, phase: 2 },
    ]);
  });
  test('a card that only changed size (the stage zoom changed) is animated', () => {
    const b = new Map([['a', { x: 10, y: 20, w: 100, h: 50 }]]);
    const a = new Map([['a', { x: 10, y: 20, w: 60, h: 30 }]]);
    expect(planMoves(b, a)).toEqual([{ key: 'a', kind: 'move', dx: 0, dy: 0, phase: 1 }]);
  });
  test('a shelf card that kept its place in the shelf does not slide when the stage resizes', () => {
    // the whole shelf moved down 40px (the stage grew); a goes shelf -> stage
    const b = new Map([
      ['a', R(0, 100)],
      ['b', R(60, 100)],
    ]);
    const a = new Map([
      ['a', R(10, 20)],
      ['b', R(60, 140)],
    ]);
    const relB = new Map<string, Rect | null>([
      ['a', R(0, 0)],
      ['b', R(60, 0)],
    ]);
    const relA = new Map<string, Rect | null>([
      ['a', null],
      ['b', R(60, 0)],
    ]);
    expect(planMoves(b, a, { before: relB, after: relA })).toEqual([
      { key: 'a', kind: 'move', dx: -10, dy: 80, phase: 2 },
    ]);
    expect(planMoves(b, a).map((m) => m.key)).toEqual(['a', 'b']);
  });
  test('phases: leaving and rearranging cards are phase 1, cards that come onto the stage phase 2', () => {
    // s: on the stage and stays (rearranges), g: stage -> shelf, c: shelf -> stage, n: new
    const before = new Map<string, Rect | null>([
      ['s', R(100, 20)],
      ['g', R(200, 20)],
      ['c', R(0, 400)],
    ]);
    const after = new Map<string, Rect | null>([
      ['s', R(120, 20)],
      ['g', R(0, 400)],
      ['c', R(250, 20)],
      ['n', R(300, 20)],
    ]);
    const rel = {
      before: new Map<string, Rect | null>([
        ['s', null],
        ['g', null],
        ['c', R(0, 0)],
      ]),
      after: new Map<string, Rect | null>([
        ['s', null],
        ['g', R(0, 0)],
        ['c', null],
        ['n', null],
      ]),
    };
    const phase = (m: Map<string, Rect | null>, n: Map<string, Rect | null>, r: typeof rel) =>
      Object.fromEntries(planMoves(m, n, r).map((x) => [x.key, x.phase]));
    expect(phase(before, after, rel)).toEqual({ s: 1, g: 1, c: 2, n: 2 });
    // stepping back is the mirror: what was brought in leaves first, what left comes back last
    const back = phase(after, before, { before: rel.after, after: rel.before });
    expect(back).toEqual({ s: 1, g: 2, c: 1 });
  });
  test('phase 3: outputs that come onto the stage come last; stepping back they leave first', () => {
    // i: input on the shelf, o: output on the shelf (returned again), n: a new object, s: stays
    const shelfAt0 = new Map<string, Rect | null>([
      ['s', R(100, 20)],
      ['i', R(0, 400)],
      ['o', R(60, 400)],
    ]);
    const stageAt1 = new Map<string, Rect | null>([
      ['s', R(100, 20)],
      ['i', R(250, 20)],
      ['o', R(300, 20)],
      ['n', R(350, 20)],
    ]);
    const rel0 = new Map<string, Rect | null>([
      ['s', null],
      ['i', R(0, 0)],
      ['o', R(60, 0)],
    ]);
    const rel1 = new Map<string, Rect | null>([
      ['s', null],
      ['i', null],
      ['o', null],
      ['n', null],
    ]);
    const keys = new Set(['o', 'n']);
    const fwd = planMoves(
      shelfAt0,
      stageAt1,
      { before: rel0, after: rel1 },
      { keys, reverse: false },
    );
    expect(Object.fromEntries(fwd.map((m) => [m.key, [m.kind, m.phase]]))).toEqual({
      i: ['move', 2],
      o: ['move', 3],
      n: ['enter', 3],
    });
    // back: the outputs leave first (n out of sight, o to the shelf), the input follows in phase 1
    const back = planMoves(
      stageAt1,
      shelfAt0,
      { before: rel1, after: rel0 },
      { keys, reverse: true },
    );
    expect(Object.fromEntries(back.map((m) => [m.key, [m.kind, m.phase]]))).toEqual({
      n: ['leave', 0],
      o: ['move', 0],
      i: ['move', 1],
    });
    // an output that was on the stage already (an earlier call of the line made it) is not delayed
    const same = planMoves(
      stageAt1,
      stageAt1,
      { before: rel1, after: rel1 },
      { keys, reverse: false },
    );
    expect(same).toEqual([]);
    // without outputs nothing changes
    expect(
      planMoves(shelfAt0, stageAt1, { before: rel0, after: rel1 }).every((m) => m.phase === 2),
    ).toBe(true);
  });
  test('wire diff (svl-jhe): kept, added and removed by from, to and edge', () => {
    const w = (from: string, to: string, edge: string | null): PlanWire => ({
      edge,
      from,
      to,
      points: [],
      arrow: true,
      label: null,
    });
    const a = w('a', 'b', 'e1');
    const b = w('b', 'c', 'e2');
    const c = w('c', 'd', 'e3');
    const d = diffWires([a, b], [b, c]);
    expect(d.kept).toEqual([b]);
    expect(d.added).toEqual([c]);
    expect(d.removed).toEqual([a]);
    // the same cards under another edge are a different wire; the owner line (no edge) has an identity too
    expect(diffWires([w('a', 'b', 'x')], [w('a', 'b', 'y')]).kept).toEqual([]);
    expect(diffWires([w('a', 'b', null)], [w('a', 'b', null)]).kept).toHaveLength(1);
    // a line's first call is `box` alone and `box#0` in a group: the same wire
    expect(diffWires([w('a', 'box', 'x')], [w('a', 'box#0', 'x')]).kept).toHaveLength(1);
    expect(diffWires([], [])).toEqual({ kept: [], added: [], removed: [] });
  });
  test('creation flourish (svl-2db): only new cards of a forward step', () => {
    const R = (x: number, y: number): Rect => ({ x, y, w: 50, h: 30 });
    const shelf0 = new Map<string, Rect | null>([
      ['i', R(0, 0)],
      ['o', R(60, 0)],
      ['n', null],
    ]);
    const stage1 = new Map<string, Rect | null>([
      ['i', R(200, 100)],
      ['o', R(300, 100)],
      ['n', R(400, 100)],
    ]);
    const rel0 = new Map<string, Rect | null>([
      ['i', R(0, 0)],
      ['o', R(60, 0)],
      ['n', null],
    ]);
    const rel1 = new Map<string, Rect | null>([
      ['i', null],
      ['o', null],
      ['n', null],
    ]);
    const keys = new Set(['o', 'n']);
    const fwd = planMoves(shelf0, stage1, { before: rel0, after: rel1 }, { keys, reverse: false });
    // n is new; o was on the shelf already and just flies in; i is an input
    expect([...planCreations(fwd, false)]).toEqual(['n']);
    const back = planMoves(stage1, shelf0, { before: rel1, after: rel0 }, { keys, reverse: true });
    expect(planCreations(back, true).size).toBe(0);
    expect(planCreations([], false).size).toBe(0);
  });
  test('cards that stay put or are not visible do not move', () => {
    const b = new Map([['a', R(0, 0)]]);
    const a = new Map([
      ['a', R(0.4, 0)],
      ['z', null],
    ]);
    expect(planMoves(b, a)).toEqual([]);
  });
});

describe('animation', () => {
  type Stub = { animate?: unknown };
  const proto = HTMLElement.prototype as unknown as Stub;
  const svgProto = SVGElement.prototype as unknown as Stub;
  let calls: { el: Element; frames: Keyframe[]; opts?: KeyframeAnimationOptions }[] = [];
  let cancelled = 0;
  const realRect = Element.prototype.getBoundingClientRect;
  const realMM = window.matchMedia;
  const setup = (reduced: boolean): void => {
    calls = [];
    cancelled = 0;
    const animate = function (
      this: Element,
      frames: Keyframe[],
      opts?: KeyframeAnimationOptions,
    ): unknown {
      calls.push({ el: this, frames, opts });
      return { cancel: () => cancelled++ };
    };
    proto.animate = animate;
    svgProto.animate = animate;
    // a card on the stage is at (left, top) in the canvas, one on the shelf is elsewhere
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (!(this instanceof HTMLElement) || !this.matches('.md-card, .md-chipcard'))
        return new DOMRect(0, 0, 10, 10);
      return this.parentElement?.classList.contains('md-stage-canvas')
        ? new DOMRect(
            500 + parseFloat(this.style.left || '0'),
            parseFloat(this.style.top || '0'),
            50,
            30,
          )
        : new DOMRect(10, 400, 50, 30);
    };
    window.matchMedia = ((q: string) => ({ matches: reduced && q.includes('reduce') })) as never;
  };
  afterEach(() => {
    delete proto.animate;
    delete svgProto.animate;
    Element.prototype.getBoundingClientRect = realRect;
    window.matchMedia = realMM;
  });
  /** The first step whose stage uses a card that is on the shelf the step before. */
  const usesShelf = async (): Promise<number> => {
    const { model, log } = await open('golden_linreg');
    for (let s = 2; s <= model.steps.length; s++) {
      const st = stageAt(model, log, s);
      const prev = new Set(stageAt(model, log, s - 1)?.participants.map((p) => p.node));
      const sh = new Set(
        shelfAt(model, s - 1)
          .map((e) => e.node)
          .filter((n) => !prev.has(n)),
      );
      if (st?.participants.some((p) => p.kind !== 'chip' && sh.has(p.node))) return s;
    }
    throw new Error('no such step');
  };
  const tx = (c: { frames: Keyframe[] }): number =>
    parseFloat(String(c.frames[0]!.transform).slice('translate('.length));
  const isMove = (c: { frames: Keyframe[] }): boolean =>
    String(c.frames[0]!.transform).startsWith('translate(');

  test('a single step animates cards with transforms, back plays the reverse, a new step finishes it', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    expect(calls).toHaveLength(0);
    tp!.setStep(s, { animate: true });
    const moved = calls.filter((c) => c.el.matches('.md-card') && isMove(c));
    expect(moved.length).toBeGreaterThan(0);
    for (const m of moved) expect(m.frames[1]).toEqual({ transform: 'none' }); // transforms only
    const first = calls.length;
    tp!.setStep(s - 1, { animate: true }); // the running animations are finished first
    expect(cancelled).toBe(first);
    const back = calls.slice(first).filter((c) => c.el.matches('.md-card') && isMove(c));
    expect(back.length).toBeGreaterThan(0);
    const same = back.find((b) => moved.some((m) => m.el === b.el))!;
    const fwd = moved.find((m) => m.el === same.el)!;
    expect(Math.sign(tx(same))).toBe(-Math.sign(tx(fwd)));
  });
  test('two phases: later cards wait for the first phase, wires fade in after the last', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    tp!.setStep(s, { animate: true });
    const cardCalls = calls.filter(
      (c) => c.el.matches('.md-card, .md-chipcard') && !c.frames.some((f) => f.boxShadow),
    );
    const delays = cardCalls.map((c) => Number(c.opts?.delay ?? 0));
    for (const d of delays) expect([0, MOVE_MS, 2 * MOVE_MS]).toContain(d);
    const last = Math.max(...delays);
    const wires = calls.filter((c) => c.el instanceof SVGElement && c.el.matches('[data-wire]'));
    expect(wires.length).toBeGreaterThan(0);
    for (const w of wires) expect(Number(w.opts?.delay ?? 0)).toBeGreaterThanOrEqual(last);
    // nothing is left half-way: the next step finishes every animation
    const n = calls.length;
    tp!.setStep(s - 1);
    expect(cancelled).toBeGreaterThan(0);
    expect(calls).toHaveLength(n);
  });
  /** The keys of the cards (and chips) that are outputs or created objects of a step's call. */
  const outputKeysAt = (
    model: Parameters<typeof stageAt>[0],
    log: Parameters<typeof stageAt>[1],
    s: number,
  ): Set<string> => {
    const st = stageAt(model, log, s);
    return new Set(
      (st?.participants ?? [])
        .filter((p) => p.role === 'output' || p.role === 'created')
        .map((p) => (p.kind === 'chip' ? `chip:${p.edge ?? p.node}` : p.node)),
    );
  };
  const delayOfCard = (key: string): number | undefined => {
    const w = tp!.card(key) ?? host.querySelector<HTMLElement>(`[data-card="${key}"]`);
    const c = calls.find((x) => x.el === w);
    return c ? Number(c.opts?.delay ?? 0) : undefined;
  };
  test('outputs are animated last: after every input card, from the call box, mirrored on step back', async () => {
    setup(false);
    const { model, log } = await open('golden_linreg');
    let checked = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      const outs = outputKeysAt(model, log, s);
      const ins = new Set(
        (stageAt(model, log, s)?.participants ?? [])
          .filter((p) => p.role !== 'output' && p.role !== 'created' && p.kind !== 'chip')
          .map((p) => p.node),
      );
      tp!.setStep(s - 1);
      calls = [];
      tp!.setStep(s, { animate: true });
      const outDelays = [...outs].map(delayOfCard).filter((d): d is number => d !== undefined);
      const inDelays = [...ins]
        .filter((k) => !outs.has(k))
        .map(delayOfCard)
        .filter((d): d is number => d !== undefined);
      if (outDelays.length && inDelays.length) {
        checked++;
        expect(Math.min(...outDelays)).toBeGreaterThanOrEqual(Math.max(...inDelays) + MOVE_MS);
      }
      // stepping back: the outputs' own animations (if any) start before every other card's
      calls = [];
      tp!.setStep(s - 1, { animate: true });
      const gone = [...outs].map(delayOfCard).filter((d): d is number => d !== undefined);
      const rest = [...ins]
        .filter((k) => !outs.has(k))
        .map(delayOfCard)
        .filter((d): d is number => d !== undefined);
      if (gone.length && rest.length)
        expect(Math.max(...gone)).toBeLessThanOrEqual(Math.min(...rest));
    }
    expect(checked).toBeGreaterThan(0);
  });
  test('an output emerges from the call box: it starts at the box centre and scaled down', async () => {
    setup(false);
    const { model, log } = await open('golden_linreg');
    let seen = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      tp!.setStep(s - 1);
      calls = [];
      tp!.setStep(s, { animate: true });
      for (const key of outputKeysAt(model, log, s)) {
        const w = tp!.card(key) ?? host.querySelector<HTMLElement>(`[data-card="${key}"]`);
        const c = calls.find((x) => x.el === w && x.frames[0]!.opacity === 0);
        if (c && Number(c.opts?.delay ?? 0) > 0) {
          if (String(c.frames[0]!.transform).includes('scale(0.3)')) seen++;
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
  test('MOVE_MS is 325, a flying card is lifted above everything and restored afterwards', async () => {
    expect(MOVE_MS).toBe(325);
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    tp!.setStep(s, { animate: true });
    const moved = calls.filter((c) => c.el.matches('.md-card') && isMove(c));
    expect(moved.length).toBeGreaterThan(0);
    for (const m of moved) {
      const w = m.el as HTMLElement;
      expect(w.style.zIndex).toBe(String(FLY_Z));
      expect(w.style.position).toBe('fixed');
    }
    tp!.setStep(s - 1, { animate: true }); // finishes: styles restored, then new flights start
    tp!.setStep(s - 1); // snap: nothing in flight
    for (const w of host.querySelectorAll<HTMLElement>('.md-card, .md-chipcard')) {
      expect(w.style.zIndex).toBe('');
      expect(w.style.position === '' || w.style.position === 'absolute').toBe(true);
    }
    expect(host.querySelector('.md-fly-ph')).toBeNull();
  });

  test('snap: no animation by default, with animate:false, or under prefers-reduced-motion', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    tp!.setStep(s);
    tp!.setStep(s - 1, { animate: false });
    expect(calls).toHaveLength(0);
    tp!.destroy();
    tp = undefined;
    setup(true);
    await usesShelf();
    tp!.setStep(s - 1);
    tp!.setStep(s, { animate: true });
    expect(calls).toHaveLength(0);
  });
  test('cards() measures the layout box of a card that is mid-animation', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    const offs = { left: 7, top: 9 };
    const defs: [string, number][] = [
      ['offsetLeft', offs.left],
      ['offsetTop', offs.top],
      ['offsetWidth', 50],
      ['offsetHeight', 30],
    ];
    for (const [k, v] of defs)
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v });
    try {
      tp!.setStep(s, { animate: true });
      expect(calls.length).toBeGreaterThan(0);
      const onShelf = tp!.cards().find((c) => c.where === 'shelf' && c.shelf)!;
      // the stubbed drawn rect is (10, 400); the layout box is the offsets (host's own offsets cancel)
      expect(onShelf.shelf).toEqual({ x: 0, y: 0, w: 50, h: 30 });
    } finally {
      for (const [k] of defs)
        delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
    }
  });
  test('the old wires fade out as a ghost layer, every wire of the new step fades in at the end', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    const old = host.querySelectorAll('.md-stage-canvas [data-wire]').length;
    tp!.setStep(s, { animate: true });
    const ghost = host.querySelector(
      '.md-stage-canvas g[aria-hidden="true"][pointer-events="none"]',
    );
    if (old > 0) expect(ghost).not.toBeNull();
    // the ghost carries no data-wire/data-edge: it is neither hit-tested nor counted
    expect(ghost?.querySelector('[data-wire], [data-edge]') ?? null).toBeNull();
    const faded = calls.filter((c) => c.el instanceof SVGElement && c.el.hasAttribute('data-wire'));
    // a wire that draws (svl-2db) holds back its arrowhead until the end of the draw
    for (const c of faded)
      expect(c.frames.map((f) => f.opacity)).toEqual(c.frames.length === 3 ? [0, 0, 1] : [0, 1]);
    tp!.setStep(s - 1); // snap: the ghost is gone
    expect(
      host.querySelector('.md-stage-canvas g[aria-hidden="true"][pointer-events="none"]'),
    ).toBeNull();
  });
  test('wires kept between two steps of a line stay steady (svl-jhe): never faded, a moved one is held then swapped', async () => {
    setup(false);
    let kept = 0;
    for (const name of ['edge_line_calls', 'edge_fit_chain', 'golden_linreg']) {
      const { model, log } = await open(name);
      for (let s = 2; s <= model.steps.length; s++) {
        const prevLn = lineStageAt(model, log, s - 1);
        const ln = lineStageAt(model, log, s);
        if (!ln || !prevLn || ln.calls.length < 2 || ln.line !== prevLn.line) continue;
        tp!.setStep(s - 1);
        const before = new Map<string, string>();
        for (const e of host.querySelectorAll('.md-stage-canvas g[data-wid]'))
          before.set(e.getAttribute('data-wid')!, e.querySelector('path')!.getAttribute('d')!);
        calls = [];
        tp!.setStep(s, { animate: true });
        const hold = host.querySelector(
          '.md-stage-canvas g[aria-hidden="true"][pointer-events="none"]',
        );
        for (const e of host.querySelectorAll('.md-stage-canvas g[data-wid]')) {
          const id = e.getAttribute('data-wid')!;
          if (!before.has(id)) continue;
          kept++;
          const mine = calls.filter((c) => c.el === e);
          const moved = before.get(id) !== e.querySelector('path')!.getAttribute('d');
          if (!moved) expect(mine).toHaveLength(0);
          else {
            // hidden only while its old drawing is held at full opacity
            expect(hold).not.toBeNull();
            for (const c of mine) expect(c.frames.map((f) => f.opacity)).toEqual([0, 0]);
          }
        }
        // finishing restores everything: no held drawing is left behind
        tp!.setStep(s);
        expect(
          host.querySelectorAll('.md-stage-canvas g[aria-hidden="true"][pointer-events="none"]'),
        ).toHaveLength(0);
      }
    }
    expect(kept).toBeGreaterThan(0);
  });
  const heldLayers = (): number =>
    host.querySelectorAll('.md-stage-canvas g[aria-hidden="true"][pointer-events="none"]').length;
  test('kept wires, stepping back and with reduced motion (svl-jhe)', async () => {
    let checked = 0;
    for (const reduced of [false, true]) {
      setup(reduced);
      for (const name of ['edge_line_calls', 'edge_fit_chain', 'golden_linreg']) {
        const { model, log } = await open(name);
        for (let s = 2; s <= model.steps.length; s++) {
          const a = lineStageAt(model, log, s - 1);
          const b = lineStageAt(model, log, s);
          if (!a || !b || b.calls.length < 2 || a.line !== b.line) continue;
          tp!.setStep(s);
          const ids = new Set(
            [...host.querySelectorAll('.md-stage-canvas g[data-wid]')].map((e) =>
              e.getAttribute('data-wid')!,
            ),
          );
          calls = [];
          tp!.setStep(s - 1, { animate: true });
          for (const e of host.querySelectorAll('.md-stage-canvas g[data-wid]')) {
            if (!ids.has(e.getAttribute('data-wid')!)) continue;
            checked++;
            // a wire on both stages never fades in
            for (const c of calls.filter((x) => x.el === e))
              expect(c.frames.map((f) => f.opacity)).toEqual([0, 0]);
          }
          if (reduced) {
            expect(calls.filter((c) => c.el instanceof SVGElement)).toHaveLength(0);
            expect(heldLayers()).toBe(0);
          }
          tp!.setStep(s); // a snap settles everything
          expect(heldLayers()).toBe(0);
          if (typeof document.getAnimations === 'function')
            expect(document.getAnimations()).toHaveLength(0);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
  test('owner wires (no edge) are kept only within one line group (svl-jhe)', () => {
    const own = { edge: null, from: 'm', to: 'box', points: [], arrow: false, label: null };
    expect(diffWires([own], [own], 'fitA', 'fitA').kept).toHaveLength(1);
    expect(diffWires([own], [own], 'fitA', 'predictB').kept).toHaveLength(0);
    // an edge wire does not depend on the group
    const e = { ...own, edge: 'e1', arrow: true };
    expect(diffWires([e], [e], 'fitA', 'predictB').kept).toHaveLength(1);
  });
  test('creation flourish (svl-2db): forward steps only, never on snaps, reverse or reduced motion', async () => {
    const { model } = await open('golden_linreg');
    const ringed = (cs: typeof calls): number =>
      cs.filter((c) => c.frames.some((f) => f.boxShadow)).length;
    const drawn = (cs: typeof calls): number =>
      cs.filter((c) => c.frames.some((f) => f.strokeDashoffset !== undefined)).length;
    let found = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      setup(false);
      tp!.setStep(s - 1);
      tp!.setStep(s, { animate: true });
      const rings = ringed(calls);
      if (rings === 0) continue;
      found++;
      expect(drawn(calls)).toBeLessThanOrEqual(rings * 4);
      // a wire draws only into a card that gets the ring (a created one), not one that flew in plain
      const ringedEls = new Set(
        calls.filter((c) => c.frames.some((f) => f.boxShadow)).map((c) => c.el),
      );
      for (const c of calls.filter((x) => x.frames.some((f) => f.strokeDashoffset !== undefined))) {
        const to = c.el.parentElement?.getAttribute('data-wire')?.split('>')[1] ?? '';
        expect(ringedEls.has(tp!.card(to)!)).toBe(true);
      }
      // the ring starts after the card has landed
      for (const c of calls.filter((x) => x.frames.some((f) => f.boxShadow)))
        expect(Number(c.opts?.delay ?? 0)).toBeGreaterThanOrEqual(MOVE_MS);
      // stepping back: plain mirrored reverse
      const n = calls.length;
      tp!.setStep(s - 1, { animate: true });
      expect(ringed(calls.slice(n))).toBe(0);
      expect(drawn(calls.slice(n))).toBe(0);
      // a snap and a reduced-motion step animate nothing
      const m = calls.length;
      tp!.setStep(s);
      expect(calls).toHaveLength(m);
      setup(true);
      tp!.setStep(s - 1);
      tp!.setStep(s, { animate: true });
      expect(calls).toHaveLength(0);
      break;
    }
    expect(found).toBeGreaterThan(0);
  });
  test('focus stays on a card that moved to the stage', async () => {
    setup(false);
    const s = await usesShelf();
    tp!.setStep(s - 1);
    const stageKeys = new Set(
      stageAt(
        buildGraph(readLog('golden_linreg'), { expanded: new Set() }),
        readLog('golden_linreg'),
        s,
      )!
        .participants.filter((p) => p.kind !== 'chip')
        .map((p) => p.node),
    );
    const card = [...host.querySelectorAll<HTMLElement>('.md-shelf .md-card')].find(
      (c) => !c.hidden && stageKeys.has(c.dataset.card!),
    )!;
    const g = card.querySelector<HTMLElement>('.md-node')!;
    g.focus();
    expect(document.activeElement).toBe(g);
    tp!.setStep(s, { animate: true });
    expect(tp!.card(card.dataset.card!)!.parentElement).toBe(tp!.stageEl);
    expect(document.activeElement).toBe(g);
  });
});

describe('value cards (svl-o6m)', () => {
  const card = (id: string): HTMLElement | null =>
    host.querySelector(`.md-card[data-card="${id}"]`);

  test('golden_linreg: r2 is an output on the stage at its call', async () => {
    const { model } = await open('golden_linreg');
    tp!.setStep(model.steps.length);
    const c = card('val:r2:0')!;
    expect(c.parentElement).toBe(tp!.stageEl);
    expect(c.hidden).toBe(false);
    const box = c.querySelector<HTMLElement>('.md-vcard')!;
    expect(box.textContent).toBe('r2 = 0.4162894314248661');
    expect(box.getAttribute('aria-label')).toContain('value r2 = 0.4162894314248661, float');
    expect(box.getAttribute('aria-label')).toContain('output of');
    // stepping again does not pile up the role suffix
    tp!.setStep(model.steps.length);
    expect(box.getAttribute('aria-label')!.match(/output of/g)).toHaveLength(1);
    // no inline duplicate of the value
    expect(host.querySelector('.md-stage-value')).toBeNull();
    // the shelf keeps its place for it while it is away
    expect(slot('val:r2:0').dataset.state).toBe('stage');
  });

  test('the end of the run: the card is on the shelf; the wire to it is drawn while on the stage', async () => {
    const { model } = await open('edge_values');
    const s = model.steps.length;
    tp!.setStep(s);
    const z = tp!.cards().find((c) => c.node === 'val:z:0')!;
    expect(z.where).toBe('stage'); // made by the last call
    const m = tp!.cards().find((c) => c.node === 'val:n:0')!;
    expect(m.where).toBe('shelf');
    expect(card('val:n:0')!.parentElement!.matches('.md-slot')).toBe(true);
    expect(visible('.md-wire').length).toBeGreaterThan(0);
  });

  test('a rebound name is another card; names that share a value share a card', async () => {
    const { model, log } = await open('edge_values');
    const sum = log.events.find((e) => e.name === 'ndarray.sum')!;
    const max = log.events.find((e) => e.name === 'ndarray.max')!;
    tp!.setStep(model.steps.indexOf(sum.i) + 1);
    expect(card('val:n:0')!.parentElement).toBe(tp!.stageEl);
    tp!.setStep(model.steps.indexOf(max.i) + 1);
    // n = a.max(): the new n is made on the stage; the old value (held by n and m) waits on the shelf as one card
    expect(card('val:n:1')!.parentElement).toBe(tp!.stageEl);
    expect(slot('val:n:0').dataset.state).toBe('shelf');
    expect(slot('val:n:0').querySelector('.md-vcard')!.textContent).toBe('n, m = 6');
    expect(host.querySelector('[data-card="val:m:0"]')).toBeNull();
    // add(m, m): one card for both ports, two wires, and it says m now that n is rebound
    const add = log.events.find((e) => e.name === 'add')!;
    tp!.setStep(model.steps.indexOf(add.i) + 1);
    expect(host.querySelectorAll('.md-card[data-card="val:n:0"]')).toHaveLength(1);
    expect(card('val:n:0')!.parentElement).toBe(tp!.stageEl);
    expect(card('val:n:0')!.querySelector('.md-vcard')!.textContent).toBe('m = 6');
    expect(tp!.plan!.items.filter((i) => i.key === 'val:n:0')).toHaveLength(1);
    expect(tp!.plan!.wires.filter((w) => w.from === 'val:n:0')).toHaveLength(2);
    expect(card('val:c:0')!.parentElement).toBe(tp!.stageEl);
    expect(slot('val:n:1').dataset.state).toBe('hidden'); // replaced by `n += 1`
  });

  test('keyboard: a value card is one roving focus target with its own name', async () => {
    const { model } = await open('edge_values');
    tp!.setStep(model.steps.length);
    const stops = [...host.querySelectorAll('.md-shelf [tabindex="0"]')].filter(
      (e) => !e.closest('[hidden]'),
    );
    expect(stops).toHaveLength(1);
    const labels = visible('.md-vcard').map((e) => e.getAttribute('aria-label'));
    expect(new Set(labels).size).toBe(labels.length);
    for (const l of labels) expect(l).toMatch(/^value /);
  });
});

describe('a compact stage (svl-17v)', () => {
  /** The zoom the stage gets in a pane of about 600 x 700 px (a 1440 x 900 window), as `fitStage` computes it. */
  const zoomOf = (w: number, h: number): number => Math.min(1, 600 / w, 700 / h);
  const overlap = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;

  test('long lines fit the pane (the acceptance steps, and the Pipeline example)', async () => {
    // before the left-to-right layout these were 2042, 2362 and 1570 px tall (svl-17v), then top-to-bottom bands
    const cases: [string, number, number][] = [
      ['edge_nosig', 18, 0.85],
      ['edge_mpl', 11, 0.75],
      ['edge_dict_models', 10, 0.75],
      ['edge_pipeline', 14, 0.85],
    ];
    for (const [name, step, minZoom] of cases) {
      await open(name);
      tp!.setStep(step);
      const plan = tp!.plan!;
      expect(plan.calls!.length).toBeGreaterThan(1);
      expect(zoomOf(plan.width, plan.height)).toBeGreaterThanOrEqual(minZoom);
      tp!.destroy();
      host.remove();
    }
  });

  test('every fixture step reads left to right: no wire ends left of where it starts, no box overlaps another, the plan is deterministic and as big as what is painted', async () => {
    let wires = 0;
    let slowest = 0;
    for (const name of names) {
      const { model } = await open(name);
      for (let s = 1; s <= model.steps.length; s++) {
        const t0 = performance.now();
        tp!.setStep(s);
        slowest = Math.max(slowest, performance.now() - t0);
        const plan = tp!.plan;
        if (!plan) continue;
        const at = `${name} step ${s}`;
        for (const w of plan.wires) {
          wires++;
          const xs = w.points.map(([x]) => x);
          // no segment runs leftward, so no wire does
          for (let k = 1; k < xs.length; k++)
            if (xs[k]! < xs[k - 1]! - 0.5) throw new Error(`${at}: ${w.from}>${w.to} runs back`);
          for (const [x, y] of w.points)
            expect(x >= 0 && y >= 0 && x <= plan.width && y <= plan.height).toBe(true);
        }
        const rects: [string, Rect][] = plan.items.map((i) => [i.key, i.rect]);
        for (const [k, c] of (plan.calls ?? []).entries())
          if (!c.nested && !c.calleeBox) rects.push([`box#${k}`, c.rect]);
        if (!plan.calls && plan.box && !plan.nested && !plan.calleeBox)
          rects.push(['box', plan.box]);
        for (const [k, v] of (plan.valuesAll ?? (plan.values ? [plan.values] : [])).entries())
          rects.push([`values ${k}`, v]);
        for (let i = 0; i < rects.length; i++) {
          const [ka, ra] = rects[i]!;
          expect(ra.x >= 0 && ra.y >= 0).toBe(true);
          expect(ra.x + ra.w).toBeLessThanOrEqual(plan.width);
          expect(ra.y + ra.h).toBeLessThanOrEqual(plan.height);
          for (let j = i + 1; j < rects.length; j++)
            if (overlap(ra, rects[j]![1])) throw new Error(`${at}: ${ka} overlaps ${rects[j]![0]}`);
        }
        const again = JSON.stringify(plan);
        tp!.setStep(s);
        expect(JSON.stringify(tp!.plan)).toBe(again);
        const svg = host.querySelector('svg.md-stage-wires')!;
        expect([svg.getAttribute('width'), svg.getAttribute('height')]).toEqual([
          String(plan.width),
          String(plan.height),
        ]);
      }
    }
    expect(wires).toBeGreaterThan(200);
    expect(slowest).toBeLessThan(500); // a few ms in a browser; jsdom's DOM work dominates here
  }, 240000);

  test('a call that changes an object it also takes in ends in a short stub, not a wire back', () => {
    const base = {
      kind: 'instance',
      object: null,
      token: null,
      port: null,
      changed: true,
    } as const;
    const plan = planStage(
      {
        node: 'c1',
        kind: 'call',
        execution: null,
        i: 3,
        line: 4,
        error: null,
        failed: false,
        dropped: 0,
        participants: [
          { ...base, role: 'input', node: 'x', param: 'a', edge: 'e1' },
          { ...base, role: 'output', node: 'x', param: '0', edge: 'e2' },
        ],
        values: [],
      },
      () => ({ w: 100, h: 50 }),
      { w: 140, h: 60 },
      () => false,
      undefined,
      null,
      { nameOf: () => 'df' },
    );
    expect(plan.items).toHaveLength(1);
    const stub = plan.wires.find((w) => w.stub)!;
    expect(stub.to).toBe('x');
    expect(stub.points).toHaveLength(2);
    expect(stub.points[0]![0]).toBe(plan.box!.x + plan.box!.w);
    expect(stub.points[1]![0]).toBeGreaterThan(stub.points[0]![0]);
    expect(stub.points[1]![0]).toBeLessThanOrEqual(plan.width);
    expect(stub.label!.name).toBe('changes df');
  });

  test('the wires of earlier calls are quieter', async () => {
    const { model } = await open('edge_nosig');
    tp!.setStep(model.steps.length);
    expect(host.querySelectorAll('.md-stage-wires .md-past-wire').length).toBeGreaterThan(0);
    tp!.setStep(1);
    expect(host.querySelectorAll('.md-past-wire')).toHaveLength(0);
  });

  test('no card, call box or value of a line overlaps another, and every card is on the canvas', async () => {
    let checked = 0;
    for (const name of names) {
      const { model } = await open(name);
      for (let s = 1; s <= model.steps.length; s++) {
        tp!.setStep(s);
        const plan = tp!.plan;
        if (!plan?.calls) continue;
        checked++;
        const rects: [string, Rect][] = plan.items.map((i) => [i.key, i.rect]);
        for (const c of plan.calls)
          if (!c.nested && !c.calleeBox) rects.push([`box#${c.call}`, c.rect]);
        for (const v of plan.valuesAll ?? [])
          rects.push(['values', { x: v.x, y: v.y, w: v.w, h: v.h }]);
        for (let i = 0; i < rects.length; i++) {
          const [ka, ra] = rects[i]!;
          expect(ra.x).toBeGreaterThanOrEqual(0);
          expect(ra.y).toBeGreaterThanOrEqual(0);
          expect(ra.x + ra.w).toBeLessThanOrEqual(plan.width);
          expect(ra.y + ra.h).toBeLessThanOrEqual(plan.height);
          for (let j = i + 1; j < rects.length; j++) {
            const [kb, rb] = rects[j]!;
            // a nested method box lies inside its owner's card by design; values sit beside boxes
            if (overlap(ra, rb)) throw new Error(`${name} step ${s}: ${ka} overlaps ${kb}`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  }, 120000);

  test('an object two bands share takes no room on the band that only uses it (stubs)', async () => {
    // edge_mpl step 11 chains calls through temporaries: each one is drawn once, as its call's output
    const { model, log } = await open('edge_mpl');
    tp!.setStep(11);
    const plan = tp!.plan!;
    const line = lineStageAt(model, log, 11)!;
    expect(plan.items.length).toBeLessThan(
      line.calls.reduce((a, c) => a + c.stage.participants.length, 0),
    );
    const keys = new Set(plan.items.map((i) => i.key));
    expect(keys.size).toBe(plan.items.length);
    // the wires are unchanged by the layout: one per edge of each call, ending at the cards or call boxes
    const tags = new Set(plan.calls!.map((c) => `box#${c.call}`));
    for (const w of plan.wires) {
      expect(keys.has(w.from) || tags.has(w.from)).toBe(true);
      expect(keys.has(w.to) || tags.has(w.to)).toBe(true);
    }
  });

  test('currentFocus is the current call and the cards that belong to it', async () => {
    const { model } = await open('edge_nosig');
    tp!.setStep(model.steps.length);
    const plan = tp!.plan!;
    const f = currentFocus(plan)!;
    const cur = plan.calls!.find((c) => c.current)!;
    expect(f.x).toBeLessThanOrEqual(cur.rect.x);
    expect(f.y).toBeLessThanOrEqual(cur.rect.y);
    expect(f.x + f.w).toBeGreaterThanOrEqual(cur.rect.x + cur.rect.w);
    expect(f.y + f.h).toBeGreaterThanOrEqual(cur.rect.y + cur.rect.h);
    expect(f.y + f.h).toBeLessThanOrEqual(plan.height);
    tp!.setStep(1);
    expect(currentFocus(tp!.plan)).toBeNull(); // one call: shown from the top
  });

  test('earlier calls of the line are quieter than the current one', async () => {
    const { model } = await open('edge_nosig');
    tp!.setStep(model.steps.length);
    const plan = tp!.plan!;
    const cur = plan.calls!.find((c) => c.current)!;
    const past = plan.items.filter((i) => i.call !== undefined && i.call < cur.call);
    expect(past.length).toBeGreaterThan(0);
    expect(host.querySelectorAll('.md-past').length).toBeGreaterThan(0);
    for (const i of plan.items.filter((i) => i.call === cur.call)) {
      const el = tp!.card(i.key) ?? host.querySelector(`[data-card="${CSS.escape(i.key)}"]`);
      expect(el?.classList.contains('md-past')).toBe(false);
    }
    tp!.setStep(1);
    expect(host.querySelectorAll('.md-past').length).toBe(0);
  });

  test('capAttrRows keeps a card to MAX_CARD_ROWS rows, as wide as its widest row', () => {
    const rows = Array.from({ length: 15 }, (_, k) => `attr${k} float`);
    rows[12] = 'a_very_long_attribute_name ndarray';
    const out = capAttrRows({ a: rows, b: ['x 1', 'y 2'] });
    expect(out.a).toHaveLength(MAX_CARD_ROWS);
    expect(out.a![MAX_CARD_ROWS - 1]).toBe('a_very_long_attribute_name ndarray');
    expect(out.b).toEqual(['x 1', 'y 2']);
  });

  test('an instance card shows at most MAX_CARD_ROWS rows, and keeps the changed attributes in view', async () => {
    const { model } = await open('edge_dict_models');
    let cut = 0;
    for (let s = 1; s <= model.steps.length; s++) {
      tp!.setStep(s);
      for (const card of visible('.md-card')) {
        const rows = [...card.querySelectorAll('.md-attr')].filter(
          (r) => !r.classList.contains('md-hidden'),
        );
        expect(rows.length).toBeLessThanOrEqual(MAX_CARD_ROWS);
        if (rows.some((r) => /… \d+ more/.test(r.textContent ?? ''))) {
          cut++;
          // the step's changes are among the rows shown, even though the first rows are others
          if (card.querySelector('.md-attr.md-changed')) expect(rows.length).toBe(MAX_CARD_ROWS);
        }
      }
    }
    expect(cut).toBeGreaterThan(0);
    tp!.setStep(11);
    expect(host.querySelector('.md-attr.md-changed')).not.toBeNull();
  });

  test('a shelf placeholder is one line tall and as wide as its name', async () => {
    const { model } = await open('golden_linreg');
    tp!.setStep(model.steps.length);
    const phs = [...host.querySelectorAll<HTMLElement>('.md-slot-ph')].filter((p) => !p.hidden);
    expect(phs.length).toBeGreaterThan(0);
    for (const ph of phs) {
      expect(parseFloat(ph.style.height)).toBe(PH_MAX_H);
      const name = ph.querySelector('.md-slot-ph-name')!.textContent!;
      expect(parseFloat(ph.style.width)).toBeGreaterThanOrEqual(name.length * 7);
    }
  });
});

describe('the box under the editor cursor (svl-sft)', () => {
  const hovered = (root: Element): string[] =>
    [...root.querySelectorAll('.md-node.md-cursor')].map((g) => g.getAttribute('data-node') ?? '');

  test('every step: at most the drawn boxes of that node are marked, kept across steps, cleared by null', async () => {
    const { model, log } = await open('golden_linreg');
    const fit = model.nodes.find((n) => n.kind === 'call' && /fit$/.test(n.name))!;
    const inst = model.nodes.find((n) => n.kind === 'instance')!;
    for (const id of [fit.id, inst.id]) {
      tp!.hover(id);
      let marked = 0;
      for (let s = 0; s <= model.steps.length; s++) {
        tp!.setStep(s);
        expect(tp!.step).toBe(s);
        for (const g of host.querySelectorAll('.md-node.md-cursor')) {
          expect(g.getAttribute('data-node')).toBe(id);
          expect(g.closest('[hidden], .md-hidden')).toBeNull();
          marked++;
        }
      }
      expect(marked, id).toBeGreaterThan(0);
    }
    tp!.setStep(0); // before the first step nothing is drawn
    expect(hovered(host)).toEqual([]);
    tp!.setStep(model.steps.length);
    const focused = document.activeElement;
    tp!.hover(fit.id);
    expect(hovered(host)).toContain(fit.id);
    expect(hovered(host)).not.toContain(inst.id);
    // a ring of its own, outside the focus ring, which stays as it was
    const box = host.querySelector('.md-node.md-cursor')!;
    expect(box.querySelectorAll(':scope > .md-cursor-ring').length).toBe(1);
    expect(box.querySelectorAll(':scope > .md-focus-ring').length).toBe(1);
    expect(document.activeElement).toBe(focused);
    tp!.hover(null);
    expect(hovered(host)).toEqual([]);
    expect(host.querySelector('.md-cursor-ring')).toBeNull();
    tp!.hover('no-such-node');
    expect(hovered(host)).toEqual([]);
    expect(log.events.length).toBeGreaterThan(0);
  });
});

describe('review of the left-to-right layout (svl-waq)', () => {
  test('a method that takes its own owner gets a box of its own, and nothing throws', async () => {
    const error = vi.spyOn(console, 'error');
    const { model, log } = await open('edge_self_arg');
    const seen = new Map<string, boolean>();
    for (let s = 1; s <= model.steps.length; s++) {
      tp!.setStep(s);
      const st = stageAt(model, log, s);
      const n = model.nodes.find((x) => x.id === st?.node);
      if (n?.kind !== 'call' || !/\.(add|corr|dot|merge)$/.test(n.name)) continue;
      const plan = tp!.plan!;
      const owner = st!.participants.find((p) => p.role === 'owner');
      const cur = plan.calls?.find((c) => c.current);
      // the same object as owner and argument: a box of its own, wired from the one card
      if (st!.participants.some((p) => p.role === 'input' && p.object === owner?.object)) {
        expect(cur?.nested ?? plan.nested ?? false).toBe(false);
        const tag = cur ? `box#${cur.call}` : 'box';
        expect(plan.wires.some((w) => w.to === tag && w.edge === null)).toBe(true);
        seen.set(n.name, true);
      }
      expect(tp!.card(st!.node)).not.toBeNull();
    }
    expect([...seen.keys()].length).toBeGreaterThanOrEqual(4); // add, corr, dot, merge
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  test('cards already shown stay where they are while a line runs', async () => {
    let compared = 0;
    for (const name of names) {
      const { model, log } = await open(name);
      let before = new Map<string, Rect>();
      for (let s = 1; s <= model.steps.length; s++) {
        tp!.setStep(s);
        const line = lineStageAt(model, log, s);
        const now = new Map((tp!.plan?.items ?? []).map((i) => [i.key, i.rect]));
        if (line && line.first < s)
          for (const [k, r] of before) {
            const after = now.get(k);
            if (!after) continue;
            compared++;
            if (after.x !== r.x || after.y !== r.y)
              throw new Error(`${name} step ${s}: ${k} moved`);
          }
        before = now;
      }
    }
    expect(compared).toBeGreaterThan(100);
  }, 240000);
});

describe('accessible names over steps (svl-wh1)', () => {
  const HINT = 'press question mark for documentation';
  const times = (s: string, part: string): number => s.split(part).length - 1;

  for (const name of ['golden_linreg', 'edge_loop', 'edge_pipeline']) {
    test(`${name}: no part of a name is lost or said twice, forward and back`, async () => {
      const log = readLog(name);
      const model = buildGraph(log, { expanded: new Set() });
      host = document.createElement('div');
      document.body.append(host);
      tp = await mountTwoPane(host, model, log, { measure, onOpenDocs: () => {} });
      const read = (): Map<string, string> => {
        const out = new Map<string, string>();
        for (const e of host.querySelectorAll(
          '.md-node, .md-vcard, .md-chipcard, [data-doc-attr]',
        )) {
          if (e.closest('[hidden], .md-hidden')) continue;
          const card = e.closest<HTMLElement>('[data-card]')?.dataset.card;
          const own = e.getAttribute('data-node') ?? e.getAttribute('data-doc-name') ?? '';
          out.set(`${card} ${own}`, e.getAttribute('aria-label') ?? '');
        }
        return out;
      };
      const seen: Map<string, string>[] = [];
      for (let s = 1; s <= model.steps.length; s++) {
        tp.setStep(s);
        const labels = read();
        seen.push(labels);
        for (const [key, label] of labels) {
          expect(times(label, HINT), `${s} ${key}: ${label}`).toBeLessThanOrEqual(1);
          // a method's name ends with its instance's ("in ..."), which has its own module and counts
          for (const half of label.split(/, in (?!use)/))
            for (const part of [', module ', ', run ', ', on the shelf', ', current step'])
              expect(times(half, part), `${s} ${key}: ${label}`).toBeLessThanOrEqual(1);
        }
        for (const g of host.querySelectorAll('[data-card] .md-node')) {
          if (g.closest('[hidden], .md-hidden') || !g.querySelector(':scope > [data-docs-btn]'))
            continue;
          expect(g.getAttribute('aria-label'), `step ${s}`).toContain(HINT);
        }
      }
      // going back, and jumping, gives each step the names it had going forward
      for (let s = model.steps.length - 1; s >= 1; s--) {
        tp.setStep(s);
        expect(read(), `back to ${s}`).toEqual(seen[s - 1]);
      }
      tp.setStep(model.steps.length);
      tp.setStep(1);
      expect(read()).toEqual(seen[0]);
      // every step of a long loop, both ways: slow in jsdom when the machine is busy
    }, 60_000);
  }
});

describe('a temporary shown as a card (svl-44t)', () => {
  const chipNodes = (model: GraphModel): Set<string> =>
    new Set(model.edges.flatMap((e) => (e.chip ? [e.chip.node] : [])));
  const toggles = (): HTMLButtonElement[] => [
    ...host.querySelectorAll<HTMLButtonElement>('.md-stage-canvas .md-chip-toggle'),
  ];
  const cross = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
  /** Whether the straight piece from `p` to `q` passes through the inside of `r`. */
  const through = (p: [number, number], q: [number, number], r: Rect): boolean =>
    Math.min(p[0], q[0]) < r.x + r.w - 1 &&
    Math.max(p[0], q[0]) > r.x + 1 &&
    Math.min(p[1], q[1]) < r.y + r.h - 1 &&
    Math.max(p[1], q[1]) > r.y + 1;
  const boxesOf = (plan: NonNullable<TwoPaneController['plan']>): [string, Rect][] => {
    const rects: [string, Rect][] = plan.items.map((i) => [i.key, i.rect]);
    for (const [k, c] of (plan.calls ?? []).entries())
      if (!c.nested && !c.calleeBox) rects.push([`box#${k}`, c.rect]);
    if (!plan.calls && plan.box && !plan.nested && !plan.calleeBox) rects.push(['box', plan.box]);
    for (const [k, v] of (plan.valuesAll ?? (plan.values ? [plan.values] : [])).entries())
      rects.push([`values ${k}`, v]);
    return rects;
  };
  /** Wires that run through a card they do not join. */
  const crossings = (plan: NonNullable<TwoPaneController['plan']>): number => {
    let n = 0;
    for (const w of plan.wires)
      for (const [key, r] of boxesOf(plan)) {
        if (key === w.from || key === w.to || key.startsWith('box') || key.startsWith('values'))
          continue;
        if (w.points.some((p, k) => k > 0 && through(w.points[k - 1]!, p, r))) n++;
      }
    return n;
  };
  const wireIds = (plan: TwoPaneController['plan']): string[] =>
    (plan?.wires ?? []).map((w) => `${w.from}>${w.to}|${w.edge}`).sort();
  const keys = (plan: TwoPaneController['plan']): string[] =>
    (plan?.items ?? []).map((i) => i.key).sort();

  test('every chip of every fixture opens: nothing overlaps, no wire is added or crosses a card, nothing shows early', async () => {
    let opened = 0;
    for (const name of names) {
      const { model } = await open(name);
      const all = chipNodes(model);
      for (let s = 1; s <= model.steps.length; s++) {
        tp!.setOpen(new Set());
        tp!.setStep(s);
        const folded = tp!.plan;
        const shelf = [...host.querySelectorAll('.md-slot:not([hidden])')].length;
        const before = folded ? { keys: keys(folded), wires: wireIds(folded) } : null;
        const crossed = folded ? crossings(folded) : 0;
        if (!before || !folded!.items.some((i) => i.participant.kind === 'chip')) continue;
        tp!.setOpen(all);
        const plan = tp!.plan!;
        const at = `${name} step ${s}`;
        // the same step, the same cards and wires, the same shelf: only sizes and places differ
        expect(tp!.step).toBe(s);
        expect(keys(plan), at).toEqual(before.keys);
        expect(wireIds(plan), at).toEqual(before.wires);
        expect(host.querySelectorAll('.md-slot:not([hidden])')).toHaveLength(shelf);
        const chips = plan.items.filter((i) => i.participant.kind === 'chip');
        expect(toggles()).toHaveLength(chips.length);
        for (const chip of chips) {
          opened++;
          const wrap = tp!.card(chip.key)!;
          const box = wrap.querySelector('g.md-node')!;
          expect(box.classList.contains('md-hidden'), at).toBe(false);
          expect(box.getAttribute('aria-label')).toContain('temporary');
          expect(wrap.querySelector('.md-chip-toggle')!.textContent).toContain('temporary');
          expect(wrap.textContent).not.toMatch(/stage/i);
        }
        const rects = boxesOf(plan);
        for (let i = 0; i < rects.length; i++) {
          const [ka, ra] = rects[i]!;
          expect(ra.x >= 0 && ra.y >= 0, at).toBe(true);
          expect(ra.x + ra.w).toBeLessThanOrEqual(plan.width);
          expect(ra.y + ra.h).toBeLessThanOrEqual(plan.height);
          for (let j = i + 1; j < rects.length; j++)
            if (cross(ra, rects[j]![1])) throw new Error(`${at}: ${ka} overlaps ${rects[j]![0]}`);
        }
        expect(crossings(plan), at).toBeLessThanOrEqual(crossed);
      }
      tp!.destroy();
      host.remove();
    }
    expect(opened).toBeGreaterThan(20);
  }, 240000);

  /** The first step of `golden_linreg` with a chip on the stage, and that chip. */
  async function atChip(): Promise<{ step: number; docs: string[] }> {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const docs: string[] = [];
    tp = await mountTwoPane(host, model, log, { measure, onOpenDocs: (t) => docs.push(t.name) });
    for (let s = 1; s <= model.steps.length; s++) {
      tp.setStep(s);
      if (toggles().length) return { step: s, docs };
    }
    throw new Error('no chip');
  }

  test('the control opens and folds: state, name, focus, and the card says what an object card says', async () => {
    const { step, docs } = await atChip();
    const before = JSON.stringify(tp!.plan);
    const toggle = toggles()[0]!;
    const key = toggle.parentElement!.dataset.card!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toMatch(/^temporary .*not named/);
    toggle.click();
    expect(toggles()[0]).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(toggle);
    const card = tp!.card(key)!;
    expect(card.querySelector('.md-pill-text')!.textContent).toBe('DF');
    expect(card.textContent).toMatch(/shape.*columns/s);
    expect(card.querySelector('.md-mod-tag')).not.toBeNull();
    expect(card.querySelector('g.md-node')!.getAttribute('aria-label')).toContain(
      'press question mark for documentation',
    );
    card
      .querySelector('g.md-node')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(docs).toEqual(['DataFrame']);
    expect(tp!.step).toBe(step);
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(card.querySelector('g.md-node')).toBeNull();
    expect(JSON.stringify(tp!.plan)).toBe(before);
  });

  test('arrows go from the control to the box, I selects it, and there is one Tab stop', async () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const picked: string[] = [];
    tp = await mountTwoPane(host, model, log, {
      measure,
      open: chipNodes(model),
      onSelectNode: (id) => picked.push(id),
    });
    for (let s = 1; s <= model.steps.length && !toggles().length; s++) tp.setStep(s);
    const toggle = toggles()[0]!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const press = (on: Element, k: string): void => {
      on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    };
    toggle.focus();
    press(toggle, 'ArrowRight');
    const box = document.activeElement!;
    expect(box.matches('g.md-node')).toBe(true);
    expect(toggle.parentElement!.contains(box)).toBe(true);
    expect(box.getAttribute('tabindex')).toBe('0');
    expect(
      [...host.querySelectorAll('.md-stage-canvas [tabindex="0"]')].filter(
        (e) => !e.closest('.md-hidden'),
      ),
    ).toHaveLength(1);
    press(box, 'i');
    expect(picked).toEqual([box.getAttribute('data-node')]);
    press(box, 'ArrowLeft');
    expect(document.activeElement).toBe(toggle);
  });

  test('a card stays open across steps, and the host can take over the control', async () => {
    const log = readLog('golden_linreg');
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    const asked: string[] = [];
    tp = await mountTwoPane(host, model, log, { measure, onToggleChip: (n) => asked.push(n) });
    for (let s = 1; s <= model.steps.length && !toggles().length; s++) tp.setStep(s);
    const step = tp.step;
    toggles()[0]!.click();
    expect(asked).toHaveLength(1);
    expect(toggles()[0]!.getAttribute('aria-expanded')).toBe('false');
    tp.setOpen(new Set(asked));
    tp.setStep(model.steps.length);
    tp.setStep(step);
    expect(toggles()[0]!.getAttribute('aria-expanded')).toBe('true');
  });
});
