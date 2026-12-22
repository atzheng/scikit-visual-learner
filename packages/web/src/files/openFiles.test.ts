import { beforeEach, describe, expect, it, vi } from 'vitest';
import { docState, linkDoc, ownDoc } from '../storage/doc';
import { useStore } from '../store';
import { useFiles } from './filesStore';
import { openFiles, useOpened } from './openFiles';

/** Like the worker: a file write is answered only when the run is over. */
const runtime = vi.hoisted(() => {
  let release = () => {};
  let done = Promise.resolve();
  return {
    state: 'ready',
    writeFile: () => done,
    hold() {
      done = new Promise<void>((r) => (release = r));
    },
    release: () => release(),
  };
});
vi.mock('../runtime/instance', () => ({
  currentRuntime: () => runtime,
  getRuntime: () => runtime,
}));

const file = (name: string, text: string) => new File([text], name);

beforeEach(() => {
  vi.stubGlobal('document', { querySelector: () => null });
  runtime.release();
  useStore.setState({ ...docState('old = 1\n', ownDoc('autosave', 'old = 1\n')), running: false });
  useOpened.setState({ name: null, overLink: null });
  useFiles.setState({ files: [], notes: [] });
});

describe('openFiles during a run', () => {
  it('refuses the code file at once and still adds the CSV', async () => {
    runtime.hold();
    runtime.state = 'running';
    useStore.setState({ running: true });
    const done = openFiles([file('d.csv', 'a\n1\n'), file('mixed.py', 'new = 2\n')]);
    expect(useFiles.getState().notes.map((n) => n.text)).toEqual([
      'Stop the run before opening mixed.py.',
    ]);
    useStore.setState({ running: false });
    runtime.release();
    await done;
    runtime.state = 'ready';
    expect(useStore.getState().source).toBe('old = 1\n');
    expect(useFiles.getState().files.map((f) => f.name)).toEqual(['d.csv']);
  });

  it('keeps "last open wins" when the first pick also holds a CSV', async () => {
    runtime.hold();
    const first = openFiles([file('d.csv', 'a\n1\n'), file('first.py', 'first = 1\n')]);
    const second = openFiles([file('second.py', 'second = 2\n')]);
    await second;
    runtime.release();
    await first;
    expect(useStore.getState().source).toBe('second = 2\n');
  });
});

describe('a file opened over link code', () => {
  const link = () => linkDoc({ linkSource: 'l', loaded: 'l', files: ['a.csv'], touched: true });
  const openOverLink = async () => {
    useStore.setState(docState('l', link()));
    await openFiles([file('own.py', 'own = 1\n')]);
  };
  /** What the notice says: the file, while the editor holds the document it became. */
  const warned = () => {
    const { overLink } = useOpened.getState();
    return overLink?.doc === useStore.getState().doc ? overLink.name : null;
  };

  it('keeps the reload warning through edits and runs, but not the undo hint', async () => {
    await openOverLink();
    expect([useOpened.getState().name, warned()]).toEqual(['own.py', 'own.py']);
    useStore.setState({ source: 'own = 2\n' });
    useStore.setState((s) => ({ runSeq: s.runSeq + 1 }));
    expect([useOpened.getState().name, warned()]).toEqual([null, 'own.py']);
    expect(useStore.getState().doc).toMatchObject({ kind: 'link', files: ['a.csv'] });
  });

  it('drops the warning when the editor holds another document', async () => {
    await openOverLink();
    useStore.setState(docState('other = 1\n', link()));
    expect(warned()).toBeNull();
    useStore.setState(docState('own = 1\n', ownDoc('autosave', '')));
    expect(warned()).toBeNull();
  });

  it('does not warn for a file opened over the reader’s own code', async () => {
    await openFiles([file('own.py', 'own = 1\n')]);
    expect(useOpened.getState()).toEqual({ name: 'own.py', overLink: null });
  });
});
