/** The buttons and the wheel and pinch listeners of the two-pane diagram's zoom (svl-qad). */
import { useEffect, useRef, type RefObject } from 'react';
import { clampZoom, MAX_ZOOM, MIN_ZOOM, wheelZoom } from './zoom';

/** A point in client coordinates. */
export interface Aim {
  x: number;
  y: number;
}

/**
 * Ctrl/cmd + wheel (which is also how Chrome and Firefox report a trackpad pinch) and Safari's gesture events,
 * over `hostRef` only: there they zoom the diagram and not the page. A plain wheel scrolls as always.
 */
export function useZoomGestures(
  hostRef: RefObject<HTMLElement | null>,
  level: () => number,
  zoomTo: (k: number, at: Aim) => void,
): void {
  const latest = useRef({ level, zoomTo });
  latest.current = { level, zoomTo };
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const k = latest.current.level();
      const next = wheelZoom(k, e.deltaY, e.deltaMode);
      if (next !== k) latest.current.zoomTo(next, { x: e.clientX, y: e.clientY });
    };
    let start = 1;
    const onGesture = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === 'gesturestart') start = latest.current.level();
      else latest.current.zoomTo(clampZoom(start * g.scale), { x: g.clientX, y: g.clientY });
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('gesturestart', onGesture);
    host.addEventListener('gesturechange', onGesture);
    return () => {
      host.removeEventListener('wheel', onWheel);
      host.removeEventListener('gesturestart', onGesture);
      host.removeEventListener('gesturechange', onGesture);
    };
  }, [hostRef]);
}

/**
 * Zoom out, the level, zoom in, Fit. A button at its limit is `aria-disabled`, not `disabled`, so it keeps the
 * focus. The level is plain text, read on demand; `said` is the polite announcement after a button or key.
 */
export function ZoomControls({
  level,
  said,
  ready,
  onOut,
  onIn,
  onFit,
}: {
  level: number;
  said: { n: number; text: string };
  ready: boolean;
  onOut(): void;
  onIn(): void;
  onFit(): void;
}) {
  const out = !ready || level <= MIN_ZOOM + 0.001;
  const into = !ready || level >= MAX_ZOOM - 0.001;
  return (
    <div className="zoom-controls" role="group" aria-label="Zoom">
      <button
        type="button"
        onClick={out ? undefined : onOut}
        aria-disabled={out}
        aria-label="Zoom out"
        aria-keyshortcuts="-"
        title="Zoom out (- while the diagram has the keyboard)"
      >
        −
      </button>
      <span className="zoom-level" data-testid="zoom-level">
        <span className="visually-hidden">Zoom level </span>
        {Math.round(level * 100)}%
      </span>
      <button
        type="button"
        onClick={into ? undefined : onIn}
        aria-disabled={into}
        aria-label="Zoom in"
        aria-keyshortcuts="Plus"
        title="Zoom in (+ while the diagram has the keyboard)"
      >
        +
      </button>
      <button
        type="button"
        onClick={ready ? onFit : undefined}
        aria-disabled={!ready}
        aria-keyshortcuts="0"
        title="Fit the diagram to the pane (0 while the diagram has the keyboard)"
      >
        Fit
      </button>
      <span className="visually-hidden" role="status">
        {/* a new node at every press: the same words are read again */}
        <span key={said.n}>{said.text}</span>
      </span>
    </div>
  );
}
