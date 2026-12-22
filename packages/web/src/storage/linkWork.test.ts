import { isolateHistory, redo, undo } from '@codemirror/commands';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STARTER_EXAMPLE } from '../course';
import { useFiles } from '../files/filesStore';
import { openFiles, useOpened } from '../files/openFiles';
import { followStore, documentHistory, writeBack } from '../editor/docSync';
import { encodeShare } from '../share/link';
import { backToMyCode, loadFromHash } from '../share/shareState';
import { useStore } from '../store';
import { AUTOSAVE_KEY, chooseInitial, type KV } from './autosave';
import { docState, ownDoc } from './doc';
import {
  LINK_LIST_KEY,
  MAX_WORKS,
  OLD_FILES_KEY,
  OLD_KEY,
  OLD_PREV_KEY,
  readList,
  saveWork,
  workLabel,
  workLabels,
  writeList,
  type Entry,
  type Work,
} from './linkList';
import {
  dismissLinkWork,
  loadLinkWork,
  missingFiles,
  offerOf,
  restoreWork,
  useLinkWork,
} from './linkWork';
import { initPersistence } from './persist';

let data = new Map<string, string>();
const kv: KV = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => void data.set(k, v),
  removeItem: (k) => void data.delete(k),
};
const texts = () => readList(kv).map((w) => w.source);

let ids = 0;
const id = () => `id${++ids}`;
/** A tab's saves, on the pure list. */
function save(list: Work[], doc: Entry, source: string) {
  return saveWork(list, doc, { source, files: [] }, id);
}

