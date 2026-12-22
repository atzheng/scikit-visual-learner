import { STARTER_EXAMPLE } from '../course';
import { useStore } from '../store';
import { docState, ownDoc } from './doc';
import { useAutosaveNotice } from './notice';
import { chooseInitial, createAutosaver, getLocalStorage, readAutosave } from './autosave';
import { loadLinkWork, refreshList, saveLink, setFlush } from './linkWork';

/**
 * Restores the autosaved code (a share link is opened over it later) and starts saving edits.
 * Call once at startup, before the first render.
 */
export function initPersistence(): void {
  const kv = getLocalStorage();
  const initial = chooseInitial({
    autosave: readAutosave(kv),
    starter: STARTER_EXAMPLE,
  });
  useStore.setState(docState(initial.source, ownDoc(initial.origin, initial.source)));
  const saver = createAutosaver({
    kv,
    state: () => useStore.getState(),
    saveLink,
    starter: STARTER_EXAMPLE,
    onFail: () => useAutosaveNotice.setState({ failed: true }),
  });
  setFlush(() => saver.flush());
  loadLinkWork();
  window.addEventListener('storage', refreshList); // another tab saved
  useStore.subscribe((s, prev) => {
    const moved = s.doc !== prev.doc;
    if (moved || s.source !== prev.source || s.origin !== prev.origin) saver.schedule();
    if (moved) refreshList();
  });
  window.addEventListener('pagehide', () => saver.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saver.flush();
  });
}
