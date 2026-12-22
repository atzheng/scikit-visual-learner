import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  MAX_CODE_CHARS,
  MAX_CODE_FILE_BYTES,
  checkCodeFile,
  isCodeFile,
  neutraliseMagics,
  parseNotebook,
  readCodeFile,
} from './notebook';

const bytes = (s: string) => new TextEncoder().encode(s);
const nb = (...cells: unknown[]) => JSON.stringify({ nbformat: 4, cells });
const code = (source: unknown) => ({ cell_type: 'code', source });

const errorOf = (name: string, data: Uint8Array): string => {
  const r = readCodeFile(name, data);
  return r.ok ? `ok: ${r.code}` : r.error;
};

describe('parseNotebook', () => {
  it('joins code cells in order and skips markdown, raw and empty cells', () => {
    const r = parseNotebook(
      'a.ipynb',
      nb(
        code(['import math\n', 'x = math.pi\n']),
        { cell_type: 'markdown', source: '# Title' },
        { cell_type: 'raw', source: 'raw' },
        code([]),
        code('\n  \n'),
        code('print(x)'),
      ),
    );
    expect(r).toEqual({
      ok: true,
      code: '# %% cell 1\nimport math\nx = math.pi\n\n# %% cell 2\nprint(x)\n',
    });
  });

  it.each([
    ['not json', '{"cells": [', /not valid JSON/],
    ['not an object', '[1]', /is not a notebook/],
    ['no cells', '{"nbformat": 4}', /no list of cells/],
    ['nbformat 3', '{"nbformat": 3, "worksheets": []}', /old notebook format 3/],
    ['no code cells', nb({ cell_type: 'markdown', source: 'x' }), /no code cells/],
    ['only empty cells', nb(code('')), /no code cells/],
    ['odd source', nb(code(5)), /cell 1 has no readable source/],
    ['odd cell', nb(null), /cell 1 is not readable/],
  ])('rejects %s', (_, text, message) => {
    const r = parseNotebook('a.ipynb', text);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(message);
  });
});

describe('readCodeFile', () => {
  it('reads .py text as it is, without BOM and with LF line ends', () => {
    expect(readCodeFile('a.PY', bytes('\uFEFF%x = 1\r\ny = 2\rz\r\n'))).toEqual({
      ok: true,
      code: '%x = 1\ny = 2\nz\n',
    });
  });

  it('reads a notebook with a BOM and CRLF in its source', () => {
    const r = readCodeFile('a.ipynb', bytes('\uFEFF' + nb(code(['a = 1\r\n', 'b = 2\r\n']))));
    expect(r).toEqual({ ok: true, code: '# %% cell 1\na = 1\nb = 2\n' });
  });

  it('gives a message for bad files', () => {
    expect(errorOf('a.py', new Uint8Array([0x78, 0xff, 0xfe]))).toMatch(/not UTF-8/);
    expect(errorOf('a.py', new Uint8Array())).toMatch(/is empty/);
    expect(errorOf('a.py', bytes(' \n'))).toMatch(/no code/);
    expect(errorOf('a.ipynb', bytes('nope'))).toMatch(/not valid JSON/);
    expect(errorOf('a.py', bytes('x'.repeat(MAX_CODE_CHARS + 1)))).toMatch(/more code/);
  });

  it('refuses an oversized file before reading it', () => {
    expect(checkCodeFile({ name: 'a.py', size: MAX_CODE_FILE_BYTES + 1 })).toMatch(/larger than/);
    expect(checkCodeFile({ name: 'a.py', size: 10 })).toBeNull();
  });

  it('knows code files by extension', () => {
    expect(['a.py', 'b.IPYNB', 'c.csv', 'py'].map(isCodeFile)).toEqual([true, true, false, false]);
  });
});

describe('neutraliseMagics', () => {
  it.each([
    ['%matplotlib inline', '# %matplotlib inline'],
    ['!pip install pandas', '# !pip install pandas'],
    ['if x:\n    !pip install y\nz', 'if x:\n    pass  # !pip install y\nz'],
    ['for i in r:\n    %reset -f', 'for i in r:\n    pass  # %reset -f'],
    ['x = !ls', 'x = []  # x = !ls'],
    ['  d.x = %pwd', '  d.x = None  # d.x = %pwd'],
    ['a, b = !ls', '# a, b = !ls'],
    ["!echo it's (\nx = 1", "# !echo it's (\nx = 1"],
    ['!pip install a \\\n    b\nx = 1', '# !pip install a \\\n#     b\nx = 1'],
    ['%time model.fit(X, y)', 'model.fit(X, y)  # was %time'],
    ['    p = %time f()', '    p = f()  # was %time'],
    ['%time -q', '# %time -q'],
    ['%timeit f()', '# %timeit f()'],
    ['df?', '# df?'],
    ['df.head??  ', '# df.head??  '],
    ['?df', '# ?df'],
    ['if x:\n    df?', 'if x:\n    pass  # df?'],
    ['f(a,\n  b)?', '# f(a,\n#   b)?'],
  ])('%j', (input, output) => {
    expect(neutraliseMagics(input)).toBe(output);
  });

  it.each([
    'x = """\n%not a magic\n!nor this\nreally?\n"""',
    "s = '''a\n%b'''",
    'x = (a\n % b)',
    'x = [a,\n !=b]',
    'x = a \\\n % b',
    'x = a % b\nx %= 3\ny = x != 2',
    "s = 'why?'  # why?",
    'x = 1  # really?',
    's = "a \\\n%b"',
    'd = {"%": 1, "(": 2}\ny = 3',
  ])('leaves valid Python alone: %j', (src) => {
    expect(neutraliseMagics(src)).toBe(src);
  });

  it('keeps the body of a timing cell magic', () => {
    expect(neutraliseMagics('\n%%time\n%matplotlib inline\nm.fit(X)')).toBe(
      '\n# %%time\n# %matplotlib inline\nm.fit(X)',
    );
  });

  it.each(['%%bash\nls -l\n\necho "', '%%html\n<b>x</b>', '%%writefile a.py\nx = 1'])(
    'comments out the whole cell: %j',
    (src) => {
      expect(
        neutraliseMagics(src)
          .split('\n')
          .every((l) => l.startsWith('#')),
      ).toBe(true);
    },
  );
});

describe('%time in front of IPython syntax', () => {
  it.each([
    '%time !pip install x',
    'r = %time !ls',
    '%time %run a.py',
    '%time df?',
    'r = %time df?',
    'r = %time %time f()',
    'if x:\n    %time !ls',
    'if x:\n    r = %time %pwd',
    '%timeit !ls',
  ])('gives valid Python for %j', (src) => {
    const out = neutraliseMagics(src);
    const parse = () =>
      execFileSync('python3', ['-I', '-c', 'import ast, sys; ast.parse(sys.stdin.read())'], {
        input: out,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
    expect(parse, out).not.toThrow();
  });
});