describe('the list', () => {
  const fresh = (): Entry => ({ id: id(), last: null });

  it('a document updates only its own entry, and a sixth drops the oldest', () => {
    let list: Work[] = [];
    const first = save(list, fresh(), 'a1');
    list = first.list;
    ({ list } = save(list, fresh(), 'b'));
    ({ list } = save(list, first.doc, 'a2'));
    expect(list.map((w) => w.source)).toEqual(['a2', 'b']);
    for (const t of ['c', 'd', 'e', 'f']) ({ list } = save(list, fresh(), t));
    expect(list.map((w) => w.source)).toEqual(['f', 'e', 'd', 'c', 'a2']);
    expect(list).toHaveLength(MAX_WORKS);
  });

  it('merges identical texts and then never overwrites the merged entry', () => {
    const other = save(save([], fresh(), 'same').list, fresh(), 'other');
    let { list, doc } = other;
    ({ list, doc } = save(list, doc, 'same'));
    expect(list.map((w) => w.source)).toEqual(['same']);
    ({ list } = save(list, doc, 'typed on'));
    expect(list.map((w) => w.source)).toEqual(['typed on', 'same']);
  });

  it('leaves an entry another tab has changed', () => {
    const { list: before, doc } = save([], fresh(), 'mine');
    let { list } = save(before, { id: doc.id, last: 'mine' }, 'theirs');
    ({ list } = save(list, doc, 'mine more'));
    expect(list.map((w) => w.source)).toEqual(['mine more', 'theirs']);
  });

  it('turns the old slots into entries, and keeps them when the list cannot be written', () => {
    data = new Map([
      [OLD_KEY, 'current'],
      [OLD_FILES_KEY, '["a.csv", 3]'],
      [OLD_PREV_KEY, '{"code": "previous"}'],
    ]);
    const full: KV = {
      ...kv,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(writeList(full, readList(full))).toBe(false);
    expect(data.get(OLD_KEY)).toBe('current');
    const list = readList(kv);
    expect(list.map((w) => [w.source, w.files])).toEqual([
      ['current', ['a.csv']],
      ['previous', []],
    ]);
    expect(readList(kv)).toEqual(list); // the same ids every time
    expect(writeList(kv, list)).toBe(true);
    expect([...data.keys()]).toEqual([LINK_LIST_KEY]);
    expect(readList(kv)).toEqual(list);
  });

  it('survives blank, corrupt and blocked storage', () => {
    data = new Map([
      [LINK_LIST_KEY, '{oops'],
      [OLD_KEY, ' \n'],
      [OLD_PREV_KEY, '{"code": 4}'],
    ]);
    expect(readList(kv)).toEqual([]);
    data.set(LINK_LIST_KEY, '[null, {"id": "x"}, {"id": "y", "source": "ok"}]');
    expect(readList(kv).map((w) => w.source)).toEqual(['ok']);
    expect(readList(null)).toEqual([]);
    const blocked: KV = {
      ...kv,
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readList(blocked)).toEqual([]);
  });

  it('labels a work by its first line that is not a comment, docstring or import', () => {
    const head =
      '"""Exercise 1.\n\nMore.\n"""\n# title\nimport pandas as pd\nfrom a import (\n    b,\n)\n';
    expect(workLabel(`${head}x = 1\n`)).toBe('x = 1 (10 lines)');
    expect(workLabel('import os\nimport pandas as pd\n')).toBe('import pandas as pd (2 lines)');
    expect(workLabel('y'.repeat(60))).toBe(`${'y'.repeat(39)}… (1 line)`);
    expect(workLabel('# only a comment')).toBe('# only a comment (1 line)');
  });

  it('tells apart works that would read the same', () => {
    const start = 'import pandas as pd\ndf = pd.read_csv("a.csv")\n';
    expect(workLabels([`${start}df.head()`, `${start}df.tail()`])).toEqual([
      'df = pd.read_csv("a.csv") (3 lines): df.head()',
      'df = pd.read_csv("a.csv") (3 lines): df.tail()',
    ]);
    expect(new Set(workLabels(['x = 1', 'x = 1\n', '  x = 1'])).size).toBe(3);
  });

  it('gives every fixture program its own label', () => {
    const dir = new URL('../../../../fixtures/programs/', import.meta.url);
    const programs = readdirSync(dir)
      .filter((f) => f.endsWith('.py'))
      .map((f) => readFileSync(new URL(f, dir), 'utf8'));
    expect(programs.length).toBeGreaterThan(20);
    expect(new Set(workLabels(programs)).size).toBe(programs.length);
  });
});

// ---- the page's own modules, with the editor's real state and history ----------------------------

const source = () => useStore.getState().source;
const origin = () => useStore.getState().origin;
const own = () => data.get(AUTOSAVE_KEY);
let pagehide = () => {};

/** What Editor.tsx does with a view: the same state extensions and the same two directions. */
const view = {
  state: EditorState.create({}),
  dispatch(spec: TransactionSpec): void {
    this.apply(this.state.update(spec));
  },
  apply(tr: Transaction): void {
    this.state = tr.state;
    writeBack([tr], tr.state);
  },
};
let unfollow = () => {};
function mountEditor(): void {
  unfollow();
  view.state = EditorState.create({ doc: source(), extensions: documentHistory() });
  unfollow = followStore(view);
}

beforeAll(() => {
  vi.useFakeTimers(); // an autosave stays pending until the page is hidden or the document changes
  vi.stubGlobal('localStorage', kv);
  vi.stubGlobal('location', { hash: '', pathname: '/', search: '', href: 'http://x/' });
  vi.stubGlobal('history', { replaceState: () => {} });
  vi.stubGlobal('window', {
    addEventListener: (type: string, f: () => void) => {
      if (type === 'pagehide') pagehide = f;
    },
  });
  vi.stubGlobal('document', {
    querySelector: () => null,
    getElementById: () => null,
    addEventListener: () => {},
  });
  initPersistence();
});
afterAll(() => {
  unfollow();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A reload: what was pending is saved, the reader's own code comes back and history is gone. */
function reload(): void {
  pagehide();
  unfollow();
  loadLinkWork();
  const initial = chooseInitial({ autosave: own() ?? null, starter: STARTER_EXAMPLE });
  useStore.setState(docState(initial.source, ownDoc(initial.origin, initial.source)));
  pagehide();
  mountEditor();
}
function freshProfile(): void {
  pagehide();
  data = new Map([[AUTOSAVE_KEY, 'mine']]);
  useFiles.setState({ files: [], notes: [] });
  useStore.setState({ running: false });
  reload();
}

/** Typing or pasting: the whole text, as its own history step. */
const type = (text: string): void => {
  if (text === view.state.doc.toString()) return;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    annotations: isolateHistory.of('full'),
  });
};
const target = () => ({ state: view.state, dispatch: (tr: Transaction) => view.apply(tr) });
const undoStep = (): boolean => undo(target());
const redoStep = (): boolean => redo(target());
const link = async (code: string): Promise<void> => {
  const r = await encodeShare({ code, files: {} });
  if (!r.ok) throw new Error(r.error);
  await loadFromHash(`#c=${r.fragment}`);
};
const startRun = (): void => {
  useStore.setState((s) => ({ running: true, runSeq: s.runSeq + 1 }));
  useStore.setState({ running: false });
};
const py = (text: string): Promise<void> => openFiles([new File([text], 'f.py')]);
const work = (text: string) => readList(kv).find((w) => w.source === text)!;

// The same, followed by the autosave.
const saved =
  <A extends unknown[], R>(f: (...args: A) => R) =>
  (...args: A): R => {
    const r = f(...args);
    pagehide();
    return r;
  };
const edit = saved(type);
const undone = saved(undoStep);
const redone = saved(redoStep);
const run = saved(startRun);
const back = saved(backToMyCode);
const restore = saved((text: string) => restoreWork(work(text).id));
async function openLink(code: string): Promise<void> {
  await link(code);
  pagehide();
}
async function openPy(text: string): Promise<void> {
  await py(text);
  pagehide();
}

describe('undo and redo across a switch (svl-gjp)', () => {
  it('(a) link, "Back to my code", undo: the link code never reaches the own slot', async () => {
    freshProfile();
    await openLink('the link');
    back();
    expect([source(), origin()]).toEqual(['mine', 'autosave']);
    undone();
    expect([source(), origin(), own()]).toEqual(['the link', 'link', 'mine']);
    expect(texts()).toEqual([]); // untouched link code is still not saved
    edit('link, changed'); // and is link work when edited
    expect([own(), ...texts()]).toEqual(['mine', 'link, changed']);
    expect(origin()).toBe('edited');
    reload();
    expect([source(), ...texts()]).toEqual(['mine', 'link, changed']);
  });

  it('(b) own code, link, undo, typing: saved as own code; the link work is left alone', async () => {
    freshProfile();
    await openLink('the link');
    edit('changed link work');
    reload();
    await openLink('the link');
    undone();
    expect([source(), origin()]).toEqual(['mine', 'autosave']);
    edit('mine, more');
    expect([own(), ...texts()]).toEqual(['mine, more', 'changed link work']);
    undone(); // the typing
    redone();
    expect(own()).toBe('mine, more');
  });

  it('redo goes back to the other side, with its origin', async () => {
    freshProfile();
    await openLink('the link');
    back();
    edit('mine 2');
    undone();
    undone();
    expect(origin()).toBe('link');
    redone();
    expect([source(), origin()]).toEqual(['mine', 'autosave']);
    redone();
    expect([source(), own()]).toEqual(['mine 2', 'mine 2']);
    expect(texts()).toEqual([]);
  });

  it('a save pending at a switch or an undo goes to the document it was typed in', async () => {
    freshProfile();
    type('mine, pending');
    await link('A');
    expect(own()).toBe('mine, pending');
    type('A pending');
    backToMyCode();
    expect([source(), ...texts()]).toEqual(['mine, pending', 'A pending']);
    type('mine, again');
    undoStep(); // the typing
    undoStep(); // back over "Back to my code", with the own save still pending
    expect([source(), own()]).toEqual(['A pending', 'mine, pending']);
    type('A again');
    redoStep(); // nothing to redo
    undoStep();
    undoStep();
    undoStep(); // over the link load
    pagehide();
    expect([source(), own(), ...texts()]).toEqual(['mine, pending', 'mine, pending', 'A pending']);
  });

  it('a .py over link code, over own code and undone', async () => {
    freshProfile();
    await openPy('own file');
    expect(own()).toBe('own file');
    await openLink('A');
    edit('a work');
    await openPy('a file');
    expect(useOpened.getState().overLink?.doc).toBe(useStore.getState().doc);
    undone();
    expect(useOpened.getState().overLink?.doc).not.toBe(useStore.getState().doc);
    edit('a work 2');
    expect(texts()).toEqual(['a work 2', 'a file']);
    undone(); // the typing
    expect([source(), origin()]).toEqual(['a work', 'edited']);
    undone(); // its typing
    undone(); // the link
    expect([source(), origin()]).toEqual(['own file', 'autosave']);
    undone();
    expect([source(), own()]).toEqual(['mine', 'mine']);
  });

  it('a link identical to the own code is still another document', async () => {
    freshProfile();
    await openLink('mine');
    expect(origin()).toBe('link');
    edit('link work');
    expect([own(), ...texts()]).toEqual(['mine', 'link work']);
    undone();
    expect([source(), origin()]).toEqual(['mine', 'edited']); // once edited, it stays so
    undone(); // same text, other document
    expect([source(), origin()]).toEqual(['mine', 'autosave']);
  });

  it('text equal to another document’s changes nothing about whose it is', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    edit('mine'); // pasted
    expect([origin(), own()]).toEqual(['edited', 'mine']);
    edit('mine typed on');
    expect([own(), ...texts()]).toEqual(['mine', 'mine typed on']);
    back();
    edit('mine typed on'); // the work's text, pasted into the own code
    edit('mine typed on!');
    expect([own(), ...texts()]).toEqual(['mine typed on!', 'mine typed on']);
  });

  it('after restore and undo, pasting the restored code is still own code', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    reload();
    restore('a work');
    undone();
    edit('a work');
    expect([origin(), own()]).toEqual(['autosave', 'a work']);
  });

  it('undoing past a restore does not save the own code as link work', async () => {
    freshProfile();
    edit('own 1');
    await openLink('A');
    edit('a work');
    back();
    restore('a work');
    for (let i = 0; i < 9; i++) undone();
    expect([source(), own(), ...texts()]).toEqual(['mine', 'mine', 'a work']);
  });
});

