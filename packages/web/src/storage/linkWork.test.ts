import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFiles } from '../files/filesStore';
import { useShare } from '../share/shareState';
import { useStore } from '../store';
import { AUTOSAVE_KEY, autosaveAction, createAutosaver, type Autosaver, type KV } from './autosave';
import {
  LINK_PREV_KEY,
  LINK_WORK_FILES_KEY,
  LINK_WORK_KEY,
  NO_SLOTS,
  promote,
  readSlots,
  saveWork,
  writeSlots,
  type Slots,
} from './linkSlots';
import {
  atRisk,
  canRestore,
  dismissLinkWork,
  forgetRestore,
  loadLinkWork,
  missingFiles,
  noteSaved,
  offerOf,
  restoreFromMenu,
  restoreOffer,
  setFlush,
  startNewWork,
  useLinkWork,
} from './linkWork';

let data = new Map<string, string>();
const kv: KV = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => void data.set(k, v),
  removeItem: (k) => void data.delete(k),
};

const work = (code: string) => ({ code, files: [] });
const codes = (s: Slots) => [s.cur?.code ?? null, s.prev?.code ?? null];
const STARTER = 'starter text';

describe('slot storage', () => {
  beforeEach(() => void (data = new Map()));

  it('reads what an earlier version saved, with no previous slot', () => {
    data.set(LINK_WORK_KEY, 'x = 1');
    data.set(LINK_WORK_FILES_KEY, '["a.csv", 3]');
    expect(readSlots(kv)).toEqual({ cur: { code: 'x = 1', files: ['a.csv'] }, prev: null });
  });

  it('survives blank, corrupt and blocked storage', () => {
    data.set(LINK_WORK_KEY, ' \n');
    data.set(LINK_PREV_KEY, '{oops');
    expect(readSlots(kv)).toEqual(NO_SLOTS);
    data.set(LINK_WORK_KEY, 'x');
    data.set(LINK_WORK_FILES_KEY, '{oops');
    data.set(LINK_PREV_KEY, '{"code": 4}');
    expect(readSlots(kv)).toEqual({ cur: work('x'), prev: null });
    expect(readSlots(null)).toEqual(NO_SLOTS);
  });

  it('never overwrites the current slot when the older one cannot be saved', () => {
    for (const failing of [LINK_PREV_KEY, LINK_WORK_KEY]) {
      data = new Map([
        [LINK_WORK_KEY, 'b'],
        [LINK_PREV_KEY, JSON.stringify(work('a'))],
      ]);
      const full: KV = {
        ...kv,
        setItem: (k, v) => {
          if (k === failing) throw new Error('quota');
          kv.setItem(k, v);
        },
      };
      const before = readSlots(full);
      expect(writeSlots(full, before, saveWork(before, null, work('c')))).toBe(false);
      expect(codes(readSlots(kv))).toEqual(['b', 'a']);
    }
  });
});

describe('slot rules', () => {
  it('a work going on overwrites itself; other work moves back; restore swaps', () => {
    let s = saveWork(NO_SLOTS, null, work('a1'));
    s = saveWork(s, 'a1', work('a2'));
    expect(codes(s)).toEqual(['a2', null]);
    s = saveWork(s, null, work('b'));
    expect(codes(s)).toEqual(['b', 'a2']);
    expect(codes(saveWork(s, null, work('b')))).toEqual(['b', 'a2']); // equal: no push
    s = promote(s, work('a2'));
    expect(codes(s)).toEqual(['a2', 'b']);
    expect(promote(s, work('a2'))).toBe(s);
    expect(codes(saveWork(s, 'a2', work('a3')))).toEqual(['a3', 'b']); // edited after a restore
  });

  it('warns only when a third work would push the oldest out', () => {
    const two = { cur: work('b'), prev: work('a') };
    expect(atRisk(two, 'c', 'link')).toBe(true);
    expect(atRisk(two, 'b', 'link')).toBe(false);
    expect(atRisk({ cur: work('a'), prev: null }, 'c', 'link')).toBe(false);
    expect(atRisk(two, 'c', 'autosave')).toBe(false);
  });
});

