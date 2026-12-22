// @vitest-environment jsdom
// svl-17h: a module tag covers nothing, at any step of any fixture: not the count badge, its box's title or
// "?" button, an argument card or another card. jsdom has no layout, so the boxes are read from what is
// drawn (tag, badge, button) and from the plan (cards); title widths are estimated from the monospace fonts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph } from '@machines/log';
import type { EventLog } from '@machines/log';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CARD_PAD, mountTwoPane } from './twopane';
import type { Rect, TwoPaneController } from './twopane';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'fixtures', 'logs');
const names = readdirSync(ROOT)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -5))
  .sort();

let host: HTMLElement;
let tp: TwoPaneController | undefined;
// `setStep` catches a layout that throws and shows a row of cards: here that must fail the test
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error');
});
afterEach(() => {
  tp?.destroy();
  host?.remove();
  tp = undefined;
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

const num = (e: Element, a: string): number => Number(e.getAttribute(a));
const rectOf = (e: Element): Rect => ({
  x: num(e, 'x'),
  y: num(e, 'y'),
  w: num(e, 'width'),
  h: num(e, 'height'),
});
const meet = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** A centred line of bold monospace text, from its x-height up to its baseline. */
const textRect = (e: Element, char: number): Rect => {
  const w = (e.textContent ?? '').length * char;
  return { x: num(e, 'x') - w / 2, y: num(e, 'y') - 9, w, h: 9 };
};

/** What a tag must stay clear of inside its own card. */
function own(g: Element): [string, Rect][] {
  const out: [string, Rect][] = [];
  const badge = g.querySelector(':scope > .md-badge:not(.md-hidden) .md-badge-bg');
  if (badge) out.push(['badge', rectOf(badge)]);
  const help = g.querySelector(':scope > .md-docs-btn circle');
  if (help) {
    const r = num(help, 'r');
    out.push(['? button', { x: num(help, 'cx') - r, y: num(help, 'cy') - r, w: 2 * r, h: 2 * r }]);
  }
  const title = g.querySelector(':scope > .md-name, :scope > .md-pill-text');
  if (title) out.push(['title', textRect(title, 7.8)]);
  return out;
}

test.each(names)(
  '%s: no tag covers anything, at any step',
  async (name) => {
    const log = JSON.parse(readFileSync(join(ROOT, `${name}.json`), 'utf8')) as EventLog;
    const model = buildGraph(log, { expanded: new Set() });
    host = document.createElement('div');
    document.body.append(host);
    tp = await mountTwoPane(host, model, log, {
      measure: (t) => t.length * 7,
      onOpenDocs: () => {},
    });
    const bad = new Set<string>();
    for (let step = 1; step <= model.steps.length; step++) {
      tp.setStep(step);
      const plan = tp.plan as
        (NonNullable<TwoPaneController['plan']> & { valuesAll?: Rect[] }) | null;
      const blocks: Rect[] = plan?.valuesAll ?? (plan?.values ? [plan.values] : []);
      for (const card of host.querySelectorAll<HTMLElement>('.md-card')) {
        if (card.hidden || card.closest('[hidden]')) continue;
        const onStage = card.classList.contains('md-on-stage');
        // a stage card's place; a shelf card is its own frame (the shelf flows)
        const at = onStage
          ? { x: parseFloat(card.style.left), y: parseFloat(card.style.top) }
          : { x: 0, y: 0 };
        for (const tag of card.querySelectorAll('.md-mod-tag')) {
          const g = tag.parentElement!;
          if (g.classList.contains('md-hidden')) continue;
          const t = rectOf(tag.querySelector('rect')!);
          const hit = (what: string): void =>
            void bad.add(
              `step ${step}: ${tag.textContent} on ${g.getAttribute('data-node')} ${what}`,
            );
          for (const [what, r] of own(g)) if (meet(t, r)) hit(what);
          if (t.x < 0 || t.y < 0 || t.x + t.w > parseFloat(card.style.width))
            hit('leaves its card');
          if (!onStage || !plan) continue;
          const abs = { ...t, x: t.x + at.x, y: t.y + at.y };
          for (const b of blocks) if (meet(abs, b)) hit('argument card');
          for (const other of host.querySelectorAll<HTMLElement>('.md-stage-canvas > .md-card')) {
            if (other === card || other.hidden) continue;
            const box = {
              x: parseFloat(other.style.left) + CARD_PAD.l,
              y: parseFloat(other.style.top) + CARD_PAD.t,
              w: parseFloat(other.style.width) - CARD_PAD.l - CARD_PAD.r,
              h: parseFloat(other.style.height) - CARD_PAD.t - CARD_PAD.b,
            };
            if (meet(abs, box)) hit(`card ${other.dataset.card}`);
          }
        }
      }
    }
    expect([...bad]).toEqual([]);
  },
  120_000,
);