describe('two tabs on the own slot (svl-gjp)', () => {
  const otherTabWrites = (text: string): void => void data.set(AUTOSAVE_KEY, text);

  it('undo of a link load writes nothing over what the other tab saved', async () => {
    freshProfile();
    await openLink('the link');
    otherTabWrites('own_v2');
    undone();
    expect([source(), own()]).toEqual(['mine', 'own_v2']);
    redone();
    undone();
    expect(own()).toBe('own_v2');
  });

  it('nor does it clear the slot when this tab had no own code yet', async () => {
    freshProfile();
    data.delete(AUTOSAVE_KEY);
    reload();
    await openLink('the link');
    otherTabWrites('own_v2');
    undone();
    expect([source(), own()]).toEqual([STARTER_EXAMPLE, 'own_v2']);
  });

  it('nor does undo past "Back to my code", which loaded a newer text', async () => {
    freshProfile();
    await openLink('the link');
    otherTabWrites('own_v2');
    back();
    undone();
    undone();
    expect([source(), own()]).toEqual(['mine', 'own_v2']);
    redone();
    redone();
    expect([source(), own()]).toEqual(['own_v2', 'own_v2']);
  });

  it('undo of this tab’s typing back to the loaded text still saves it', () => {
    freshProfile();
    edit('mine, typed');
    undone();
    expect(own()).toBe('mine');
    redone();
    expect(own()).toBe('mine, typed');
  });
});