/** One tab, driving the real store, autosaver and restore. */
function setup() {
  data = new Map([[AUTOSAVE_KEY, 'mine']]);
  vi.stubGlobal('localStorage', kv);
  vi.stubGlobal('document', { querySelector: () => null });
  forgetRestore();
  useShare.setState({ linkSource: null });
  useFiles.setState({ files: [], notes: [] });
  useStore.setState({ source: 'mine', origin: 'autosave', running: false });
}

let saver: Autosaver;
const startSaver = (): void => {
  saver = createAutosaver({
    kv,
    starter: STARTER,
    state: () => ({
      ...useStore.getState(),
      linkSource: useShare.getState().linkSource,
      mine: useLinkWork.getState().mine,
      files: useLinkWork.getState().files,
    }),
    onSaveLink: noteSaved,
    setTimer: (f) => f,
    clearTimer: () => {},
  });
  setFlush(() => saver.flush());
};
const save = (): void => {
  saver.schedule();
  saver.flush();
};

const edit = (source: string): void => {
  useStore.getState().setSource(source);
  if (useStore.getState().origin === 'link') useStore.setState({ origin: 'edited' });
  save();
};
/** What loadFromHash does to the state. */
const openLink = (code: string): void => {
  saver.flush();
  forgetRestore();
  startNewWork([]);
  useShare.setState({ linkSource: code });
  useStore.setState({ source: code, origin: 'link' });
  save();
};
const reload = (): void => {
  forgetRestore();
  useShare.setState({ linkSource: null });
  useStore.setState({ source: data.get(AUTOSAVE_KEY) ?? STARTER, origin: 'autosave' });
  loadLinkWork();
  startSaver();
};
const editor = () => useStore.getState().source;
const now = () => ({ source: editor(), origin: useStore.getState().origin });
const slots = () => codes(readSlots(kv));

