/** Limits of the code/diagram divider (pure). `cols` is the code column's share in percent. */

export const SPLITTER_PX = 6;
const CODE_MIN_PX = 360;
/** The stage's own minimum width (diagram.css). */
const DIAGRAM_MIN_PX = 280;

/** The range of `cols` for a panes area `width` px wide (0: not measured yet). */
export function colRange(width: number): { min: number; max: number } {
  const free = width - SPLITTER_PX;
  if (free <= 0) return { min: 20, max: 80 };
  // below 720 px the code column gets half rather than starving the diagram
  const min = Math.max(20, (Math.min(CODE_MIN_PX, free / 2) / free) * 100);
  const max = Math.max(min, Math.min(80, ((free - DIAGRAM_MIN_PX) / free) * 100));
  return { min, max };
}

export const clampTo = (v: number, r: { min: number; max: number }): number =>
  Math.min(r.max, Math.max(r.min, v));
