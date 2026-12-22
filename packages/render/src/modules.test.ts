import { readFileSync } from 'node:fs';
import type { EventLog, GraphModel, InstanceNode } from '@machines/log';
import { describe, expect, it } from 'vitest';
import { classPackage, moduleKey, moduleText, nodePackages, placeTag } from './modules';

const call = (id: string, name: string, module: string | null, parent: string | null = null) => ({
  id,
  kind: 'call',
  name,
  module,
  parent,
  student: false,
});
const inst = (className: string, createdBy: string | null = null) =>
  ({
    id: 'i',
    kind: 'instance',
    className,
    createdBy,
    parent: null,
    versions: [{ token: 'v0.0' }],
  }) as unknown as InstanceNode;
const studentClass = (name: string) => ({ id: 'd', kind: 'def', defKind: 'class', name });
const model = (...nodes: object[]): GraphModel => ({ nodes, edges: [], steps: [] }) as never;
const log = (machine?: boolean): EventLog =>
  ({ values: { 'v0.0': { type: 'x', ...(machine && { machine }) } } }) as never;

describe('classPackage (svl-17h)', () => {
  const of = (i: InstanceNode, ...n: object[]) => classPackage(model(i, ...n), log(), i);
  it('takes an object’s module from its class, not from the function that made it', () => {
    const split = call('c', 'train_test_split', 'sklearn.model_selection');
    expect(of(inst('DF', 'c'), split)).toBe('pandas');
    expect(of(inst('array', 'c'), split)).toBe('numpy');
    expect(of(inst('Pipeline', 'c'), call('c', 'make_pipeline', 'sklearn.pipeline'))).toBeNull();
  });
  it('reads a constructor, else the methods called on an object that is not a machine', () => {
    const ctor = call('c', 'LinearRegression', 'sklearn.linear_model');
    expect(of(inst('LinearRegression', 'c'), ctor)).toBe('sklearn');
    expect(of(inst('Figure'), call('m', 'Figure.savefig', 'matplotlib.figure', 'i'))).toBe(
      'matplotlib',
    );
    expect(of(inst('Thing'))).toBeNull();
  });
  const machine = (i: InstanceNode, ...n: object[]) => classPackage(model(i, ...n), log(true), i);
  it('a student subclass of DataFrame or Series is not pandas', () => {
    const head = call('m', 'Listings.head', 'pandas.core.generic', 'i');
    const ctor = call('c', 'Listings', '__main__');
    expect(machine(inst('DF', 'c'), ctor, head)).toBe('__main__');
    const sum = call('m', 'Money.sum', 'pandas.core.series', 'i');
    expect(machine(inst('Series', 'c'), call('c', 'Money', '__main__'), sum)).toBe('__main__');
    // made by something that does not say what it is
    expect(machine(inst('DF'), head)).toBeNull();
    const make = { ...call('c', 'make', '__main__'), student: true };
    expect(machine(inst('DF', 'c'), make, head)).toBeNull();
    expect(machine(inst('Series'))).toBeNull();
  });
  it('a student class seen only through inherited methods is not sklearn', () => {
    // def make(): class Inner(BaseEstimator): pass; return Inner()
    const make = { ...call('c', 'make', '__main__'), student: true };
    const inherited = call('m', 'make.<locals>.Inner.get_params', 'sklearn.base', 'i');
    expect(machine(inst('Inner', 'c'), make, inherited)).toBeNull();
    expect(
      machine(inst('Inner', 'c'), make, inherited, call('n', 'Inner.go', '__main__', 'i')),
    ).toBe('__main__');
    expect(machine(inst('Mine', 'c'), call('c', 'Mine', '__main__'), inherited)).toBe('__main__');
  });
  it('takes the recorded class module first (svl-8pm)', () => {
    const at = (module: string | undefined, i: InstanceNode, ...n: object[]) =>
      classPackage(
        model(i, ...n),
        { values: { 'v0.0': { type: 'x', machine: true, module } } } as never,
        i,
      );
    expect(at('sklearn.pipeline', inst('Pipeline'))).toBe('sklearn');
    expect(at('sklearn.utils._bunch', inst('Bunch'))).toBe('sklearn');
    expect(at('matplotlib.axes._axes', inst('Axes'))).toBe('matplotlib');
    expect(at('__main__', inst('Inner'))).toBe('__main__');
    // a student's subclass of DataFrame
    expect(at('__main__', inst('DF'))).toBe('__main__');
    // no field (older log, or unconfirmed): the old rules
    expect(at(undefined, inst('Pipeline'))).toBeNull();
    const two = { ...inst('Thing'), versions: [{ token: 'v0.0' }, { token: 'v0.1' }] };
    const values = { 'v0.0': { module: '__main__' }, 'v0.1': { module: 'pandas' } };
    expect(classPackage(model(two as never), { values } as never, two as never)).toBeNull();
  });
  it('covers calls, imports and definitions', () => {
    const m = model(
      call('c', 'mean', 'numpy'),
      { id: 'a', kind: 'import', name: 'pd', source: 'pandas' },
      { id: 'b', kind: 'import', name: 'math', source: null },
      studentClass('C'),
      call('x', 'stub', null),
    );
    expect([...nodePackages(m)]).toEqual([
      ['c', 'numpy'],
      ['a', 'pandas'],
      ['b', 'math'],
      ['d', '__main__'],
    ]);
  });
});