describe('a tab', () => {
  beforeEach(() => {
    setup();
    loadLinkWork();
    startSaver();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('A, then B edited, then restore A: B survives a reload', () => {
    openLink('A');
    edit('a work');
    openLink('B');
    edit('b work');
    restoreOffer();
    expect(editor()).toBe('a work');
    expect(slots()).toEqual(['a work', 'b work']);
    reload();
    expect(editor()).toBe('mine');
    restoreFromMenu();
    expect(editor()).toBe('a work');
    restoreFromMenu();
    expect(editor()).toBe('b work');
    expect(data.get(AUTOSAVE_KEY)).toBe('mine');
  });

  it('a third link pushes out the oldest, and only that one', () => {
    openLink('A');
    edit('a work');
    openLink('B');
    edit('b work');
    openLink('C');
    expect(slots()).toEqual(['b work', 'a work']); // only opened: nothing moves
    expect(atRisk(useLinkWork.getState().slots, editor(), 'link')).toBe(true);
    edit('c work');
    expect(slots()).toEqual(['c work', 'b work']);
  });

  it('two tabs: a save does not overwrite what another tab saved', () => {
    openLink('A');
    edit('tab 1');
    data.set(LINK_WORK_KEY, 'tab 2'); // the other tab
    edit('tab 1 more');
    expect(slots()).toEqual(['tab 1 more', 'tab 2']);
  });

  it('two tabs: a restore takes what is saved now, not what was offered', () => {
    data.set(LINK_WORK_KEY, 'a1');
    reload();
    data.set(LINK_WORK_KEY, 'a2'); // the other tab typed on
    restoreOffer();
    expect(editor()).toBe('a2');
  });

  it('keeps origin edited, and undo and redo move the origin and the slots with the code', () => {
    openLink('A');
    edit('a work');
    openLink('B');
    edit('b work');
    restoreOffer();
    edit('b work'); // undo
    expect(slots()).toEqual(['b work', 'a work']);
    edit('a work'); // redo
    expect(now()).toEqual({ source: 'a work', origin: 'edited' });
    expect(slots()).toEqual(['a work', 'b work']);
    reload();
    restoreFromMenu();
    edit('mine'); // undo
    expect(now()).toEqual({ source: 'mine', origin: 'autosave' });
    expect(data.get(AUTOSAVE_KEY)).toBe('mine');
  });

  it('is refused during a run, and says so when there is nothing else to restore', () => {
    data.set(LINK_WORK_KEY, 'link work');
    useStore.setState({ running: true });
    expect(restoreFromMenu()).toBe(false);
    expect(editor()).toBe('mine');
    useStore.setState({ running: false });
    expect(restoreFromMenu()).toBe(true);
    expect(restoreFromMenu()).toBe(false);
  });

  it('dismissing hides this work only and deletes nothing', () => {
    data.set(LINK_WORK_KEY, 'link work');
    reload();
    dismissLinkWork();
    reload();
    const { slots: s, dismissed } = useLinkWork.getState();
    expect(offerOf(s, editor(), null)?.code).toBe('link work');
    expect(dismissed).toHaveLength(1);
    expect(slots()).toEqual(['link work', null]);
    expect(canRestore()).toBe(true);
  });

  it('lists the link data that is not loaded', () => {
    const w = { code: 'x', files: ['a.csv', 'b.csv'] };
    expect(missingFiles(w, [{ name: 'b.csv' }])).toEqual(['a.csv']);
  });

  it('only changed link code is saved', () => {
    const s = { origin: 'edited' as const, starter: 'S', linkSource: 'L' };
    expect(autosaveAction({ ...s, source: 'new' })).toBe('save-link');
    for (const source of ['L', 'S', '  ']) {
      expect(autosaveAction({ ...s, source })).toBe('skip');
    }
  });

  /**
   * Random sequences of actions. Every changed link work is in the editor or in a slot until two
   * newer ones have taken its place, and the reader's own autosave never changes.
   */
  it('keeps the two newest works through any sequence of actions', () => {
    for (let seed = 1; seed <= 300; seed++) {
      setup();
      loadLinkWork();
      startSaver();
      let r = seed;
      const rand = (n: number) => {
        r = (r * 48271) % 2147483647;
        return r % n;
      };
      /** Works by identity, newest use first; the text of each is its latest. */
      let works: { id: number; text: string }[] = [];
      let held: number | null = null; // the work in the editor
      let next = 0;
      const touch = (id: number, text: string) => {
        works = [{ id, text }, ...works.filter((w) => w.id !== id)];
      };
      const log: string[] = [];
      for (let i = 0; i < 25; i++) {
        const action = rand(5);
        log.push(['link', 'edit', 'reload', 'restore', 'menu'][action]!);
        if (action === 0) {
          openLink(`link ${++next}`);
          held = null;
        } else if (action === 1) {
          if (useStore.getState().origin === 'autosave') continue; // own code is not a work
          held ??= ++next;
          const text = `work ${held} v${i}`;
          edit(text);
          touch(held, text);
        } else if (action === 2) {
          reload();
          held = null;
        } else {
          const done = action === 3 ? restoreOffer() : restoreFromMenu();
          if (!done) continue;
          const w = works.find((x) => x.text === editor());
          expect(w, `seed ${seed}: ${log.join(' ')}`).toBeDefined();
          held = w!.id;
          touch(w!.id, w!.text);
        }
        save();
        const kept = [editor(), ...slots()];
        for (const w of works.slice(0, 2)) {
          expect(kept, `seed ${seed}: ${log.join(' ')}`).toContain(w.text);
        }
        expect(data.get(AUTOSAVE_KEY)).toBe('mine');
      }
    }
  });
});