describe('the page', () => {
  it('restore, type, undo keeps the other work', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    await openLink('B');
    edit('b work');
    reload();
    expect(restore('b work')).toBe(true);
    edit('b work oops');
    undone();
    reload();
    expect(texts()).toContain('a work');
    expect(texts()).toContain('b work');
  });

  it('keeps works through Run, a third link, a .py and a link equal to a saved work', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    await openLink('B');
    edit('b work');
    await openLink('C');
    run();
    edit('c work');
    await openPy('py = 1\n');
    await openLink('a work'); // the reader's own shared changes
    edit('a work, changed');
    expect(texts()).toEqual(['a work, changed', 'py = 1\n', 'c work', 'b work', 'a work']);
    expect(own()).toBe('mine');
  });

  it('undo of a restore gives the own code its origin back; redo returns to the work', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    reload();
    restore('a work');
    undone();
    expect([source(), origin()]).toEqual(['mine', 'autosave']);
    redone();
    expect([source(), origin()]).toEqual(['a work', 'edited']);
    edit('a work 2');
    expect(texts()).toEqual(['a work 2']); // the same entry: no near-copy
    expect(own()).toBe('mine');
  });

  it('restore, undo and one keystroke in a full list forks nothing and drops nothing', async () => {
    freshProfile();
    for (const code of ['A', 'B', 'C', 'D', 'E']) {
      await openLink(code);
      edit(`${code} work`);
    }
    restore('D work');
    undone();
    edit('E workx');
    expect(texts()).toEqual(['E workx', 'D work', 'C work', 'B work', 'A work']);
  });

  it('repeating restore, undo and typing leaves two works as two', async () => {
    freshProfile();
    await openLink('A');
    edit('A work');
    await openLink('B');
    let b = 'B work';
    edit(b);
    for (let i = 0; i < 6; i++) {
      restore('A work');
      undone();
      b += 'x';
      edit(b);
    }
    expect(texts()).toEqual([b, 'A work']);
    restore('A work');
    undone();
    redone();
    edit('A work;z');
    expect(texts()).toEqual(['A work;z', b]);
  });

  it('refuses a restore during a run, or of what is in the editor', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    reload();
    useStore.setState({ running: true });
    expect(restore('a work')).toBe(false);
    useStore.setState({ running: false });
    expect(restore('a work')).toBe(true);
    expect(restore('a work')).toBe(false);
  });

  it('offers the newest other work until dismissed, and deletes nothing', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    reload();
    const offer = () =>
      offerOf(useLinkWork.getState().list, useStore.getState().doc, source())?.source;
    expect(offer()).toBe('a work');
    dismissLinkWork();
    reload();
    expect(useLinkWork.getState().dismissed).toHaveLength(1);
    expect(texts()).toEqual(['a work']);
  });

  it('lists the link data that is not loaded', () => {
    const w = { id: 'i', source: 'x', files: ['a.csv', 'b.csv'], n: 1 };
    expect(missingFiles(w, [{ name: 'b.csv' }])).toEqual(['a.csv']);
  });
});

