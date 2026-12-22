import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFiles } from '../files/filesStore';
import { useStore } from '../store';
import {
  AUTOSAVE_KEY,
  LINK_WORK_FILES_KEY,
  LINK_WORK_KEY,
  autosaveAction,
  readLinkWork,
  type KV,
} from './autosave';
import {
  canRestore,
  dismissLinkWork,
  forgetRestore,
  missingFiles,
  offerLinkWork,
  restoreFromMenu,
  restoreOffer,
  useLinkWork,
} from './linkWork';

let data = new Map<string, string>();
const kv: KV = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => void data.set(k, v),
  removeItem: (k) => void data.delete(k),
};

beforeEach(() => {
  data = new Map();
  vi.stubGlobal('localStorage', kv);
  vi.stubGlobal('document', { querySelector: () => null });
  forgetRestore();
  offerLinkWork(null);
  useFiles.setState({ files: [], notes: [] });
  useStore.setState({ source: 'mine', origin: 'autosave', running: false });
});
afterEach(() => vi.unstubAllGlobals());

const edit = (source: string): void => useStore.getState().setSource(source);
const now = () => {
  const { source, origin } = useStore.getState();
  return { source, origin };
};

describe('readLinkWork', () => {
  it('reads the code and the data file names', () => {
    data.set(LINK_WORK_KEY, 'x = 1');
    data.set(LINK_WORK_FILES_KEY, '["a.csv", 3]');
    expect(readLinkWork(kv)).toEqual({ code: 'x = 1', files: ['a.csv'] });
  });
  it('treats a blank slot as empty and survives a corrupt file list or blocked storage', () => {
    data.set(LINK_WORK_KEY, ' \n');
    expect(readLinkWork(kv)).toBeNull();
    data.set(LINK_WORK_KEY, 'x');
    data.set(LINK_WORK_FILES_KEY, '{oops');
    expect(readLinkWork(kv)).toEqual({ code: 'x', files: [] });
    expect(readLinkWork(null)).toBeNull();
    const blocked: KV = {
      ...kv,
      getItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readLinkWork(blocked)).toBeNull();
  });
});

describe('what may overwrite the link slot', () => {
  const s = { origin: 'edited' as const, starter: 'S', linkSource: 'L', saved: 'older' };
  it('only newer work', () => {
    expect(autosaveAction({ ...s, source: 'new' })).toBe('save-link');
    expect(autosaveAction({ ...s, source: 'L' })).toBe('skip'); // only run
    expect(autosaveAction({ ...s, source: 'L', saved: null })).toBe('save-link');
    expect(autosaveAction({ ...s, source: '  ' })).toBe('skip');
    expect(autosaveAction({ ...s, source: 'S' })).toBe('skip');
  });
});

describe('restore', () => {
  beforeEach(() => data.set(LINK_WORK_KEY, 'link work'));

  it('keeps origin edited, and undo and redo move the origin with the code', () => {
    offerLinkWork(readLinkWork(kv));
    restoreOffer();
    expect(now()).toEqual({ source: 'link work', origin: 'edited' });
    expect(useLinkWork.getState().restored?.code).toBe('link work');
    edit('mine'); // undo
    expect(now()).toEqual({ source: 'mine', origin: 'autosave' });
    edit('link work'); // redo
    expect(now()).toEqual({ source: 'link work', origin: 'edited' });
    expect(data.has(AUTOSAVE_KEY)).toBe(false);
  });

  it('is refused during a run', () => {
    useStore.setState({ running: true });
    restoreFromMenu();
    expect(now().source).toBe('mine');
    expect(useFiles.getState().notes[0]?.text).toMatch(/Stop the run/);
  });

  it('dismissing hides this work only and deletes nothing', () => {
    offerLinkWork(readLinkWork(kv));
    dismissLinkWork();
    offerLinkWork(readLinkWork(kv));
    expect(useLinkWork.getState().dismissed).toBe(true);
    expect(data.get(LINK_WORK_KEY)).toBe('link work');
    expect(canRestore()).toBe(true);
    offerLinkWork({ code: 'other work', files: [] });
    expect(useLinkWork.getState().dismissed).toBe(false);
  });

  it('the menu falls back to older work that was replaced while it was in the editor', () => {
    offerLinkWork(readLinkWork(kv));
    useStore.setState({ source: 'newer', origin: 'edited' });
    data.set(LINK_WORK_KEY, 'newer');
    restoreFromMenu();
    expect(now().source).toBe('link work');
  });

  it('lists the link data that is not loaded', () => {
    const work = { code: 'x', files: ['a.csv', 'b.csv'] };
    expect(missingFiles(work, [{ name: 'b.csv' }])).toEqual(['a.csv']);
  });
});
