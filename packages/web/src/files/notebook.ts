/**
 * Turns a `.py` or `.ipynb` file into editor text (SPEC "User experience" 2). Pure: bytes in,
 * code or a message out. IPython-only syntax in notebooks (magics, shell lines, `?` help) is
 * neutralised so the code is valid Python; `.py` files are left as they are.
 */

/** Largest code file read. Notebooks are mostly outputs (images), hence well above the code limit. */
export const MAX_CODE_FILE_BYTES = 10 * 1024 * 1024;
/** Largest code put into the editor. */
export const MAX_CODE_CHARS = 500_000;

export type CodeResult = { ok: true; code: string } | { ok: false; error: string };

export const isCodeFile = (name: string): boolean => /\.(py|ipynb)$/i.test(name);

const fail = (error: string): CodeResult => ({ ok: false, error });

/** Why a file is too large or empty to read at all, or null. Checked before reading it. */
export function checkCodeFile(file: { name: string; size: number }): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_CODE_FILE_BYTES) {
    return `${file.name} is larger than ${MAX_CODE_FILE_BYTES / 1024 / 1024} MB.`;
  }
  return null;
}

export function readCodeFile(name: string, bytes: Uint8Array): CodeResult {
  const problem = checkCodeFile({ name, size: bytes.length });
  if (problem) return fail(problem);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); // drops a BOM
  } catch {
    return fail(`${name} is not UTF-8 text. Save it as UTF-8 and open it again.`);
  }
  text = normaliseNewlines(text);
  const r: CodeResult = /\.ipynb$/i.test(name)
    ? parseNotebook(name, text)
    : { ok: true, code: text };
  if (r.ok && r.code.length > MAX_CODE_CHARS) {
    return fail(`${name} holds more code than the editor can take.`);
  }
  if (r.ok && r.code.trim() === '') return fail(`${name} has no code in it.`);
  return r;
}

const normaliseNewlines = (s: string): string => s.replace(/\r\n?/g, '\n');

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Code cells of an nbformat 4 notebook, in order; markdown and raw cells are skipped. */
export function parseNotebook(name: string, text: string): CodeResult {
  let nb: unknown;
  try {
    nb = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return fail(`${name} is not a readable notebook: it is not valid JSON.`);
  }
  if (!isObject(nb)) return fail(`${name} is not a notebook.`);
  if (!Array.isArray(nb['cells'])) {
    return fail(
      'worksheets' in nb
        ? `${name} uses the old notebook format 3. Open and save it in a current Jupyter, then try again.`
        : `${name} is not a notebook: it has no list of cells.`,
    );
  }
  const cells: string[] = [];
  for (const [k, cell] of (nb['cells'] as unknown[]).entries()) {
    if (!isObject(cell)) return fail(`${name}: cell ${k + 1} is not readable.`);
    if (cell['cell_type'] !== 'code') continue;
    const src = cell['source'];
    const joined =
      typeof src === 'string'
        ? src
        : Array.isArray(src) && src.every((l) => typeof l === 'string')
          ? src.join('')
          : null;
    if (joined === null) return fail(`${name}: cell ${k + 1} has no readable source.`);
    const code = normaliseNewlines(joined).replace(/\s+$/, '');
    if (code !== '') cells.push(neutraliseMagics(code));
  }
  if (cells.length === 0) return fail(`${name} has no code cells.`);
  return { ok: true, code: cells.map((c, i) => `# %% cell ${i + 1}\n${c}`).join('\n\n') + '\n' };
}

/** Cell magics whose body is still the Python to run. */
const PYTHON_CELL_MAGICS = new Set([
  'time',
  'timeit',
  'prun',
  'capture',
  'memit',
  'python',
  'python3',
  'pypy',
]);

interface Scan {
  /** Open string delimiter carried to the next line. */
  quote: string | null;
  depth: number;
  /** The line ends in a backslash outside a comment. */
  continues: boolean;
  /** Last character of code (not space or comment); '"' stands for a string. */
  last: string;
}

/** Tokenizes one physical line just enough to know where logical lines end. */
function scanLine(line: string, state: Pick<Scan, 'quote' | 'depth'>): Scan {
  let { quote, depth } = state;
  let continues = false;
  let last = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === '\\') {
        if (i === line.length - 1) continues = true;
        i++;
      } else if (line.startsWith(quote, i)) {
        i += quote.length - 1;
        quote = null;
        last = '"';
      }
      continue;
    }
    if (ch === '#') break;
    if (ch === '"' || ch === "'") {
      quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      i += quote.length - 1;
      last = '"';
      continue;
    }
    if (ch === '\\' && i === line.length - 1) {
      continues = true;
      break;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    if (ch !== ' ' && ch !== '\t') last = ch;
  }
  // A plain quote cannot cross a line without a backslash.
  if (quote && quote.length === 1 && !continues) quote = null;
  return { quote, depth, continues, last };
}

