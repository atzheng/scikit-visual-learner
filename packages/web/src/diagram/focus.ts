/**
 * Focus after a side panel (attributes, docs) closes: back where it came from, else that box's card. The card may
 * not exist at the step shown (svl-wh1): then the current call's card, else any card, else the diagram pane,
 * never `<body>`.
 */
export function returnFocus(opener: Element | null, node: string): void {
  const card = '.md-card:not([hidden])';
  const places = [
    () => (opener === document.body ? null : opener),
    () => document.querySelector(`${card} g.md-node[data-node="${CSS.escape(node)}"]`),
    // a temporary shown as a card (svl-44t)
    () => document.querySelector(`.md-chipcard g.md-node[data-node="${CSS.escape(node)}"]`),
    () => document.querySelector(`${card} g.md-node[aria-current="step"]`),
    () => document.querySelector(`.diagram-pane ${card} [tabindex="0"]`),
  ];
  for (const find of places) {
    const el = find();
    // a box that is not shown refuses focus
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
    if (!el.isConnected || el.closest('[hidden], .md-hidden')) continue;
    el.focus();
    if (document.activeElement === el) return;
  }
  const pane = document.querySelector<HTMLElement>('.diagram-pane');
  if (!pane) return;
  // focusable only while it holds focus: a click in the pane must not focus it
  pane.tabIndex = -1;
  pane.addEventListener('blur', () => pane.removeAttribute('tabindex'), { once: true });
  pane.focus();
}
