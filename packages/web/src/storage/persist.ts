import { STARTER_EXAMPLE } from '../course';
import { setBaseline, useShare } from '../share/shareState';
import { useStore } from '../store';
import { useAutosaveNotice } from './notice';
import { chooseInitial, createAutosaver, getLocalStorage, readAutosave } from './autosave';
import { loadLinkWork, noteSaved, refreshSlots, setFlush, useLinkWork } from './linkWork';

/**
 * Restores the autosaved code (unless the URL carries a share link) and starts saving edits.
 * Call once at startup, before the first render.
 */
export function initPersistence(): void {
  const kv = getLocalStorage();
  const initial = chooseInitial({
    hash: location.hash,
    autosave: readAutosave(kv),
    starter: STARTER_EXAMPLE,
  });
  useStore.setState({ source: initial.source, origin: initial.origin });
  setBaseline(initial.source);
  const saver = createAutosaver({
    kv,
    state: () => {
      const { origin, source } = useStore.getState();
      return {
        origin,
        source,
        linkSource: useShare.getState().linkSource,
        mine: useLinkWork.getState().mine,
        files: useLinkWork.getState().files,
      };
    },
    onSaveLink: noteSaved,
    starter: STARTER_EXAMPLE,
    onFail: () => useAutosaveNotice.setState({ failed: true }),
  });
  setFlush(() => saver.flush());
  loadLinkWork();
  window.addEventListener('storage', refreshSlots); // another tab saved
  useStore.subscribe((s, prev) => {
    if (s.source !== prev.source || s.origin !== prev.origin) saver.schedule();
  });
  window.addEventListener('pagehide', () => saver.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saver.flush();
  });
}
