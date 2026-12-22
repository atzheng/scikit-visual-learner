import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STARTER_EXAMPLE } from '../course';
import { useFiles } from '../files/filesStore';
import { openFiles } from '../files/openFiles';
import { encodeShare } from '../share/link';
import { backToMyCode, loadFromHash, useShare } from '../share/shareState';
import { useStore } from '../store';
import { AUTOSAVE_KEY, autosaveAction, type KV } from './autosave';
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
  type Doc,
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
function save(list: Work[], doc: Doc, source: string) {
  return saveWork(list, doc, { source, files: [] }, id);
}

describe('the list', () => {
  const fresh = (): Doc => ({ id: id(), last: null });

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

// ---- the page's own modules, with a stand-in for the browser and the editor's history -------------

const editor = () => useStore.getState().source;
const origin = () => useStore.getState().origin;
let pagehide = () => {};

beforeAll(() => {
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
afterAll(() => vi.unstubAllGlobals());

/** A reload: what was pending is saved, and the reader's own code comes back. */
function reload(): void {
  pagehide();
  loadLinkWork(); // a new page knows no history
  useShare.setState({ linkSource: null });
  const own = data.get(AUTOSAVE_KEY);
  useStore.setState({
    source: own ?? STARTER_EXAMPLE,
    origin: own === undefined ? 'starter' : 'autosave',
  });
  pagehide();
}
function freshProfile(): void {
  pagehide();
  data = new Map([[AUTOSAVE_KEY, 'mine']]);
  useFiles.setState({ files: [], notes: [] });
  useStore.setState({ running: false });
  reload();
}
const edit = (source: string): void => {
  useStore.getState().setSource(source);
  pagehide();
};
async function openLink(code: string): Promise<void> {
  const r = await encodeShare({ code, files: {} });
  if (!r.ok) throw new Error(r.error);
  await loadFromHash(`#c=${r.fragment}`);
  pagehide();
}
const run = (): void => {
  useStore.setState({ running: true });
  useStore.setState({ running: false });
  pagehide();
};
const openPy = async (text: string): Promise<void> => {
  await openFiles([new File([text], 'f.py')]);
  pagehide();
};
const restore = (source: string): boolean => {
  const done = restoreWork(readList(kv).find((w) => w.source === source)!.id);
  pagehide();
  return done;
};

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
    edit('b work'); // undo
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
    expect(data.get(AUTOSAVE_KEY)).toBe('mine');
  });

  it('undo of a restore gives the own code its origin back; redo returns to the work', async () => {
    freshProfile();
    await openLink('A');
    edit('a work');
    reload();
    restore('a work');
    edit('mine'); // undo
    expect([editor(), origin()]).toEqual(['mine', 'autosave']);
    edit('a work'); // redo
    expect([editor(), origin()]).toEqual(['a work', 'edited']);
    edit('a work 2');
    expect(texts()).toEqual(['a work 2']); // the same entry: no near-copy
    expect(data.get(AUTOSAVE_KEY)).toBe('mine');
  });

  it('restore, undo and one keystroke in a full list forks nothing and drops nothing', async () => {
    freshProfile();
    for (const code of ['A', 'B', 'C', 'D', 'E']) {
      await openLink(code);
      edit(`${code} work`);
    }
    restore('D work');
    edit('E work'); // undo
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
      edit(b); // undo
      b += 'x';
      edit(b);
    }
    expect(texts()).toEqual([b, 'A work']);
    restore('A work');
    edit(b); // undo
    edit('A work'); // redo
    edit('A work;z');
    expect(texts()).toEqual(['A work;z', b]);
  });

  /** Restores, undo, redo and typing in any order keep the same entries: no near-copies. */
  it('makes no new entry through undo and redo across restores', async () => {
    let crossings = 0;
    for (let seed = 1; seed <= 150; seed++) {
      freshProfile();
      let r = seed;
      const rand = (n: number) => {
        r = (r * 48271) % 2147483647;
        return r % n;
      };
      const count = 2 + rand(4);
      for (let i = 0; i < count; i++) {
        await openLink(`link ${i}`);
        edit(`work ${i}`);
      }
      if (rand(2)) reload(); // start from the own code, or from the last link work
      const ids = () =>
        readList(kv)
          .map((w) => w.id)
          .sort();
      const before = ids();
      const undo: { from: string; to: string }[] = [];
      let redo: typeof undo = [];
      let next = 0;
      const log: string[] = [];
      for (let i = 0; i < 30; i++) {
        const action = rand(4);
        log.push(['restore', 'undo', 'redo', 'type'][action]!);
        const was = editor();
        if (action === 0) {
          const others = texts().filter((t) => t !== was);
          if (!restore(others[rand(others.length)]!)) continue;
        } else if (action === 1 || action === 2) {
          const [from, to] = action === 1 ? [undo, redo] : [redo, undo];
          const step = from.pop();
          if (!step) continue;
          to.push(step);
          edit(action === 1 ? step.from : step.to);
          crossings++;
          continue;
        } else edit(`typed ${++next}`);
        undo.push({ from: was, to: editor() });
        redo = [];
      }
      expect(ids(), `seed ${seed}: ${log.join(', ')}`).toEqual(before);
    }
    expect(crossings).toBeGreaterThan(500);
  }, 60_000);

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
    const offer = () => {
      const { list, doc } = useLinkWork.getState();
      return offerOf(list, doc, editor())?.source;
    };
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

  /**
   * Random actions, seeded. `model` says which works there are, newest first, by the rules of
   * CONTRACTS.md 10.14: after every action each of the last MAX_WORKS is in the list or an editor,
   * and the own autosave only changes through the reader's own code.
   *
   * Left out, because undo there keeps the new origin (svl-gjp): undo and redo across a link being
   * loaded or "Back to my code".
   */
  it('never loses one of the last works, and never touches the own autosave', async () => {
    type Kind = 'own' | 'edit' | 'file' | 'restore' | 'link' | 'back';
    const done: Record<string, number> = {};
    for (let seed = 1; seed <= 250; seed++) {
      freshProfile();
      let r = seed;
      const rand = (n: number) => {
        r = (r * 48271) % 2147483647;
        return r % n;
      };
      let undo: { from: string; to: string; kind: Kind }[] = [];
      let redo: typeof undo = [];
      type Id = { doc: number; last: string | null };
      /** Each replacement as [before, after], with the document each side was when last left. */
      const boundaries = new Map<string, { from: Id; to: Id }>();
      let own = 'mine';
      let docs = 0;
      let next = 0;
      const tab = { doc: ++docs, last: null as string | null };
      const tab2 = { doc: ++docs, last: null as string | null, text: '' };
      let model: { doc: number; text: string }[] = [];
      const newDoc = (t: typeof tab) => {
        t.doc = ++docs;
        t.last = null;
      };
      const record = (t: typeof tab, text: string) => {
        const mineNow = model.find((w) => w.doc === t.doc);
        if (mineNow && mineNow.text !== t.last) newDoc(t);
        const same = model.find((w) => w.doc !== t.doc && w.text === text);
        model = [
          { doc: same?.doc ?? t.doc, text },
          ...model.filter((w) => w.doc !== t.doc && w !== same),
        ].slice(0, MAX_WORKS);
        if (same) newDoc(t);
        else t.last = text;
      };
      const changed = (source: string, o: ReturnType<typeof origin>) =>
        autosaveAction({
          origin: o,
          source,
          starter: STARTER_EXAMPLE,
          linkSource: useShare.getState().linkSource,
        }) === 'save-link';
      const log: string[] = [];

      for (let i = 0; i < 30; i++) {
        const action = [
          'link',
          'type',
          'type',
          'paste',
          'run',
          'undo',
          'undo',
          'redo',
          'restore',
          'restore',
          'file',
          'back',
          'reload',
          'tab2 type',
          'tab2 restore',
        ][rand(15)]!;
        log.push(action);
        const was: Id = { doc: tab.doc, last: tab.last };
        const before = editor();
        const beforeOrigin = origin();
        const mineCode = beforeOrigin === 'autosave' || beforeOrigin === 'starter';
        let kind: Kind | null = null;
        let restored: { doc: number; text: string } | undefined;
        if (action === 'link') {
          await openLink(`link ${++next}`);
          newDoc(tab);
          kind = 'link';
        } else if (action === 'type' || action === 'paste') {
          const saved = texts();
          if (action === 'paste' && (mineCode || !saved.length)) continue;
          edit(action === 'type' ? `text ${++next}` : saved[rand(saved.length)]!);
          kind = mineCode ? 'own' : 'edit';
        } else if (action === 'run') {
          run();
        } else if (action === 'undo' || action === 'redo') {
          const [from, to] = action === 'undo' ? [undo, redo] : [redo, undo];
          const step = from.at(-1);
          if (!step || step.kind === 'link' || step.kind === 'back') continue;
          from.pop();
          to.push(step);
          edit(action === 'undo' ? step.from : step.to);
        } else if (action === 'restore') {
          const saved = readList(kv);
          if (!saved.length) continue;
          const pick = saved[rand(saved.length)]!;
          restored = model.find((w) => w.text === pick.source);
          if (!restore(pick.source)) continue;
          kind = 'restore';
        } else if (action === 'file') {
          await openPy(`file ${++next}`);
          kind = mineCode ? 'own' : 'file';
          if (!mineCode) newDoc(tab);
        } else if (action === 'back') {
          backToMyCode();
          pagehide();
          newDoc(tab);
          kind = 'back';
        } else if (action === 'reload') {
          reload();
          newDoc(tab);
          undo = [];
          redo = [];
          boundaries.clear();
        } else {
          const list = readList(kv);
          if (action === 'tab2 restore') {
            if (!list.length) continue;
            const pick = list[rand(list.length)]!;
            tab2.doc = model.find((w) => w.text === pick.source)?.doc ?? ++docs;
            tab2.last = tab2.text = pick.source;
            saved2.set(seed, { id: pick.id, last: pick.source });
          } else tab2.text = `tab2 ${++next}`;
          const next2 = save(
            list,
            saved2.get(seed) ?? { id: `tab2-${seed}`, last: null },
            tab2.text,
          );
          saved2.set(seed, next2.doc);
          writeList(kv, next2.list);
          record(tab2, tab2.text);
        }
        done[action] = (done[action] ?? 0) + 1;

        const after = editor();
        const step = action === 'undo' || action === 'redo';
        if (kind && after !== before) {
          undo.push({ from: before, to: after, kind });
          redo = [];
        }
        const replaced =
          kind === 'link' || kind === 'back' || kind === 'file' || kind === 'restore';
        if (kind === 'restore') {
          tab.doc = restored?.doc ?? ++docs;
          tab.last = after;
        }
        if (replaced && after !== before) {
          const key = JSON.stringify([before, after]);
          boundaries.delete(key); // the newest of a pair is found first
          boundaries.set(key, { from: was, to: { doc: tab.doc, last: tab.last } });
        }
        if (!replaced && action !== 'reload') {
          const redone = JSON.stringify([before, after]);
          const undone = JSON.stringify([after, before]);
          const found = [...boundaries].reverse().find(([k]) => k === redone || k === undone);
          if (found) {
            const back = found[0] === undone;
            const sides = found[1];
            if (changed(before, beforeOrigin)) record(tab, before);
            sides[back ? 'to' : 'from'] = { doc: tab.doc, last: tab.last };
            Object.assign(tab, sides[back ? 'from' : 'to']);
          }
        }
        // (the page saves when the code or its origin changes)
        const active =
          !action.startsWith('tab2') && (after !== before || origin() !== beforeOrigin);
        if (active && changed(after, origin())) record(tab, after);

        const where = `seed ${seed}: ${log.join(', ')}`;
        if (kind === 'own' || (step && (origin() === 'autosave' || origin() === 'starter'))) {
          own = after;
        }
        expect(data.get(AUTOSAVE_KEY), where).toBe(own === STARTER_EXAMPLE ? undefined : own);
        const kept = [editor(), tab2.text, ...texts()];
        for (const w of model) expect(kept, where).toContain(w.text);
      }
    }
    // the sequences did get to all of it
    for (const a of ['undo', 'redo', 'restore', 'file', 'back', 'tab2 restore']) {
      expect(done[a], a).toBeGreaterThan(50);
    }
  }, 60_000);
});

/** The second tab's document in each seed. */
const saved2 = new Map<number, Doc>();
