import { withChipBoxes, type DocTarget } from '@machines/log';
import type { MethodDocTarget } from '@machines/render';
import { useCallback, useMemo, useRef, useState } from 'react';
import { DocsPanel } from '../docs/DocsPanel';
import { docRequest } from '../docs/model';
import { returnFocus } from './focus';
import { useStore } from '../store';

/**
 * The 'View' switch between the two-pane view and the full diagram. Not mounted: it is hidden from
 * students (svl-71s) and kept with the full diagram.
 */
export function ViewToggle() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const switchTo = (v: 'two' | 'full') => {
    setView(v);
    // the other view mounts its own toggle: keep keyboard focus on the same button
    setTimeout(() => document.querySelector<HTMLElement>(`.view-toggle .view-${v}`)?.focus(), 0);
  };
  return (
    <div className="view-toggle" role="group" aria-label="View">
      <button
        type="button"
        className="view-two"
        aria-pressed={view === 'two'}
        onClick={() => switchTo('two')}
        title="Show the objects on a shelf and the current line on a stage"
      >
        Shelf and stage
      </button>
      <button
        type="button"
        className="view-full"
        aria-pressed={view === 'full'}
        onClick={() => switchTo('full')}
        title="Show the whole run as one diagram"
      >
        Full diagram
      </button>
    </div>
  );
}

/** The docs "?" panel: `openDocs` goes to a renderer, `docsPanel` is drawn next to the diagram. */
export function useDocs() {
  const folded = useStore((s) => s.model);
  const log = useStore((s) => s.log);
  const openChips = useStore((s) => s.openChips);
  // the docs of a temporary's card look its box up too (svl-44t)
  const model = useMemo(
    () => (folded && log ? withChipBoxes(folded, log, openChips) : folded),
    [folded, log, openChips],
  );
  const step = useStore((s) => s.step);
  const [docs, setDocs] = useState<{ target: DocTarget; nodeId: string } | null>(null);
  const docsOpener = useRef<Element | null>(null);
  const docsNode = useRef('');
  const closeDocs = useCallback(() => {
    setDocs(null);
    const o = docsOpener.current;
    docsOpener.current = null;
    returnFocus(o, docsNode.current);
  }, []);
  const openDocs = useCallback((t: MethodDocTarget, nodeId: string) => {
    docsOpener.current ??= document.activeElement;
    docsNode.current = nodeId;
    const { runSource, log } = useStore.getState();
    setDocs({ target: docRequest(t, runSource, log), nodeId });
  }, []);
  const docsPanel = docs ? (
    <DocsPanel
      target={docs.target}
      nodeId={docs.nodeId}
      model={model}
      log={log}
      step={step}
      onClose={closeDocs}
    />
  ) : null;
  return { openDocs, docsPanel };
}
