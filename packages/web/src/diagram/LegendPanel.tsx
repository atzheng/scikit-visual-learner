import { createLegendList, createModuleLegend, type LEGEND_ITEMS } from '@machines/render';
import { useCallback, useEffect, useRef, useState } from 'react';

const LEGEND_KEY = 'machines.legendOpen';
function readLegendOpen(): boolean {
  try {
    return globalThis.localStorage?.getItem(LEGEND_KEY) === '1';
  } catch {
    return false;
  }
}
function writeLegendOpen(open: boolean): void {
  try {
    globalThis.localStorage?.setItem(LEGEND_KEY, open ? '1' : '0');
  } catch {
    // storage denied: the legend just starts closed next time
  }
}

/** Whether the legend is open (remembered between visits) and how to change that. */
export function useLegendOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(readLegendOpen);
  const set = useCallback((next: boolean): void => {
    writeLegendOpen(next);
    setOpen(next);
  }, []);
  return [open, set];
}

/** The legend list, built by the renderer package and kept in the DOM while open. */
export function LegendPanel({
  items,
  modules,
}: {
  items?: typeof LEGEND_ITEMS;
  /** svl-17h: the module tags of the run, shown in one row under the list. */
  modules?: readonly string[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const list = createLegendList(document, items);
    host.append(list);
    if (modules?.length) list.prepend(createModuleLegend(document, modules));
    return () => list.remove();
  }, [items, modules]);
  return (
    <div
      ref={ref}
      className="md-legend diagram-legend"
      id="diagram-legend"
      // it scrolls and has nothing to focus inside
      tabIndex={0}
      role="group"
      aria-label="Legend"
    />
  );
}