/** Whether a fragment leaves no bracket or string open. */
function isComplete(code: string): boolean {
  const s = scanLine(code, { quote: null, depth: 0 });
  return !s.quote && s.depth === 0 && !s.continues;
}

/**
 * A commented-out replacement. An indented line leaves a `pass` behind so its block stays valid.
 */
function commented(lines: readonly string[]): string[] {
  const indent = /^[ \t]*/.exec(lines[0]!)![0];
  return lines.map((l, i) => {
    const body = l.startsWith(indent) ? l.slice(indent.length) : l.trimStart();
    return i === 0 && indent ? `${indent}pass  # ${body}` : `${indent}# ${body}`;
  });
}

/** `x = !cmd` and `x = %magic`: keep the name bound, to an empty value. */
const ASSIGNED =
  /^([ \t]*)([A-Za-z_][\w.]*(?:\[[^\]=]*\])?(?:[ \t]*,[ \t]*\*?[A-Za-z_]\w*)*)[ \t]*=[ \t]*([!%])(.*)$/;
/** `%time stmt` and `x = %time expr` still have to run the statement. */
const TIME_MAGIC = /^time[ \t]+([^-\s].*)$/;

function magicLines(lines: readonly string[]): string[] {
  const first = lines[0]!;
  const assigned = ASSIGNED.exec(first);
  const indent = /^[ \t]*/.exec(first)![0];
  if (lines.length === 1) {
    const rest = assigned ? assigned[4]! : first.trimStart().slice(1);
    const isMagic = assigned ? assigned[3] === '%' : first.trimStart().startsWith('%');
    const timed = isMagic ? TIME_MAGIC.exec(rest) : null;
    if (timed && isComplete(timed[1]!)) {
      const target = assigned ? `${assigned[2]} = ` : '';
      // The statement may itself be a magic, a shell line or a help request.
      const statement = `${indent}${target}${timed[1]}`;
      const clean = neutraliseMagics(statement);
      return clean === statement ? [`${statement}  # was %time`] : clean.split('\n');
    }
  }
  // Unpacking an empty value would raise, so `a, b = !cmd` is only commented out.
  if (assigned && !/^[^[]*,/.test(assigned[2]!)) {
    const value = assigned[3] === '!' ? '[]' : 'None';
    const [head, ...tail] = lines;
    return [
      `${indent}${assigned[2]} = ${value}  # ${head!.trimStart()}`,
      ...tail.map((l) => `${indent}# ${l.trimStart()}`),
    ];
  }
  return commented(lines);
}

/** Makes one cell's source valid Python. */
export function neutraliseMagics(source: string): string {
  const lines = source.split('\n');
  const head = lines.findIndex((l) => l.trim() !== '');
  const cellMagic = head < 0 ? null : /^%%([\w.]*)/.exec(lines[head]!);
  if (cellMagic) {
    const before = lines.slice(0, head);
    const rest = lines.slice(head + 1);
    if (PYTHON_CELL_MAGICS.has(cellMagic[1]!)) {
      const body = rest.length ? [neutraliseMagics(rest.join('\n'))] : [];
      return [...before, `# ${lines[head]}`, ...body].join('\n');
    }
    return [...before, ...[lines[head]!, ...rest].map((l) => (l ? `# ${l}` : '#'))].join('\n');
  }

  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i]!;
    const trimmed = line.trimStart();
    // These are never Python at the start of a statement; their text is not tokenized.
    if (/^[%!?]/.test(trimmed) || ASSIGNED.test(line)) {
      while (i < lines.length - 1 && lines[i]!.endsWith('\\')) i++;
      out.push(...magicLines(lines.slice(start, ++i)));
      continue;
    }
    let s: Scan = { quote: null, depth: 0, continues: false, last: '' };
    let last = '';
    for (;;) {
      s = scanLine(lines[i]!, s);
      last = s.last || last;
      i++;
      if (i >= lines.length || !(s.quote || s.depth > 0 || s.continues)) break;
    }
    const logical = lines.slice(start, i);
    out.push(...(last === '?' ? commented(logical) : logical));
  }
  return out.join('\n');
}
