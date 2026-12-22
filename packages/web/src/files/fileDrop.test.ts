import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CUE_TIMEOUT_MS, installFileDrop } from './fileDrop';

const file = { name: 'a.py' } as File;

function setup() {
  const win = new EventTarget();
  const open = vi.fn();
  let shown = false;
  const uninstall = installFileDrop(win, { open, cue: (on) => (shown = on) });
  const send = (type: string, props: object = {}) => {
    const e = Object.assign(new Event(type, { cancelable: true }), props);
    win.dispatchEvent(e);
    return e;
  };
  const drag = (type: string, types = ['Files'], props: object = {}) =>
    send(type, { dataTransfer: { types, files: [file] }, relatedTarget: null, ...props });
  return { win, open, send, drag, uninstall, shown: () => shown };
}

describe('file drops on the page', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('takes a file drop, opens it once and clears the cue', () => {
    const t = setup();
    expect(t.drag('dragover').defaultPrevented).toBe(true);
    expect(t.shown()).toBe(true);
    expect(t.drag('drop').defaultPrevented).toBe(true);
    expect(t.open.mock.calls).toEqual([[[file]]]);
    expect(t.shown()).toBe(false);
  });

  it('leaves drags without files alone', () => {
    const t = setup();
    for (const type of ['dragenter', 'dragover', 'drop']) {
      expect(t.drag(type, ['text/plain', 'text/uri-list']).defaultPrevented).toBe(false);
    }
    expect(t.open).not.toHaveBeenCalled();
    expect(t.shown()).toBe(false);
  });

  it('keeps the cue across child elements and clears it when the drag leaves or stops', () => {
    const t = setup();
    t.drag('dragenter');
    t.drag('dragleave', ['Files'], { relatedTarget: {} });
    expect(t.shown()).toBe(true);
    t.drag('dragleave');
    expect(t.shown()).toBe(false);
    t.drag('dragover');
    t.send('keydown', { key: 'Escape' });
    expect(t.shown()).toBe(false);
    t.drag('dragover');
    vi.advanceTimersByTime(CUE_TIMEOUT_MS);
    expect(t.shown()).toBe(false);
  });

  it('ignores an image dragged from the page itself, except over the editor', () => {
    const t = setup();
    t.send('dragstart');
    expect(t.drag('dragover').defaultPrevented).toBe(false);
    expect(t.drag('drop').defaultPrevented).toBe(false);
    expect(t.open).not.toHaveBeenCalled();
    expect(t.shown()).toBe(false);
    t.send('dragend');
    expect(t.drag('dragover').defaultPrevented).toBe(true);
  });

  it('removes its listeners', () => {
    const t = setup();
    t.uninstall();
    expect(t.drag('drop').defaultPrevented).toBe(false);
  });
});