/**
 * Random actions, seeded, with saves left pending at random. The model knows nothing of the page's
 * code: it keeps which document each history step belongs to, and the rules of CONTRACTS.md 10.14
 * for the own slot and the list. After every action the editor holds the text and document the model
 * says, the own slot only ever got own code, the list only ever got link code, and no work among the
 * last MAX_WORKS is gone.
 */
describe('random sequences', () => {
  it('saves every text to its own document through switches, undo, redo and reload', async () => {
    interface Id {
      own: boolean;
      n: number;
      last: string | null;
      linkSource: string | null;
      touched: boolean;
      /** Own code: the text last loaded from or written to the slot. */
      stored: string | null;
    }
    type Step = { text: string; id: Id };
    const done: Record<string, number> = {};
    let crossings = 0;
    for (let seed = 1; seed <= 300; seed++) {
      freshProfile();
      let r = seed;
      const rand = (n: number) => {
        r = (r * 48271) % 2147483647;
        return r % n;
      };
      let ids = 0;
      let next = 0;
      const newId = (p: Partial<Id>): Id => ({
        own: false,
        n: ++ids,
        last: null,
        linkSource: null,
        touched: true,
        stored: null,
        ...p,
      });
      const ownId = (text: string): Id => newId({ own: true, stored: text });
      let now: Step = { text: 'mine', id: ownId('mine') };
      let undos: Step[] = [];
      let redos: Step[] = [];
      let known: Id[] = [];
      let pending: Step | null = null;
      let ownSlot: string | undefined = 'mine';
      let works: { n: number; text: string }[] = [];
      const ownTexts = new Set<string>(['mine']);
      const linkTexts = new Set<string>();
      const tab2 = { id: `tab2-${seed}`, last: null as string | null };
      let tab2n = ++ids;
      let tab2text = '';

      /** A save by one tab, by the list's rules. */
      const record = (doc: { n: number; last: string | null }, text: string): void => {
        const mineNow = works.find((w) => w.n === doc.n);
        if (mineNow && mineNow.text !== doc.last) doc.n = ++ids;
        const same = works.find((w) => w.n !== doc.n && w.text === text);
        works = [
          { n: same?.n ?? doc.n, text },
          ...works.filter((w) => w.n !== doc.n && w !== same),
        ].slice(0, MAX_WORKS);
        if (same) [doc.n, doc.last] = [++ids, null];
        else doc.last = text;
      };
      const flush = (): void => {
        const p = pending;
        pending = null;
        if (!p) return;
        const { own: isOwn, touched, linkSource } = p.id;
        if (isOwn) {
          if (p.text === p.id.stored) return;
          ownSlot = p.text === STARTER_EXAMPLE ? undefined : p.text;
          p.id.stored = p.text;
        } else if (
          touched &&
          p.text !== STARTER_EXAMPLE &&
          p.text !== linkSource &&
          p.text.trim()
        ) {
          record(p.id, p.text);
          if (!known.includes(p.id)) known.push(p.id);
        }
      };
      /** The editor now holds `to`. */
      const hold = (to: Step): void => {
        if (!to.id.own && to.text !== to.id.linkSource) to.id.touched = true;
        const moved = to.id !== now.id;
        const changed = moved || to.text !== now.text;
        now = to;
        if (!changed) return;
        if (pending && pending.id !== to.id) flush();
        pending = to;
        (to.id.own ? ownTexts : linkTexts).add(to.text);
      };
      /** A step that goes into the history. */
      const step = (to: Step): void => {
        if (to.id === now.id && to.text === now.text) return;
        undos.push(now);
        redos = [];
        hold(to);
      };
      const log: string[] = [];

      for (let i = 0; i < 40; i++) {
        const actions = [
          ...['link', 'link', 'type', 'type', 'type', 'paste', 'revert', 'run', 'wait', 'wait'],
          ...['undo', 'undo', 'undo', 'undo', 'redo', 'redo', 'restore', 'restore', 'file', 'back'],
          ...['reload', 'tab2 type', 'tab2 restore', 'tab2 own'],
        ];
        const action = actions[rand(actions.length)]!;
        log.push(action);
        const where = `seed ${seed}: ${log.join(', ')}`;
        const texts2 = texts();
        // any text there is, including another document's
        const any = ['mine', ...texts2, ...ownTexts, ...linkTexts];
        if (action === 'link') {
          const code = rand(3) ? `link ${++next}` : any[rand(any.length)]!;
          if (!code.trim()) continue;
          await link(code);
          step({ text: code, id: newId({ linkSource: code, touched: false }) });
        } else if (action === 'type' || action === 'paste') {
          const text = action === 'type' ? `text ${++next}` : any[rand(any.length)]!;
          type(text);
          step({ text, id: now.id });
        } else if (action === 'revert') {
          if (now.id.linkSource === null) continue;
          type(now.id.linkSource);
          step({ text: now.id.linkSource, id: now.id });
        } else if (action === 'run') {
          startRun();
          if (!now.id.own && !now.id.touched) {
            now.id.touched = true;
            if (pending && pending.id !== now.id) flush();
            pending = now;
          }
        } else if (action === 'wait') {
          pagehide();
          flush();
        } else if (action === 'undo' || action === 'redo') {
          const [from, to] = action === 'undo' ? [undos, redos] : [redos, undos];
          const s = from.pop();
          expect(action === 'undo' ? undoStep() : redoStep(), where).toBe(s !== undefined);
          if (!s) continue;
          const crossed = s.id !== now.id;
          // with nothing left to save, crossing a switch must leave the own slot as it is
          const slot = crossed && !pending ? own() : null;
          if (crossed) crossings++;
          to.push(now);
          hold(s);
          if (slot !== null) {
            pagehide();
            flush();
            expect(own(), where).toBe(slot);
          }
        } else if (action === 'restore') {
          pagehide();
          flush();
          const list = readList(kv);
          if (!list.length) continue;
          const pick = list[rand(list.length)]!;
          const entry = works.find((w) => w.text === pick.source);
          const done2 = restoreWork(pick.id);
          expect(done2, where).toBe(pick.source !== now.text);
          if (!done2) continue;
          // a restore first saves link code that is nowhere else; after a flush there is none
          const n = entry?.n ?? ++ids;
          let id = known.find((d) => d.n === n && d.last === pick.source);
          if (!id) known.push((id = newId({ n, last: pick.source })));
          step({ text: pick.source, id });
        } else if (action === 'file') {
          const text = `file ${++next}`;
          await py(text);
          step({ text, id: now.id.own ? now.id : newId({}) });
        } else if (action === 'back') {
          if (now.id.own) continue; // the button is only on link code
          pagehide();
          flush();
          backToMyCode();
          const text = ownSlot ?? STARTER_EXAMPLE;
          step({ text, id: ownId(text) });
        } else if (action === 'reload') {
          flush();
          reload();
          const text = ownSlot ?? STARTER_EXAMPLE;
          now = { text, id: ownId(text) };
          undos = [];
          redos = [];
          known = [];
        } else if (action === 'tab2 own') {
          ownSlot = `tab2 own ${++next}`;
          data.set(AUTOSAVE_KEY, ownSlot);
          ownTexts.add(ownSlot);
        } else {
          const list = readList(kv);
          if (action === 'tab2 restore') {
            if (!list.length) continue;
            const pick = list[rand(list.length)]!;
            tab2n = works.find((w) => w.text === pick.source)?.n ?? ++ids;
            tab2.id = pick.id;
            tab2.last = tab2text = pick.source;
          } else tab2text = `tab2 ${++next}`;
          const before = tab2.last;
          const next2 = save(list, { id: tab2.id, last: before }, tab2text);
          Object.assign(tab2, next2.doc);
          writeList(kv, next2.list);
          const m = { n: tab2n, last: before };
          record(m, tab2text);
          tab2n = m.n;
          linkTexts.add(tab2text);
        }
        done[action] = (done[action] ?? 0) + 1;

        expect(source(), where).toBe(now.text);
        const o = origin();
        expect(o === 'autosave' || o === 'starter', where).toBe(now.id.own);
        if (!now.id.own) expect(o, where).toBe(now.id.touched ? 'edited' : 'link');
        expect(own(), where).toBe(ownSlot);
        if (ownSlot !== undefined) expect(ownTexts, where).toContain(ownSlot);
        for (const t of texts()) expect(linkTexts, where).toContain(t);
        const kept = [source(), tab2text, ...texts()];
        for (const w of works) expect(kept, where).toContain(w.text);
      }
      reload();
      flush();
      const where = `seed ${seed} at the end: ${log.join(', ')}`;
      expect(own(), where).toBe(ownSlot);
      for (const w of works) expect([tab2text, ...texts()], where).toContain(w.text);
    }
    // the sequences did get to all of it
    for (const a of [
      'link',
      'undo',
      'redo',
      'restore',
      'file',
      'back',
      'reload',
      'tab2 restore',
      'tab2 own',
    ]) {
      expect(done[a], a).toBeGreaterThan(100);
    }
    expect(crossings).toBeGreaterThan(500);
  }, 120_000);
});