describe('tags (svl-17h)', () => {
  it('puts no tag on a list or dict (svl-8pm)', () => {
    const l = { values: { 'v0.0': { type: 'list', module: 'builtins' } } } as never;
    expect(nodePackages(model(inst('list')), l).size).toBe(0);
  });
  it('gives the same name the same colour, whatever the order', () => {
    expect(moduleKey('__main__')).toBe('student');
    expect(moduleKey('seaborn')).toMatch(/^other[0-3]$/);
    expect(moduleKey('seaborn')).toBe(moduleKey('seaborn'));
    expect(moduleText('builtins')).toBe('built-in');
  });
  it('sits top left with the full name, short only when the box is too narrow', () => {
    expect(placeTag(220, [], 'matplotlib')).toMatchObject({ x: 12, text: 'matplotlib' });
    expect(placeTag(70, [], 'matplotlib')).toMatchObject({ x: 12, text: 'plt' });
  });
  it('moves only for a wire that enters where it would sit', () => {
    expect(placeTag(220, [110], 'pandas')).toMatchObject({ x: 12, text: 'pandas' });
    const t = placeTag(150, [30], 'numpy');
    expect(t.x).toBeGreaterThanOrEqual(37);
    expect(t.text).toBe('numpy');
  });
});

describe('module colours in theme.css (svl-17h)', () => {
  const css = readFileSync(new URL('../theme.css', import.meta.url), 'utf8');
  const blocks = [...css.matchAll(/:root[^{]*\{([^}]*)\}/g)].map(
    (m) =>
      new Map([...m[1]!.matchAll(/(--md-[\w-]+):\s*(#[0-9a-f]{6})/g)].map((v) => [v[1]!, v[2]!])),
  );
  const lin = (hex: string): number[] =>
    [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  const lum = (hex: string): number => {
    const [r, g, b] = lin(hex) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };
  // CIE Lab of the colour as a deuteranope sees it (Machado 2009, severity 1)
  const deutan = (hex: string): number[] => {
    const [r, g, b] = lin(hex) as [number, number, number];
    const [x, y, z] = [
      0.367322 * r + 0.860646 * g - 0.227968 * b,
      0.280085 * r + 0.672501 * g + 0.047413 * b,
      -0.01182 * r + 0.04294 * g + 0.968881 * b,
    ].map((v) => Math.min(1, Math.max(0, v))) as [number, number, number];
    const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const X = f((0.4124 * x + 0.3576 * y + 0.1805 * z) / 0.95047);
    const Y = f(0.2126 * x + 0.7152 * y + 0.0722 * z);
    const Z = f((0.0193 * x + 0.1192 * y + 0.9505 * z) / 1.08883);
    return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
  };

  it('has light and both dark blocks', () => expect(blocks).toHaveLength(3));
  it.each([0, 1, 2])('block %i: 4.5:1 text, 3:1 against the background', (k) => {
    const v = blocks[k]!;
    const colours = [...v].filter(([n]) => n.startsWith('--md-mod-') && n !== '--md-mod-text');
    expect(colours).toHaveLength(11);
    for (const [name, c] of colours) {
      expect(contrast(c, v.get('--md-mod-text')!), `${name} text`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(c, v.get('--md-bg')!), `${name} cue`).toBeGreaterThanOrEqual(3);
    }
  });
  it.each([1, 2])('block %i: the numpy tag does not look like the count badge', (k) => {
    const v = blocks[k]!;
    const [a, b] = [deutan(v.get('--md-mod-numpy')!), deutan(v.get('--md-badge-fill')!)];
    expect(Math.hypot(...a.map((x, j) => x - b[j]!))).toBeGreaterThan(25);
  });
  it.each([0, 1, 2])('block %i: the named packages differ for a deuteranope', (k) => {
    const named = ['sklearn', 'pandas', 'numpy', 'matplotlib', 'scipy', 'student', 'builtins'].map(
      (n) => [n, deutan(blocks[k]!.get(`--md-mod-${n}`)!)] as const,
    );
    for (const [i, [a, x]] of named.entries())
      for (const [b, y] of named.slice(i + 1))
        expect(Math.hypot(...x.map((v, j) => v - y[j]!)), `${a}/${b}`).toBeGreaterThan(12);
  });
});
