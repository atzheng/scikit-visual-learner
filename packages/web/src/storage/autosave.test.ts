import { describe, expect, it, vi } from 'vitest';
import {
  AUTOSAVE_KEY,
  autosaveAction,
  chooseInitial,
  createAutosaver,
  getLocalStorage,
  readAutosave,
  writeAutosave,
  type KV,
} from './autosave';
import { linkDoc, type LinkDoc } from './doc';

function memory(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const throwing: KV = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

const doc = linkDoc({ linkSource: null, loaded: '', files: [], touched: true });

describe('chooseInitial: autosave > starter', () => {
  const starter = 'STARTER';
  it('uses the starter on a fresh profile', () => {
    expect(chooseInitial({ autosave: null, starter })).toEqual({
      source: starter,
      origin: 'starter',
    });
  });
  it('restores the autosave', () => {
    expect(chooseInitial({ autosave: 'mine', starter })).toEqual({
      source: 'mine',
      origin: 'autosave',
    });
  });
});

describe('storage that fails', () => {
  it('reads and writes without throwing', () => {
    expect(readAutosave(throwing)).toBeNull();
    expect(writeAutosave(throwing, 'x')).toBe(false);
    expect(readAutosave(null)).toBeNull();
    expect(writeAutosave(null, 'x')).toBe(false);
  });
  it('treats an emptied editor as a real save', () => {
    const kv = memory();
    expect(writeAutosave(kv, '')).toBe(true);
    expect(readAutosave(kv)).toBe('');
    expect(chooseInitial({ autosave: '', starter: 'S' })).toEqual({
      source: '',
      origin: 'autosave',
    });
  });
  it('getLocalStorage is null when access throws', () => {
    const orig = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(getLocalStorage()).toBeNull();
    } finally {
      if (orig) Object.defineProperty(globalThis, 'localStorage', orig);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe('autosaveAction', () => {
  it('never saves link code', () => {
    expect(autosaveAction({ origin: 'link', source: 'x', starter: 's' })).toBe('skip');
  });
  it('saves edits, clears when back at the starter', () => {
    expect(autosaveAction({ origin: 'edited', source: 'x', starter: 's' })).toBe('save-link');
    expect(autosaveAction({ origin: 'starter', source: 'x', starter: 's' })).toBe('save');
    expect(autosaveAction({ origin: 'autosave', source: 's', starter: 's' })).toBe('clear');
  });
});

describe('createAutosaver', () => {
  it('debounces: only the last state is written', () => {
    vi.useFakeTimers();
    try {
      const kv = memory();
      const st = { origin: 'autosave' as const, source: 'a', doc };
      const saveLink = (_: LinkDoc, source: string) => {
        kv.setItem('link', source);
        return true;
      };
      const saver = createAutosaver({ kv, state: () => st, saveLink, starter: 's', delayMs: 100 });
      saver.schedule();
      st.source = 'ab';
      vi.advanceTimersByTime(50);
      saver.schedule();
      st.source = 'abc';
      saver.schedule();
      vi.advanceTimersByTime(99);
      expect(kv.data.size).toBe(0);
      vi.advanceTimersByTime(1);
      expect(kv.getItem(AUTOSAVE_KEY)).toBe('abc');
    } finally {
      vi.useRealTimers();
    }
  });
  it('checks the origin when the timer fires, and flush saves a pending change', () => {
    vi.useFakeTimers();
    try {
      const kv = memory();
      kv.setItem(AUTOSAVE_KEY, 'mine');
      const st: { origin: 'link' | 'edited' | 'autosave'; source: string; doc: LinkDoc } = {
        origin: 'link',
        source: 'link code',
        doc,
      };
      const saveLink = (_: LinkDoc, source: string) => {
        kv.setItem('link', source);
        return true;
      };
      const saver = createAutosaver({ kv, state: () => st, saveLink, starter: 's', delayMs: 100 });
      saver.schedule();
      vi.advanceTimersByTime(100);
      expect(kv.getItem(AUTOSAVE_KEY)).toBe('mine'); // link code did not overwrite it
      st.origin = 'edited';
      st.source = 'changed';
      saver.schedule();
      saver.flush();
      // edited link code goes elsewhere: the reader's own code is untouched
      expect(kv.getItem(AUTOSAVE_KEY)).toBe('mine');
      expect(kv.getItem('link')).toBe('changed');
      st.origin = 'autosave';
      st.source = 'my new work';
      saver.schedule();
      saver.flush();
      expect(kv.getItem(AUTOSAVE_KEY)).toBe('my new work');
      vi.advanceTimersByTime(500); // nothing pending any more
      saver.flush();
    } finally {
      vi.useRealTimers();
    }
  });
  it('takes what to save at schedule time, and does another document’s save first', () => {
    const kv = memory();
    let st = { origin: 'autosave' as 'autosave' | 'edited', source: 'own', doc };
    const saveLink = (_: LinkDoc, source: string) => (kv.setItem('link', source), true);
    const saver = createAutosaver({ kv, state: () => st, saveLink, starter: 's', delayMs: 100 });
    saver.schedule();
    const other = { ...doc };
    st = { origin: 'edited', source: 'work', doc: other };
    saver.schedule();
    expect([kv.getItem(AUTOSAVE_KEY), kv.getItem('link')]).toEqual(['own', null]);
    st.source = 'not scheduled';
    saver.flush();
    expect(kv.getItem('link')).toBe('work');
  });
  it('does not throw when storage is blocked, and reports the failure once', () => {
    const onFail = vi.fn();
    const saver = createAutosaver({
      kv: throwing,
      state: () => ({ origin: 'autosave', source: 'x', doc }),
      starter: 's',
      onFail,
    });
    saver.schedule();
    expect(() => saver.flush()).not.toThrow();
    saver.schedule();
    saver.flush();
    expect(onFail).toHaveBeenCalledTimes(1);
  });
});
