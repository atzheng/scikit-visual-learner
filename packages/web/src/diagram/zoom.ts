/**
 * The two-pane diagram's zoom (svl-qad): the level the student chooses, the input that changes it and the scroll
 * that keeps a place in view. Pure. A zoom scales the drawing; it never changes what the planner is given.
 */
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 3;
/** Where the buttons and keys stop. */
export const ZOOM_LEVELS = [MIN_ZOOM, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, MAX_ZOOM];

export type ZoomKey = 'in' | 'out' | 'fit';

export const clampZoom = (k: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));

/** The next level above (`dir` 1) or below (-1) `k`, which may be a fitted zoom between two levels. */
export function stepZoom(k: number, dir: 1 | -1): number {
  const next =
    dir > 0
      ? ZOOM_LEVELS.find((l) => l > k + 0.005)
      : [...ZOOM_LEVELS].reverse().find((l) => l < k - 0.005);
  return next ?? clampZoom(k);
}

/**
 * The zoom after a ctrl/cmd + wheel event (a trackpad pinch arrives as one). A pinch sends small deltas, a
 * mouse wheel large ones: one event changes the zoom by 28% at most.
 */
export function wheelZoom(k: number, deltaY: number, deltaMode = 0): number {
  const d = Math.max(-25, Math.min(25, deltaY * (deltaMode === 1 ? 16 : 1)));
  return clampZoom(k * Math.exp(-d * 0.01));
}

/** The zoom key pressed. With ctrl, cmd or alt the key is the browser's own (page zoom), never ours. */
export function zoomKey(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}): ZoomKey | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === '+' || e.key === '=') return 'in';
  if (e.key === '-') return 'out';
  return e.key === '0' ? 'fit' : null;
}

/**
 * The scroll offset along one axis that shows `[from, to]` (content coordinates) in a pane `view` long, whose
 * first `lead` px are covered (the sticky summary): unchanged when it is shown; else its end comes to the pane's
 * end, or, when it is longer than the pane, its start to the pane's start.
 */
export function reveal(
  scroll: number,
  view: number,
  from: number,
  to: number,
  lead = 0,
  margin = 12,
): number {
  if (from >= scroll + lead && to <= scroll + view) return scroll;
  return Math.max(0, Math.min(to - view + margin, from - lead - margin));
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** The box around the rectangles; null for none. */
export function bounds(rects: readonly Box[]): Box | null {
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x,
    y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}
