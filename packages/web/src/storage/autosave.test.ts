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

describe('chooseInitial: link > autosave > starter', () => {
  const starter = 'STARTER';
  it('uses the starter on a fresh profile', () => {
    expect(chooseInitial({ hash: '', autosave: null, starter })).toEqual({
      source: starter,
      origin: 'starter',
    });
  });
  it('restores the autosave', () => {
    expect(chooseInitial({ hash: '', autosave: 'mine', starter })).toEqual({
      source: 'mine',
      origin: 'autosave',
    });
  });
  it('leaves a share link to the link loader, ignoring the autosave', () => {
    expect(chooseInitial({ hash: '#c=abc', autosave: 'mine', starter })).toEqual({
      source: starter,
      origin: 'starter',
    });
  });
  it('ignores hashes that are not share links', () => {
    expect(chooseInitial({ hash: '#section', autosave: 'mine', starter }).source).toBe('mine');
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
    expect(chooseInitial({ hash: '', autosave: '', starter: 'S' })).toEqual({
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
      const st = { origin: 'autosave' as const, source: 'a' };
      const saveLink = (source: string) => {
        kv.setItem('link', source);
        return true;
      };
      const saver = createAutosaver({ kv, state: () => st, saveLink, starter: 's', delayMs: 100 });
      saver.schedule();
      st.source = 'ab';
      vi.advanceTimersByTime(50);
      saver.schedule();
      st.source = 'abc';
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
      const st: { origin: 'link' | 'edited' | 'autosave'; source: string } = {
        origin: 'link',
        source: 'link code',
      };
      const saveLink = (source: string) => {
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
  it('does not throw when storage is blocked, and reports the failure once', () => {
    const onFail = vi.fn();
    const saver = createAutosaver({
      kv: throwing,
      state: () => ({ origin: 'autosave', source: 'x' }),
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
