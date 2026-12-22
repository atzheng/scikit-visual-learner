/**
 * `pnpm e2e`: the M3 exit check. Drives system Chrome (playwright-core) against `vite preview` of the built
 * site (run `pnpm build` first). Everything is served from 127.0.0.1 on an OS-assigned port; nothing
 * touches the network.
 *
 *   pnpm e2e                 all checks
 *   pnpm e2e --only share    only checks whose name contains "share"
 *
 * Screenshots go to a temp directory that is always kept; its path is printed at the start and the end.
 * Ctrl-C stops the preview server and the browser before exiting.
 *
 * The checks use roles, aria-labels, data- attributes and relative "N of M" step counts rather than
 * exact step counts or pixel positions, so UI beads that add steps or restyle should leave them alone.
 * Failures do not stop the run: every check reports, then the exit code says whether any failed.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import {
  CHROME,
  ROOT,
  cleanupOnSignal,
  freePort,
  startPreview,
  stopPreview,
  waitReady,
} from '../../../scripts/lib/browser';

const SHOTS = mkdtempSync(path.join(os.tmpdir(), 'machines-e2e-'));
const ONLY = process.argv.includes('--only')
  ? process.argv[process.argv.indexOf('--only') + 1]
  : undefined;
const VIEWPORT = { width: 1440, height: 900 };
const LONG = 120_000;

const program = (name: string): string =>
  readFileSync(path.join(ROOT, 'fixtures/programs', name), 'utf8');

class Failure extends Error {}
function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Failure(what);
}

const results: { name: string; ok: boolean; note: string }[] = [];
async function step(name: string, f: () => Promise<void>): Promise<void> {
  // (the first check opens the page the others use, so it always runs)
  if (ONLY && !name.includes(ONLY) && !name.startsWith('load')) return;
  const t0 = Date.now();
  try {
    await f();
    results.push({ name, ok: true, note: `${((Date.now() - t0) / 1000).toFixed(1)} s` });
  } catch (e) {
    const note = (e instanceof Error ? e.message : String(e)).split('\n').slice(0, 8).join(' | ');
    results.push({ name, ok: false, note });
  }
  const r = results[results.length - 1]!;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.note})`);
}

// ---- page helpers ----------------------------------------------------------------------------------

type Store = {
  getState(): {
    setSource(s: string): void;
    runtime: { state: string };
    running: boolean;
    log: { status: string } | null;
  };
};

let sawLoading = false;

async function open(ctx: BrowserContext, base: string, hash = ''): Promise<Page> {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  [pageerror] ${e.message}`));
  const firstLoad = !sawLoading;
  sawLoading = true;
  // The first load is held back 1.5 s so the big loading indicator can be seen deterministically.
  if (firstLoad) {
    let delayed = false;
    await page.route(/pyodide\.asm\.wasm/, async (route) => {
      if (!delayed) {
        delayed = true;
        await new Promise((r) => setTimeout(r, 1500));
      }
      await route.continue();
    });
  }
  await page.goto(`${base}/?debug${hash}`);
  if (firstLoad) {
    await page.getByTestId('loading').waitFor({ state: 'visible', timeout: 15000 });
  }
  await waitReady(page, LONG);
  await page.getByTestId('loading').waitFor({ state: 'hidden', timeout: 5000 });
  return page;
}

async function setSource(page: Page, source: string): Promise<void> {
  await page.evaluate(
    (s) => (window as unknown as { __machines: Store }).__machines.getState().setSource(s),
    source,
  );
  // the editor follows the store
  const first = source.split('\n')[0] ?? '';
  await page.waitForFunction(
    (t) => document.querySelector('.cm-content')?.textContent?.includes(t) ?? false,
    first,
  );
}

const runButton = (page: Page) => page.getByRole('button', { name: 'Run', exact: true });
const stopButton = (page: Page) => page.getByRole('button', { name: 'Stop', exact: true });

/** Clicks Run and waits until the run is over and the runtime is ready again. */
async function runAndWait(page: Page): Promise<void> {
  await runButton(page).click();
  await page.waitForFunction(
    () => {
      const s = (window as unknown as { __machines: Store }).__machines.getState();
      return (
        !s.running && s.log !== null && s.log.status !== 'running' && s.runtime.state === 'ready'
      );
    },
    undefined,
    { timeout: LONG, polling: 50 },
  );
}

/** Overall step N of M, from the data attributes of the timeline's step label. */
async function stepCount(page: Page): Promise<{ n: number; m: number }> {
  const l = page.locator('output.step-label');
  const n = Number(await l.getAttribute('data-step'));
  const m = Number(await l.getAttribute('data-total'));
  check(Number.isFinite(n) && Number.isFinite(m), 'step label has no data-step / data-total');
  return { n, m };
}

const currentEvent = (page: Page) => page.getByTestId('current-event').textContent();
const slider = (page: Page) => page.getByRole('slider', { name: 'Step' });

async function gotoStep(page: Page, target: number): Promise<void> {
  const s = slider(page);
  await s.focus();
  for (let guard = 0; guard < 500; guard++) {
    const { n } = await stepCount(page);
    if (n === target) return;
    await page.keyboard.press(n < target ? 'ArrowRight' : 'ArrowLeft');
  }
  throw new Failure(`could not reach step ${target}`);
}

/** Visible boxes: nodes that are not hidden. */
const visibleNodes = (page: Page) => page.locator('g.md-node[data-node]:not(.md-hidden)');

/** Waits until the diagram stops moving (the cards move to the stage). */
async function settle(page: Page, timeout = 5000): Promise<void> {
  // (a script string: tsx's name helpers do not exist in the page)
  await page.evaluate(`new Promise((resolve) => {
    // every card's place
    const key = () =>
      [...document.querySelectorAll('.md-card')]
        .map((c) => JSON.stringify(c.getBoundingClientRect()))
        .join('');
    const t0 = performance.now();
    let last = key();
    let since = t0;
    const tick = () => {
      const now = performance.now();
      const k = key();
      if (k !== last) { last = k; since = now; }
      if (now - since >= 300 || now - t0 >= ${timeout}) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })`);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function shotBothThemes(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // the theme is applied by CSS variables: wait until the page's colour scheme query agrees
    await page.waitForFunction(
      (dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark,
      scheme === 'dark',
    );
    await settle(page);
    await shot(page, `${name}-${scheme}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Runs, then steps to the last step: a run starts at step 1, and output and errors show at their own step. */
async function runToEnd(page: Page): Promise<void> {
  await runAndWait(page);
  await gotoStep(page, (await stepCount(page)).m);
}

/** A point on a wire path in page coordinates (the middle of the path). */
async function pointOnEdge(
  page: Page,
  edgeIndex: number,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate((k) => {
    const paths = [
      ...document.querySelectorAll<SVGPathElement>('g.md-edge[data-edge]:not(.md-hidden) path'),
    ];
    const p = paths[k];
    if (!p) return null;
    const pt = p.getPointAtLength(p.getTotalLength() / 2);
    const m = p.getScreenCTM();
    if (!m) return null;
    const x = m.a * pt.x + m.c * pt.y + m.e;
    const y = m.b * pt.x + m.d * pt.y + m.f;
    // only a point where the wire is on top and in view (not under a box, the panel or off-screen)
    const top = document.elementFromPoint(x, y);
    // the stage's wires take no pointer events: they only need to be in view and clear of every card
    return top && !top.closest('.md-card') && top.closest('.md-stage') ? { x, y } : null;
  }, edgeIndex);
}

/** The attribute panel opens by itself at a call step and covers the right of the pane: close it when present. */
async function closeAttributes(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close attributes panel' });
  // it appears a moment after the step (not at every step): wait briefly, then close it if it came
  await close.waitFor({ timeout: 1500 }).catch(() => undefined);
  if (await close.count()) {
    await close.click();
    await page
      .getByRole('complementary', { name: /^Attributes of/ })
      .waitFor({ state: 'detached' });
  }
}

/** The core checks (run, step, hover/pin a wire, the fit step, attributes, docs) of the two-pane view. */
async function core(page: Page): Promise<void> {
  await page.getByTestId('twopane').waitFor({ timeout: 10_000 });
  await step(`run notebook.py: diagram boxes appear`, async () => {
    await runAndWait(page);
    // the layout is asynchronous: it can land a moment after the run ends
    await page
      .locator('g.md-node[data-node]:not(.md-hidden)')
      .first()
      .waitFor({ state: 'attached', timeout: 15_000 })
      .catch(() => undefined);
    check((await page.locator('g.md-node[data-node]').count()) > 0, 'no boxes in the diagram');
    const { n, m } = await stepCount(page);
    check(m > 0, 'no steps');
    check(n === 1, `expected to start at step 1 after a run, got ${n} of ${m}`);
    // the timeline heads the left column, above the editor
    const tl = await page.locator('.timeline').boundingBox();
    const ed = await page.locator('#pane-editor').boundingBox();
    check(tl && ed && tl.y + tl.height <= ed.y + 1, 'the timeline is not above the editor');
    await slider(page).focus();
    await page.keyboard.press('ArrowRight');
    check((await stepCount(page)).n === 2, '→ after a run did not go to step 2');
    await gotoStep(page, m);
    check((await visibleNodes(page).count()) > 0, 'no visible boxes at the last step');
    await page
      .locator('g.md-node[data-kind="instance"]')
      .first()
      .waitFor({ state: 'attached', timeout: 15_000 })
      .catch(() => undefined);
    check(
      (await page.locator('g.md-node[data-kind="instance"]').count()) > 0,
      'no instance box (LinearRegression)',
    );
    await shotBothThemes(page, `02-notebook-end`);
  });

  await step(`step through every event with the arrow key`, async () => {
    await gotoStep(page, 0);
    check((await currentEvent(page))?.includes('Before'), 'step 0 is not "Before the first step"');
    check((await page.locator('.cm-site-highlight').count()) === 0, 'editor span shown at step 0');
    const { m } = await stepCount(page);
    const events = new Set<string>();
    const boxes = new Set<string>();
    const spans = new Set<string>();
    let prevEvent = await currentEvent(page);
    let withBox = 0;
    let same = 0;
    for (let k = 1; k <= m; k++) {
      await page.keyboard.press('ArrowRight');
      check((await stepCount(page)).n === k, `after → the step is not ${k} of ${m}`);
      const ev = (await currentEvent(page)) ?? '';
      if (ev === prevEvent) same++; // two steps can share a label (the same call site twice)
      prevEvent = ev;
      events.add(ev);
      // a step may have no current box (an import, say): count first, so nothing waits for one
      const cur = page.locator('g[aria-current="step"]');
      const box = (await cur.count()) > 0 ? await cur.first().getAttribute('data-node') : null;
      if (box) {
        withBox++;
        boxes.add(box);
      }
      const span = await page.locator('.cm-site-highlight').first().textContent();
      if (span) spans.add(span);
      else check(!box, `step ${k} has a current box but no editor span`);
    }
    check(
      events.size > 2 && same < m / 2,
      `the current event barely changed (${events.size} of ${m})`,
    );
    check(withBox > 0 && boxes.size > 1, `current box did not move (${boxes.size} distinct)`);
    check(spans.size > 1, `editor span did not move (${spans.size} distinct)`);
    await shot(page, `03-stepped-to-end-light`);
  });

  await step(`hover a wire and see a preview`, async () => {
    await gotoStep(page, (await stepCount(page)).m);
    await closeAttributes(page);
    const total = await page.locator('g.md-edge[data-edge]:not(.md-hidden) path').count();
    check(total > 0, 'no visible wires');
    await settle(page);
    let shown = false;
    for (let k = 0; k < total && !shown; k++) {
      const pt = await pointOnEdge(page, k);
      if (!pt) continue;
      await page.mouse.move(pt.x - 40, pt.y - 40);
      await page.mouse.move(pt.x, pt.y, { steps: 4 });
      shown = await page
        .locator('.pv-popover')
        .first()
        .waitFor({ timeout: 800 })
        .then(
          () => true,
          () => false,
        );
      if (shown) {
        await shot(page, `04-wire-preview-light`);
        // Click pins it; Escape unpins.
        await page.mouse.click(pt.x, pt.y);
        await page.locator('.pv-popover.pinned').waitFor({ timeout: 2000 });
        await page.keyboard.press('Escape');
        await page.locator('.pv-popover.pinned').waitFor({ state: 'detached', timeout: 2000 });
      } else {
        await page.mouse.move(2, 2);
      }
    }
    check(shown, `no preview on any of ${total} wires`);
  });

  await step(`the step summary at the fit step mentions coef_ (aria-live)`, async () => {
    const { m } = await stepCount(page);
    const summary = page.getByTestId('step-summary');
    const live = page.getByTestId('step-summary-live');
    check((await live.getAttribute('aria-live')) === 'polite', 'summary is not aria-live');
    let fit = -1;
    for (let k = 1; k <= m && fit < 0; k++) {
      await gotoStep(page, k);
      if (/\bmodel\.fit\(/.test((await currentEvent(page)) ?? '')) fit = k;
    }
    check(fit > 0, 'no .fit step');
    const text = (await summary.textContent()) ?? '';
    check(/coef_/.test(text), `fit summary lacks coef_: ${text}`);
    check(/model\.fit/.test(text), `fit summary lacks the call: ${text}`);
    check(
      (await summary.locator('code', { hasText: 'coef_' }).count()) > 0,
      'names are not code elements',
    );
    await page.waitForFunction(
      () =>
        /coef_/.test(
          document.querySelector('[data-testid="step-summary-live"]')?.textContent ?? '',
        ),
      undefined,
      { timeout: 3000 },
    ); // the announcement follows after the debounce
    await gotoStep(page, 0);
    check(/Before the program runs/.test((await summary.textContent()) ?? ''), 'step 0 summary');
  });

  await step(`click the LinearRegression box at the fit step: coef_ changed`, async () => {
    const { m } = await stepCount(page);
    let fit = -1;
    for (let k = 1; k <= m && fit < 0; k++) {
      await gotoStep(page, k);
      if (/\bmodel\.fit\(/.test((await currentEvent(page)) ?? '')) fit = k;
    }
    check(fit > 0, 'no .fit step');
    await settle(page); // the cards move after a step; a click while they move misses
    const id = await page
      .locator('g.md-node[data-kind="instance"]:not(.md-hidden)')
      .filter({ hasText: 'LinearRegression' })
      .first()
      .getAttribute('data-node');
    check(id, 'no visible LinearRegression box');
    // The instance's frame is drawn in a background layer, so the group's own centre is covered by
    // that layer's rect (same data-node) and by the calls inside: click the frame itself.
    const frame = page.locator(`rect.md-inst-box[data-node="${id}"]`);
    await frame.scrollIntoViewIfNeeded();
    const bb = await frame.boundingBox();
    check(bb, 'the LinearRegression frame has no box');
    // (the card holds its method boxes and a "more methods" button at the bottom: click its title)
    await page.mouse.click(bb.x + bb.width / 2, bb.y + 14);
    const panel = page.getByRole('complementary', { name: /^Attributes of/ });
    await panel.waitFor({ timeout: 5000 });
    const row = panel.locator('tr.changed', { hasText: 'coef_' });
    check((await row.count()) > 0, 'coef_ is not marked as changed at the fit step');
    check(/changed/i.test((await row.first().textContent()) ?? ''), 'changed row has no text flag');
    await shot(page, `05-attributes-light`);
    await panel.getByRole('button', { name: 'Close attributes panel' }).click();
  });

  await step(`the docs question mark opens the documentation`, async () => {
    const { m } = await stepCount(page);
    await gotoStep(page, m);
    await closeAttributes(page);
    await settle(page);
    // a row that is on screen, so the mouse can reach it
    const rows = page.locator(
      'g.md-node[data-kind="instance"]:not(.md-hidden) g[data-doc-attr]:not(.md-hidden)',
    );
    const vp = page.viewportSize();
    let row = rows.first();
    for (let i = 0; i < (await rows.count()); i++) {
      const b = await rows.nth(i).boundingBox();
      const inside =
        b && vp && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width && b.y + b.height <= vp.height;
      if (inside) {
        row = rows.nth(i);
        break;
      }
    }
    // the question mark shows on hover only (svl-bc0): hidden at rest, visible on hover
    const q = row.locator('[data-docs-row-btn]');
    check(
      (await q.evaluate((e) => getComputedStyle(e).opacity)) === '0',
      'the row question mark is visible at rest',
    );
    await shot(page, `10-docs-rest`);
    // move the mouse over the row (locator.hover would scroll the pane and time out here)
    const box = await row.boundingBox();
    if (!box) throw new Error('the row has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(300);
    check(
      (await q.evaluate((e) => getComputedStyle(e).opacity)) === '1',
      'the row question mark is hidden on hover',
    );
    await shot(page, `10-docs-hover`);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(300);
    await shot(page, `10-docs-hover-dark`);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    await shot(page, `10-docs-rest-dark`);
    await page.emulateMedia({ colorScheme: 'light' });
    // the question mark is an aria-hidden glyph inside the row: click it without scrolling the pane
    await row.locator('[data-docs-row-btn]').dispatchEvent('click');
    const docs = page.getByRole('complementary', { name: 'Documentation' });
    await docs.waitFor({ timeout: 5000 });
    await shot(page, `10-docs`);
    await docs.getByRole('button', { name: 'Close documentation' }).click();
    await docs.waitFor({ state: 'detached', timeout: 5000 });
  });
}

// ---- main ------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const port = await freePort();
  const preview = await startPreview(port);
  const base = `http://127.0.0.1:${port}`;
  const browser: Browser = await chromium.launch({ executablePath: CHROME, headless: true });
  cleanupOnSignal(async () => {
    stopPreview(preview);
    await browser.close();
  });
  // Student code and data never leave the browser: any request off the page's own origin is a failure.
  const offOrigin: string[] = [];
  const guard = (c: BrowserContext): void => {
    c.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:'))
        offOrigin.push(u);
    });
  };
  const newContext = async (): Promise<BrowserContext> => {
    const c = await browser.newContext(ctxOptions);
    guard(c);
    return c;
  };
  const ctxOptions = {
    viewport: VIEWPORT,
    colorScheme: 'light' as const,
    permissions: ['clipboard-read', 'clipboard-write'],
  };
  try {
    console.log(`e2e: ${base}, screenshots in ${SHOTS}`);
    const ctx = await newContext();
    let page!: Page;

    await step('load and wait for ready', async () => {
      page = await open(ctx, base);
      await page.getByRole('heading', { name: 'Code Diagrams' }).waitFor();
      check(await runButton(page).isEnabled(), 'Run is not enabled when ready');
      check(
        await page
          .getByRole('status')
          .filter({ hasText: /^ready/ })
          .count(),
        'no "ready" status',
      );
      await shot(page, '01-loaded-light');
    });
    if (!page) throw new Error('page did not load; nothing else can run');

    await core(page);

    await step(
      'two-pane: the panel stays closed until I is pressed on a focused card',
      async () => {
        await gotoStep(page, (await stepCount(page)).m);
        await settle(page);
        const panel = page.getByRole('complementary', { name: /^Attributes of/ });
        await page.waitForTimeout(500);
        check(
          (await panel.count()) === 0,
          'the attribute panel opened by itself in the two-pane view',
        );
        const first = page.locator('.md-stage .md-card:not([hidden]) g.md-node[data-node]').first();
        // by id: opening can move the step, and another card may then come first
        const id = await first.getAttribute('data-node');
        const box = page.locator(`.md-card:not([hidden]) g.md-node[data-node="${id}"]`).first();
        check(
          /(^| )I( |$)/.test((await box.getAttribute('aria-keyshortcuts')) ?? ''),
          'the card does not advertise I in aria-keyshortcuts',
        );
        await box.focus();
        const focused = () => box.evaluate((e) => e === document.activeElement);
        const closers = {
          button: () => panel.getByRole('button', { name: 'Close attributes panel' }).click(),
          Escape: () => page.keyboard.press('Escape'),
        };
        // open, close, open again on the same card and step: by key and by click (svl-agv)
        for (const [how, close] of Object.entries(closers)) {
          for (const open of ['i', 'i', 'click']) {
            // inside the header pill: the box's bounds start at its module tag, above the card (svl-17h)
            if (open === 'click') await box.click({ position: { x: 20, y: 28 } });
            else await page.keyboard.press(open);
            await panel.waitFor({ timeout: 5000 });
            await close();
            await panel.waitFor({ state: 'detached', timeout: 5000 });
            check(await focused(), `closing by ${how} after ${open} did not focus the card`);
          }
        }
      },
    );

    await step(
      'docs follow-ups: focus after closing attributes, docs after a restart',
      async () => {
        await setSource(page, program('notebook.py'));
        await runToEnd(page);
        await settle(page);
        const panel = page.getByRole('complementary', { name: /^Attributes of/ });
        const inst = 'g.md-node[data-kind="instance"]';
        const card = page.locator(`.md-card:not([hidden]) ${inst}`).first();
        const focusNow = () =>
          page.evaluate(() => {
            const a = document.activeElement;
            return a === document.body || !a
              ? 'body'
              : `${a.closest('.md-card:not([hidden])') ? 'card' : a.getAttribute('class')}`;
          });
        // svl-wh1: open the panel, go to a step before its card exists, close it with the keyboard
        for (const how of ['Enter', 'Escape']) {
          await gotoStep(page, (await stepCount(page)).m);
          await settle(page);
          await card.focus();
          await page.keyboard.press('i');
          await panel.waitFor({ timeout: 5000 });
          await gotoStep(page, 1);
          await settle(page);
          await panel.getByRole('button', { name: 'Close attributes panel' }).focus();
          check((await card.count()) === 0, 'the instance card exists at step 1');
          await page.keyboard.press(how);
          await panel.waitFor({ state: 'detached', timeout: 5000 });
          const at = await focusNow();
          check(at !== 'body', `closing with ${how} dropped focus to the body`);
          if (how === 'Enter') await shot(page, '11-focus-after-close-light');
        }
        // svl-wh1: a restarted Python has not imported the class yet
        await gotoStep(page, (await stepCount(page)).m);
        await settle(page);
        await page.getByRole('button', { name: 'Menu', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Restart Python' }).click();
        await card.focus();
        await page.keyboard.press('?');
        const docs = page.getByRole('complementary', { name: 'Documentation' });
        await docs.getByText('Loading documentation').waitFor({ timeout: 5000 });
        await docs.getByText('Run your code to see its documentation.').waitFor({ timeout: LONG });
        await shotBothThemes(page, '12-docs-after-restart');
        check(
          (await docs.getByRole('heading').textContent()) === 'LinearRegression',
          'the heading of an unresolved target is not the name the student used',
        );
        // the open panel asks again after every run: a syntax error imports nothing, the fixed run does
        await setSource(page, `${program('notebook.py')}\ndef (\n`);
        await runAndWait(page);
        await docs
          .getByText('Run your code to see its documentation.')
          .waitFor({ timeout: 10_000 });
        await setSource(page, program('notebook.py'));
        await runAndWait(page);
        await docs.locator('.doc-summary').waitFor({ timeout: 10_000 });
        await docs.getByRole('button', { name: 'Close documentation' }).click();
        // closing the docs at a step where the box is not there must not drop focus either
        for (const how of ['Enter', 'Escape']) {
          await gotoStep(page, (await stepCount(page)).m);
          await settle(page);
          await card.focus();
          await page.keyboard.press('?');
          await docs.waitFor({ timeout: 5000 });
          await gotoStep(page, 1);
          await settle(page);
          await docs.getByRole('button', { name: 'Close documentation' }).focus();
          await page.keyboard.press(how);
          await docs.waitFor({ state: 'detached', timeout: 5000 });
          check(
            (await focusNow()) !== 'body',
            `closing the docs with ${how} dropped focus to body`,
          );
        }
      },
    );

    await step("no view switch, and a stored view='full' opens the two-pane view", async () => {
      await page.evaluate(() => localStorage.setItem('machines.view', 'full'));
      await page.reload();
      await waitReady(page, LONG);
      await page.getByTestId('twopane').waitFor({ timeout: 5000 });
      check((await page.locator('.diagram-viewport').count()) === 0, 'the full diagram is shown');
      for (const name of ['Shelf and stage', 'Full diagram'])
        check((await page.getByRole('button', { name }).count()) === 0, `"${name}" is still there`);
      check((await page.getByRole('group', { name: 'View' }).count()) === 0, 'view switch shown');
      await runAndWait(page);
      check(
        (await page.getByRole('button', { name: 'All objects' }).count()) === 0,
        '"All objects" is still there',
      );
      check(
        await page.locator('.diagram-tools').getByRole('button', { name: 'Legend' }).isVisible(),
        'no Legend button after the run',
      );
      await page.screenshot({ path: path.join(SHOTS, '09-no-view-switch-light.png') });
    });

    await step('two-pane: the cursor marks its card, and the Legend opens and closes', async () => {
      await gotoStep(page, (await stepCount(page)).m);
      await settle(page);
      const at = (await stepCount(page)).n;
      const marked = page.locator('.md-twopane .md-node.md-cursor');
      await page.locator('.cm-line', { hasText: 'model.fit(' }).getByText('fit').click();
      await marked.first().waitFor({ timeout: 5000 });
      check((await stepCount(page)).n === at, 'the cursor changed the step');
      check(
        await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null),
        'the highlight took focus from the editor',
      );
      await page.keyboard.type('x');
      await marked
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => undefined);
      check((await marked.count()) === 0, 'a stale highlight is left after an edit');
      await page.keyboard.press('Backspace');

      const button = page.locator('.diagram-tools').getByRole('button', { name: 'Legend' });
      const legend = page.getByRole('group', { name: 'Legend' });
      await button.focus();
      await page.keyboard.press('Enter');
      await legend.waitFor({ timeout: 5000 });
      check(!/stage/i.test((await legend.textContent()) ?? ''), 'the Legend says "stage"');
      await legend.focus();
      await page.keyboard.press('Escape');
      check((await legend.count()) === 0, 'Escape did not close the Legend');
      check(
        await button.evaluate((b) => b === document.activeElement),
        'focus did not return to the Legend button',
      );
      await button.click();
      await legend.waitFor({ timeout: 5000 });
      await button.click();
      check((await legend.count()) === 0, 'a second click did not close the Legend');
    });

    await step('output hides when stepping back', async () => {
      await gotoStep(page, (await stepCount(page)).m);
      const out = page.getByRole('region', { name: 'Output' });
      await page.getByTestId('output-items').waitFor();
      check(/R\^2/.test((await out.textContent()) ?? ''), 'final output lacks "R^2"');
      await gotoStep(page, 0);
      check((await page.getByTestId('output-items').count()) === 0, 'output still shown at step 0');
      await gotoStep(page, (await stepCount(page)).m);
      await page.getByTestId('output-items').waitFor();
    });

    await step('import this: its output hides before the import step', async () => {
      await setSource(page, 'import this\n');
      await runAndWait(page);
      const out = page.getByRole('region', { name: 'Output' });
      await gotoStep(page, (await stepCount(page)).m);
      await page.getByTestId('output-items').waitFor();
      check(/Zen of Python/.test((await out.textContent()) ?? ''), 'import output missing');
      await gotoStep(page, 0);
      check(
        (await page.getByTestId('output-items').count()) === 0,
        'import output shown at step 0',
      );
    });

    await step('edge_error.py: error box and traceback', async () => {
      await setSource(page, program('edge_error.py'));
      await runToEnd(page);
      const err = page.getByTestId('run-error');
      await err.waitFor({ timeout: 5000 });
      check(/ValueError/.test((await err.textContent()) ?? ''), 'error box lacks ValueError');
      const frames = err.getByRole('list', { name: /Traceback/ }).getByRole('button');
      check((await frames.count()) > 0, 'traceback has no student frames');
      await page.locator('g.md-node.md-error, .md-error').first().waitFor({ timeout: 5000 });
      check((await page.locator('.cm-error-line').count()) > 0, 'the failing line is not marked');
      // output before the error is kept
      check(
        /fitting/.test((await page.getByRole('region', { name: 'Output' }).textContent()) ?? ''),
        'output before the error was lost',
      );
      await frames.first().click();
      await shotBothThemes(page, '06-error');
    });

    await step('edge_error.py: timeline cue at step 1, jump to the error', async () => {
      await setSource(page, program('edge_error.py'));
      await runAndWait(page);
      await gotoStep(page, 1);
      const { m } = await stepCount(page);
      const cue = page.getByTestId('run-cue');
      await cue.waitFor({ timeout: 5000 });
      check(
        (await page.getByTestId('run-cue-end').textContent()) ===
          `The run ends in an error at step ${m}.`,
        'end cue wording',
      );
      check((await page.getByTestId('more-output').count()) === 1, 'more-output hint missing');
      await page.waitForFunction(
        () =>
          /ends in an error/.test(
            document.querySelector('[data-testid="step-summary-live"]')?.textContent ?? '',
          ),
        undefined,
        { timeout: 5000 },
      );
      await settle(page);
      await shotBothThemes(page, '06b-error-cue');
      await cue.getByRole('button', { name: `Jump to step ${m}` }).click();
      check((await stepCount(page)).n === m, 'jump did not reach the last step');
      check(
        (await page.getByTestId('more-output').count()) === 0,
        'more-output hint stays at the end',
      );
      check((await cue.getByRole('button').count()) === 0, 'jump button stays at the end');
      check((await page.getByTestId('run-cue-end').count()) === 1, 'end cue vanished at the end');
    });

    await step('Stop on an infinite loop', async () => {
      await setSource(page, 'import numpy as np\nwhile True:\n    pass\n');
      await runButton(page).click();
      await stopButton(page).waitFor({ timeout: 30_000 });
      // the program is running (the log exists) before Stop is pressed
      await page.waitForFunction(
        () => (window as unknown as { __machines: Store }).__machines.getState().log !== null,
        undefined,
        { timeout: 30_000 },
      );
      await stopButton(page).click();
      await runButton(page).waitFor({ timeout: LONG });
      await page.waitForFunction(
        () =>
          (window as unknown as { __machines: Store }).__machines.getState().runtime.state ===
          'ready',
        undefined,
        { timeout: LONG },
      );
      const status = await page.evaluate(
        () => (window as unknown as { __machines: Store }).__machines.getState().log?.status,
      );
      check(status === 'stopped', `run status is "${status}", not stopped`);
      await page.getByTestId('run-banner').waitFor({ timeout: 5000 });
      // Python still works afterwards
      await setSource(page, 'print("alive")\n');
      await runAndWait(page);
      check(
        /alive/.test((await page.getByRole('region', { name: 'Output' }).textContent()) ?? ''),
        'Python does not run after Stop',
      );
    });

    await step('upload a CSV and use it', async () => {
      await page.getByTestId('upload-input').setInputFiles({
        name: 'mini.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('a,b\n1,2\n3,4\n5,6\n'),
      });
      await page
        .locator('ul[aria-label="Data files"]') // inside a closed <details>, so not in the role tree
        .getByText('mini.csv')
        .waitFor({ state: 'attached', timeout: 10_000 });
      await page.locator('details.files summary').click();
      await page.getByText('3 rows, yours').waitFor({ timeout: 5000 });
      await setSource(page, 'import pandas as pd\nprint("rows", len(pd.read_csv("mini.csv")))\n');
      await runToEnd(page);
      check(
        /rows 3/.test((await page.getByRole('region', { name: 'Output' }).textContent()) ?? ''),
        'the uploaded file was not read',
      );
    });

    await step('open a notebook with a magic, run it, undo, and drop a .py', async () => {
      const before = 'e2e_before = 1\n';
      await setSource(page, before);
      const editorText = async () => (await page.locator('.cm-content').textContent()) ?? '';
      const notebook = {
        cells: [
          { cell_type: 'markdown', source: '# e2e_markdown' },
          { cell_type: 'code', source: ['%matplotlib inline\n', 'e2e_nb = 6 * 7\n'] },
          { cell_type: 'code', source: '!pip install pandas\nprint("nb", e2e_nb)' },
        ],
        nbformat: 4,
      };
      // the keyboard path to the picker
      const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
      await page.getByRole('button', { name: 'Open code or CSV' }).focus();
      await page.keyboard.press('Enter');
      await (
        await chooser
      ).setFiles({
        name: 'lesson.ipynb',
        mimeType: 'application/x-ipynb+json',
        buffer: Buffer.from(JSON.stringify(notebook)),
      });
      const notice = page.getByTestId('opened-notice').getByRole('status');
      await notice.filter({ hasText: /Opened lesson\.ipynb.*Undo/ }).waitFor({ timeout: 5000 });
      const opened = await editorText();
      check(/# %% cell 2/.test(opened), 'the second cell is not in the editor');
      check(/# !pip install pandas/.test(opened), 'the shell line was not commented out');
      check(!/e2e_markdown/.test(opened), 'markdown was loaded');
      await shotBothThemes(page, '09-opened-notebook');
      await runToEnd(page);
      check(
        /nb 42/.test((await page.getByRole('region', { name: 'Output' }).textContent()) ?? ''),
        'the notebook code did not run',
      );
      await page.locator('.cm-content').focus();
      await page.keyboard.press('ControlOrMeta+z');
      check((await editorText()).trim() === before.trim(), 'undo did not restore the old code');

      // A drop on the editor: handled once (not also inserted by CodeMirror), no navigation.
      const drop = (name: string, text: string, selector = '.cm-content') =>
        page.evaluate(
          ([name, text, selector]) => {
            const data = new DataTransfer();
            data.items.add(new File([text!], name!));
            const init = { dataTransfer: data, bubbles: true, cancelable: true };
            const target = document.querySelector(selector!)!;
            return ['dragover', 'drop'].every(
              (type) => !target.dispatchEvent(new DragEvent(type, init)),
            );
          },
          [name, text, selector],
        );
      check(await drop('dropped.py', 'e2e_dropped = 2\n'), 'the drop was not prevented');
      await notice.filter({ hasText: /Opened dropped\.py/ }).waitFor({ timeout: 5000 });
      await page.waitForTimeout(300); // CodeMirror would insert a dropped file's text a tick later
      check((await editorText()) === 'e2e_dropped = 2', `editor holds "${await editorText()}"`);

      check(await drop('broken.ipynb', 'not json'), 'the bad drop was not prevented');
      await page
        .getByTestId('file-notes')
        .getByText(/not valid JSON/)
        .waitFor({ timeout: 5000 });
      check((await editorText()) === 'e2e_dropped = 2', 'a bad file changed the editor');
      await shotBothThemes(page, '10-bad-notebook');
      await page.getByTestId('file-notes').getByRole('button', { name: 'Dismiss' }).click();

      // A file dropped outside the editor acts the same and does not leave the page.
      const url = page.url();
      for (const [selector, name] of [
        ['.pane-diagram', 'on_diagram.py'],
        ['.output', 'on_output.py'],
      ] as const) {
        const code = `${name.replace('.py', '')} = 3\n`;
        check(await drop(name, code, selector), `the drop on ${selector} was not prevented`);
        await notice.filter({ hasText: `Opened ${name}` }).waitFor({ timeout: 5000 });
        check((await editorText()) === code.trim(), `editor holds "${await editorText()}"`);
        check(page.url() === url, `a drop on ${selector} navigated to ${page.url()}`);
      }
    });

    await step('share link round-trip', async () => {
      const marker = 'e2e_share_marker = 12345';
      const src = `${marker}\nprint(e2e_share_marker)\n`;
      await setSource(page, src);
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await page.locator('.share-pop').waitFor({ timeout: 5000 });
      let url: string;
      const manual = page.getByRole('textbox', { name: 'Share link' });
      if (await manual.count()) url = await manual.inputValue();
      else url = await page.evaluate(() => navigator.clipboard.readText());
      check(url.includes('#'), `no share URL (got "${url.slice(0, 60)}")`);
      // A new browser context: nothing from this one (local storage) carries over.
      const ctx2 = await newContext();
      const p2 = await ctx2.newPage();
      await p2.goto(url);
      await waitReady(p2, LONG);
      await p2
        .getByText(/Code from a link/)
        .first()
        .waitFor({ timeout: 5000 });
      const text = (await p2.locator('.cm-content').textContent()) ?? '';
      check(text.includes(marker), 'the shared code did not arrive');
      await shot(p2, '07-share-link-light');
      await runAndWait(p2);
      check(
        /12345/.test((await p2.getByRole('region', { name: 'Output' }).textContent()) ?? ''),
        'the linked code did not run',
      );
      await ctx2.close();
    });

    await step('changed link code can be restored after a reload', async () => {
      await setSource(page, 'e2e_link_original = 1\n');
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await page.locator('.share-pop').waitFor({ timeout: 5000 });
      const manual = page.getByRole('textbox', { name: 'Share link' });
      const url = (await manual.count())
        ? await manual.inputValue()
        : await page.evaluate(() => navigator.clipboard.readText());
      const ctx3 = await newContext();
      await ctx3.addInitScript(
        `if (!localStorage.getItem('machines.source.v1')) localStorage.setItem('machines.source.v1', 'e2e_own = 0\\n');`,
      );
      const p = await ctx3.newPage();
      await p.goto(url);
      await waitReady(p, LONG);
      await p
        .getByText(/Code from a link/)
        .first()
        .waitFor({ timeout: 5000 });
      await setSource(p, 'e2e_link_changed = 2\n');
      const stored = (key: string) => p.evaluate((k) => localStorage.getItem(k), key);
      await p.waitForFunction(() =>
        localStorage.getItem('machines.linkwork.list.v1')?.includes('e2e_link_changed'),
      );
      const code = async () => ((await p.locator('.cm-content').textContent()) ?? '').trim();
      await p.reload();
      await waitReady(p, LONG);
      check(
        (await code()) === 'e2e_own = 0',
        `after the reload the editor holds "${await code()}"`,
      );
      const notice = p.getByTestId('restore-notice');
      await notice
        .getByRole('status')
        .filter({ hasText: /your changes are saved/ })
        .waitFor({ timeout: 5000 });
      await shotBothThemes(p, '11-restore-offer');
      // by keyboard
      await notice.getByRole('button', { name: 'Restore' }).focus();
      await p.keyboard.press('Enter');
      await notice
        .getByRole('status')
        .filter({ hasText: /Restored/ })
        .waitFor({ timeout: 5000 });
      check((await code()) === 'e2e_link_changed = 2', 'Restore did not bring the code back');
      await p.locator('.cm-content').focus();
      await p.keyboard.press('ControlOrMeta+z');
      check((await code()) === 'e2e_own = 0', 'undo did not bring the own code back');
      // A second link, changed: both works are listed in the menu and survive a real reload.
      await setSource(page, 'e2e_link_b = 1\n');
      await page.getByRole('button', { name: 'Share', exact: true }).click();
      await page.locator('.share-pop').waitFor({ timeout: 5000 });
      const urlB = (await manual.count())
        ? await manual.inputValue()
        : await page.evaluate(() => navigator.clipboard.readText());
      await p.goto(urlB);
      await waitReady(p, LONG);
      await p
        .getByText(/Code from a link/)
        .first()
        .waitFor({ timeout: 5000 });
      await setSource(p, 'e2e_link_b_changed = 3\n');
      await p.waitForFunction(() =>
        localStorage.getItem('machines.linkwork.list.v1')?.includes('e2e_link_b_changed'),
      );
      await p.reload();
      await waitReady(p, LONG);
      const menu = p.getByRole('button', { name: 'Menu' });
      const items = p.getByRole('group', { name: 'Restore changed link code' });
      await menu.click();
      const labels = await items.getByRole('menuitem').allTextContents();
      check(
        labels.length === 2 &&
          labels[0]!.startsWith('e2e_link_b_changed = 3 (') &&
          labels[1]!.startsWith('e2e_link_changed = 2 ('),
        `menu lists ${JSON.stringify(labels)}`,
      );
      await shotBothThemes(p, '12-restore-menu');
      await items.getByRole('menuitem').first().focus();
      await p.keyboard.press('Escape');
      check((await items.count()) === 0, 'Escape did not close the menu');
      check(
        await p.evaluate(() => document.activeElement?.textContent === 'Menu'),
        'Escape did not return focus to Menu',
      );
      await menu.click();
      // by keyboard
      await items.getByRole('menuitem', { name: /e2e_link_changed/ }).focus();
      await p.keyboard.press('Enter');
      check((await code()) === 'e2e_link_changed = 2', 'work A was not restored');
      await menu.click();
      await items.getByRole('menuitem', { name: /e2e_link_b_changed/ }).click();
      check((await code()) === 'e2e_link_b_changed = 3', 'work B was not restored');
      await p.reload();
      await waitReady(p, LONG);
      check((await code()) === 'e2e_own = 0', 'the own autosave was replaced');
      check(
        (await stored('machines.source.v1'))?.trim() === 'e2e_own = 0',
        'the autosave slot changed',
      );
      // a refused restore returns focus to the Menu button
      await p.evaluate(`window.__machines.setState({ running: true })`);
      await menu.click();
      await items.getByRole('menuitem').first().click();
      check(
        await p.evaluate(() => document.activeElement?.textContent === 'Menu'),
        'a refused restore did not return focus to Menu',
      );
      await ctx3.close();
    });

    await step('undo across a link or "Back to my code" keeps each code in its place', async () => {
      const body = JSON.stringify({ v: 1, code: 'e2e_undo_link = 1\n' });
      const hash = `#c=${deflateRawSync(body).toString('base64url')}`;
      const c = await newContext();
      await c.addInitScript(
        `if (!localStorage.getItem('machines.source.v1')) localStorage.setItem('machines.source.v1', 'e2e_own = 0\\n');`,
      );
      const p = await open(c, base);
      const code = async () => (await p.locator('.cm-content').innerText()).trim();
      const stored = async (key: string) =>
        (await p.evaluate((k) => localStorage.getItem(k), key))?.trim() ?? '';
      const banner = p.getByRole('button', { name: 'Back to my code' });
      const followLink = async () => {
        await p.evaluate((h) => {
          location.hash = h;
        }, hash);
        await banner.waitFor({ timeout: 5000 });
      };
      const key = async (k: string) => {
        await p.locator('.cm-content').focus();
        await p.keyboard.press(k);
      };
      const reload = async () => {
        await p.reload();
        await waitReady(p, LONG);
      };

      // (a) link, "Back to my code", undo
      await followLink();
      await banner.click();
      check((await code()) === 'e2e_own = 0', `Back to my code gave "${await code()}"`);
      await key('ControlOrMeta+z');
      check((await code()) === 'e2e_undo_link = 1', `undo gave "${await code()}"`);
      await banner.waitFor({ timeout: 5000 });
      await reload();
      check((await code()) === 'e2e_own = 0', `after (a) and a reload: "${await code()}"`);

      // (b) own code, link, undo, typing
      await followLink();
      await key('ControlOrMeta+z');
      check((await code()) === 'e2e_own = 0', `undo of the link gave "${await code()}"`);
      await banner.waitFor({ state: 'hidden', timeout: 5000 });
      await key('ControlOrMeta+End');
      await p.keyboard.type('e2e_more = 1');
      await reload(); // with the autosave still pending
      check((await code()) === 'e2e_own = 0\ne2e_more = 1', `after (b): "${await code()}"`);
      check(
        !(await stored('machines.linkwork.list.v1')).includes('e2e_more'),
        'saved as link work',
      );

      // and redo goes back to the link
      await followLink();
      await key('ControlOrMeta+z');
      await key('ControlOrMeta+Shift+z');
      await banner.waitFor({ timeout: 5000 });
      check((await code()) === 'e2e_undo_link = 1', `redo gave "${await code()}"`);
      await reload();
      check(
        (await stored('machines.source.v1')) === 'e2e_own = 0\ne2e_more = 1',
        'redo changed the own slot',
      );
      await c.close();
    });

    await step('undo in a link tab leaves the own code another tab saved', async () => {
      const body = JSON.stringify({ v: 1, code: 'e2e_tabs_link = 1\n' });
      const hash = `#c=${deflateRawSync(body).toString('base64url')}`;
      // With own code already saved when the link tab opens, and without.
      for (const first of ['e2e_v1 = 1', null]) {
        const c = await newContext();
        const a = await c.newPage();
        await a.goto(`${base}/?debug`);
        await a.locator('.cm-content').waitFor();
        const saved = (text: string) =>
          a.waitForFunction((t) => localStorage.getItem('machines.source.v1') === t, text);
        if (first) {
          await setSource(a, first);
          await saved(first);
        }
        const b = await c.newPage();
        await b.goto(`${base}/?debug${hash}`);
        await b.getByRole('button', { name: 'Back to my code' }).waitFor({ timeout: 15000 });
        await setSource(a, 'e2e_v2 = 2');
        await saved('e2e_v2 = 2');
        await b.locator('.cm-content').focus();
        await b.keyboard.press('ControlOrMeta+z');
        await b
          .getByRole('button', { name: 'Back to my code' })
          .waitFor({ state: 'hidden', timeout: 5000 });
        await b.reload(); // anything pending is saved on the way out
        await b.locator('.cm-content').waitFor();
        await saved('e2e_v2 = 2');
        await c.close();
      }
    });

    await ctx.close();

    await step('edge_mpl.py: matplotlib progress and a figure', async () => {
      const c = await newContext();
      const p = await open(c, base);
      // Record every status-line text from now on.
      // (a script string: tsx's helpers do not exist in the page)
      await p.evaluate(`(() => {
        window.__seen = [];
        const footer = document.querySelector('footer.status');
        new MutationObserver(() => window.__seen.push(footer.textContent || '')).observe(footer, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      })()`);
      await setSource(p, program('edge_mpl.py'));
      await runToEnd(p);
      await p.locator('.out-figure img').first().waitFor({ timeout: 10_000 });
      const alt = await p.locator('.out-figure img').first().getAttribute('alt');
      check(/Figure 1/.test(alt ?? ''), `figure alt is "${alt}"`);
      const seen = await p.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
      check(
        seen.some((t) => /Loading matplotlib/.test(t)),
        `the status line never showed "Loading matplotlib" (saw ${JSON.stringify([...new Set(seen)])})`,
      );
      await shotBothThemes(p, '08-matplotlib');
      await c.close();
    });

    await step('tablet columns, and no stale message while a layout is held back', async () => {
      const c = await newContext();
      // Messages to the layout worker wait while __hold is on (a script string: no tsx helpers).
      await c.addInitScript(`(() => {
        window.__hold = false;
        const held = [];
        window.__release = () => { window.__hold = false; held.splice(0).forEach((f) => f()); };
        const Native = window.Worker;
        window.Worker = class extends Native {
          constructor(url, opts) {
            super(url, opts);
            if (!String(url).includes('elk-worker')) return;
            const post = this.postMessage.bind(this);
            this.postMessage = (...a) => {
              if (window.__hold) held.push(() => post(...a));
              else post(...a);
            };
          }
        };
      })()`);
      const p = await open(c, base);
      const message = p.locator('.diagram-empty');
      // cards that are gone by the end of a run without steps: the message, not a blank pane
      for (const gone of ['n = 1\nwhile n < 3:\n    n = n + 1\nn = []\n', 'x = 5\nx = [1]\n']) {
        await setSource(p, gone);
        await runAndWait(p);
        await p.getByTestId('nothing-to-draw').waitFor({ timeout: 5000 });
      }
      await setSource(p, 'x = 5\n');
      await runAndWait(p);
      await p.locator('.md-card').first().waitFor({ timeout: 5000 });
      check((await message.count()) === 0, 'a message over a value card');
      await setSource(p, 'pass\n');
      await runAndWait(p);
      await p.getByTestId('nothing-to-draw').waitFor({ timeout: 5000 });
      await p.locator('.md-twopane').waitFor({ state: 'hidden', timeout: 5000 });
      for (const width of [1024, 768]) {
        await p.setViewportSize({ width, height: 900 });
        await p.waitForFunction(
          () => (document.querySelector('.column')?.getBoundingClientRect().width ?? 0) >= 359.5,
          undefined,
          { timeout: 5000 },
        );
        await shotBothThemes(p, `11-nothing-to-draw-${width}`);
      }
      await setSource(p, 'import numpy as np\na = np.zeros(3)\n');
      await p.evaluate('window.__hold = true');
      await runAndWait(p);
      // hidden for the first moment (a CSS delay), then the only message
      const drawing = p.getByTestId('drawing');
      await drawing.waitFor({ state: 'attached', timeout: 5000 });
      check(
        (await drawing.evaluate((e) => getComputedStyle(e).animationDelay)) === '0.5s',
        'delay',
      );
      await drawing.waitFor({ state: 'visible', timeout: 5000 });
      check((await message.count()) === 1, `${await message.allTextContents()} while laying out`);
      await p.evaluate('window.__release()');
      await p.locator('.md-card').first().waitFor({ state: 'attached', timeout: 10_000 });
      check((await message.count()) === 0, 'a message is left over the drawing');
      await shotBothThemes(p, '12-tablet-drawn');
      // the divider stops where the columns do (768 wide): no dead keys on the way back
      const divider = p.getByRole('separator', { name: 'Resize code and diagram' });
      const widths = () =>
        p.locator('.column').evaluateAll((l) => l.map((e) => e.getBoundingClientRect().width));
      await divider.focus();
      for (let i = 0; i < 40; i++) await p.keyboard.press('ArrowRight');
      const [wide = 0, diagram = 0] = await widths();
      check(diagram >= 279.5, `diagram is ${diagram} px at the divider's right limit`);
      await p.keyboard.press('ArrowLeft');
      check(((await widths())[0] ?? 0) < wide - 5, 'the first key back from the limit did nothing');
      for (let i = 0; i < 40; i++) await p.keyboard.press('ArrowLeft');
      const [narrow = 0] = await widths();
      check(Math.abs(narrow - 360) < 1, `code column is ${narrow} px at the left limit`);
      await c.close();
    });

    await step('a divider dragged slowly lays the line out again for the new width', async () => {
      const c = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const p = await open(c, base);
      await setSource(
        p,
        [
          'from sklearn.pipeline import Pipeline',
          'from sklearn.preprocessing import StandardScaler',
          'from sklearn.svm import SVC',
          'pipe = Pipeline([("scaler", StandardScaler()), ("svc", SVC())])',
          '',
        ].join('\n'),
      );
      await runToEnd(p);
      await settle(p);
      const places = () =>
        p
          .locator('.md-card')
          .evaluateAll((l) =>
            l.map((e) => e.getBoundingClientRect()).map((r) => [r.x, r.y].map(Math.round).join()),
          );
      const before = await places();
      const at = await p.getByRole('separator', { name: 'Resize code and diagram' }).boundingBox();
      check(at, 'no divider');
      const y = at.y + at.height / 2;
      await p.mouse.move(at.x + 3, y);
      await p.mouse.down();
      for (let x = at.x + 3; x < 1000; x += 4) {
        await p.mouse.move(x, y);
        await p.evaluate('new Promise((r) => requestAnimationFrame(() => r()))');
      }
      await p.mouse.up();
      await settle(p);
      const dragged = await places();
      check(dragged.join(' ') !== before.join(' '), 'the drag moved nothing');
      // a step away and back plans from scratch: the drag must have ended with the same drawing
      const { m } = await stepCount(p);
      await gotoStep(p, m - 1);
      await settle(p);
      await gotoStep(p, m);
      await settle(p);
      const fresh = await places();
      check(
        dragged.join(' ') === fresh.join(' '),
        `${dragged.join(' ')} is not ${fresh.join(' ')}`,
      );
      await c.close();
    });

    await step(
      'zoom: the diagram scales, the call stays in view, every edge is reachable',
      async () => {
        const c = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const p = await open(c, base);
        await setSource(p, program('notebook.py'));
        await runAndWait(p);
        const { m } = await stepCount(p);
        const stage = p.locator('.md-twopane .md-stage');
        const level = () =>
          p.getByTestId('zoom-level').evaluate((e) => Number(/\d+(?=%)/.exec(e.textContent ?? '')));
        const button = (name: string) =>
          p.locator('.diagram-tools').getByRole('button', { name, exact: true });
        // where the planner put the cards, in the drawing's own units
        const places = () =>
          p
            .locator('.md-stage-canvas > .md-card')
            .evaluateAll((l) =>
              l.map((e) => `${(e as HTMLElement).style.left},${(e as HTMLElement).style.top}`),
            );
        // how far each end of a wire is from the nearest card or box, in the drawing's units, and how far any card
        // is from where the plan puts it (a script string: no tsx helpers)
        const measured = () =>
          p.evaluate(`(() => {
          const canvas = document.querySelector('.md-stage-canvas');
          const k = Number(getComputedStyle(canvas).zoom);
          const boxes = [...canvas.querySelectorAll('rect.md-box, .md-vcard, .md-chipcard, .md-stage-value')]
            .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
          const ends = [];
          for (const path of canvas.querySelectorAll('.md-stage-wires path.md-wire')) {
            const m = path.getScreenCTM();
            for (const at of [0, path.getTotalLength()]) {
              const q = path.getPointAtLength(at);
              const x = m.a * q.x + m.e, y = m.d * q.y + m.f;
              ends.push(Math.min(9999, ...boxes.map((r) =>
                Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)))) / k);
            }
          }
          const c = canvas.getBoundingClientRect();
          const off = Math.max(0, ...[...canvas.querySelectorAll(':scope > .md-card')]
            .filter((e) => !e.hidden)
            .map((e) => Math.hypot((e.getBoundingClientRect().left - c.left) / k - parseFloat(e.style.left),
              (e.getBoundingClientRect().top - c.top) / k - parseFloat(e.style.top))));
          return { ends, off };
        })()`) as Promise<{ ends: number[]; off: number }>;
        // the current call's box can be seen: its top left part is inside the pane, below the sentence
        const callSeen = () =>
          p.evaluate(`(() => {
          const sec = document.querySelector('.md-twopane .md-stage').getBoundingClientRect();
          const head = document.querySelector('.stage-head').getBoundingClientRect();
          const box = document.querySelector('.md-stage-canvas [aria-current] rect.md-box');
          if (!box) return true;
          const r = box.getBoundingClientRect();
          return r.left < sec.right - 20 && r.right > sec.left + 20 &&
            r.top < sec.bottom - 10 && r.bottom > head.bottom + 10;
        })()`) as Promise<boolean>;

        await gotoStep(p, m - 2);
        await settle(p);
        const fitted = await level();
        const planned = await places();
        const base0 = await measured();
        for (const [name, want] of [
          ['Zoom in', 200],
          ['Zoom out', 50],
          ['Zoom in', 100],
        ] as const) {
          for (let i = 0; i < 12 && (await level()) !== want; i++) await button(name).click();
          check((await level()) === want, `${name} never reached ${want}%`);
          await settle(p);
          check(
            (await places()).join(';') === planned.join(';'),
            `${want}% rearranged the drawing`,
          );
          const now = await measured();
          check(now.off < 1.5, `at ${want}% a card is ${now.off} from its place`);
          check(
            now.ends.length === base0.ends.length &&
              now.ends.every((d, i) => Math.abs(d - (base0.ends[i] ?? 0)) < 2),
            `at ${want}% the wires moved against the cards: ${now.ends} for ${base0.ends}`,
          );
          check(await callSeen(), `at ${want}% the current call is out of view`);
          await shotBothThemes(p, `13-zoom-${want}`);
          // a wire still answers the pointer; the cursor in the editor still rings its box
          await stage.evaluate((e) => e.scrollTo(0, 0));
          let at: { x: number; y: number } | null = null;
          for (let k = 0; k < 8 && !at; k++) at = await pointOnEdge(p, k);
          check(at, `at ${want}% no wire is in view`);
          await p.mouse.move(at.x, at.y);
          await p.locator('.pv-popover').waitFor({ timeout: 5000 });
          await p.mouse.click(at.x, at.y);
          await p.locator('.pv-popover.pinned').waitFor({ timeout: 5000 });
          await p.locator('.cm-line', { hasText: 'model.fit(' }).getByText('fit').click();
          await p.locator('.md-twopane .md-cursor-ring').first().waitFor({ timeout: 5000 });
          await p.locator('.md-stage-canvas [tabindex="0"]').first().focus();
          await shot(p, `13-zoom-${want}-marked`);
          await p.locator('.cm-content').focus();
        }
        // step through the whole run at 2x, both ways: the level holds and the call is in view
        for (let i = 0; i < 12 && (await level()) !== 200; i++) await button('Zoom in').click();
        for (const at of [...Array(m).keys(), m, m - 1, m - 2]) {
          await gotoStep(p, at);
          await settle(p);
          check((await level()) === 200, `step ${at} changed the zoom`);
          check(await callSeen(), `step ${at}: the current call is out of view at 200%`);
          // the animation has ended where the plan says, at this zoom
          const { off } = await measured();
          check(off < 1.5, `step ${at}: a card is ${off} from its place at 200%`);
        }
        // the attribute panel takes width from the diagram: the level holds and the call stays in view
        await p.locator('.md-stage-canvas').getByText('model: LinearRegression').click();
        await p.getByRole('complementary', { name: /^Attributes of/ }).waitFor({ timeout: 5000 });
        await settle(p);
        check((await level()) === 200, 'the attribute panel changed the zoom');
        check(await callSeen(), 'with the attribute panel the current call is out of view');
        await shot(p, '13-zoom-200-panel');
        await closeAttributes(p);
        await settle(p);

        // a zoom while cards are still moving leaves none of them behind
        await gotoStep(p, m - 3);
        await settle(p);
        await p.keyboard.press('ArrowRight');
        await button('Zoom out').click();
        await settle(p);
        const mid = await measured();
        check(mid.off < 1.5, `zoomed mid-animation, a card is ${mid.off} from its place`);
        await button('Zoom in').click();
        await gotoStep(p, m - 2);
        await settle(p);
        // every edge can be reached, and the sentence stays
        const edges = (await p.evaluate(`(() => {
        const sec = document.querySelector('.md-twopane .md-stage');
        const canvas = sec.querySelector('.md-stage-canvas');
        const sentence = sec.querySelector('.step-summary');
        const out = [];
        for (const [x, y] of [[0, 0], [1e6, 1e6]]) {
          sec.scrollTo(x, y);
          const s = sec.getBoundingClientRect(), c = canvas.getBoundingClientRect(),
            t = sentence.getBoundingClientRect();
          if (x === 0 && c.left < s.left) out.push('left edge');
          if (x === 0 && c.top < s.top) out.push('top edge');
          if (x && c.right > s.right + 1) out.push('right edge');
          if (y && c.bottom > s.bottom + 1) out.push('bottom edge');
          if (t.left < s.left - 1 || t.top < s.top - 1 || t.right > s.right + 1) out.push('sentence');
        }
        sec.scrollTo(1e6, 1e6);
        return [...out, sec.scrollWidth > sec.clientWidth ? '' : 'nothing to scroll'].join(' ').trim();
      })()`)) as string;
        check(edges === '', `scrolled to the ends: ${edges}`);
        await shotBothThemes(p, '13-zoom-200-scrolled');

        // ctrl + wheel zooms and keeps the browser from zooming the page; a plain wheel scrolls
        await p.evaluate(
          `window.addEventListener('wheel', (e) => (window.__kept = !e.defaultPrevented))`,
        );
        const box = await stage.boundingBox();
        check(box, 'no diagram');
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const top = () => stage.evaluate((e) => e.scrollTop + e.scrollLeft);
        const was = await top();
        await p.mouse.wheel(0, -200);
        await p.waitForFunction(() => (window as unknown as { __kept?: boolean }).__kept === true);
        check((await level()) === 200, 'a plain wheel zoomed');
        await p.waitForFunction(
          (n) => {
            const e = document.querySelector('.md-twopane .md-stage');
            return e !== null && e.scrollTop + e.scrollLeft !== n;
          },
          was,
          { timeout: 5000 },
        );
        await p.keyboard.down('Control');
        await p.mouse.wheel(0, 100);
        await p.keyboard.up('Control');
        await p.waitForFunction(() => (window as unknown as { __kept?: boolean }).__kept === false);
        await p.waitForFunction(
          () =>
            !document.querySelector('[data-testid="zoom-level"]')?.textContent?.includes('200%'),
        );
        const wheeled = await level();
        check(wheeled < 200 && wheeled > 100, `ctrl + wheel gave ${wheeled}%`);
        // Safari's pinch events
        await stage.evaluate((e) => {
          for (const [type, scale] of [
            ['gesturestart', 1],
            ['gesturechange', 0.5],
          ] as const) {
            const r = e.getBoundingClientRect();
            e.dispatchEvent(
              Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
                scale,
                clientX: r.x + 50,
                clientY: r.y + 50,
              }),
            );
          }
        });
        await p.waitForFunction(
          (w) =>
            !document.querySelector('[data-testid="zoom-level"]')?.textContent?.includes(`${w}%`),
          wheeled,
        );
        check(Math.abs((await level()) - wheeled / 2) <= 1, `a pinch gave ${await level()}%`);

        // a resized window keeps the level
        const pinched = await level();
        await p.setViewportSize({ width: 1100, height: 800 });
        await settle(p);
        check((await level()) === pinched, 'a resize changed the zoom');
        await p.setViewportSize({ width: 1440, height: 900 });
        await settle(p);

        // keys: on a card of the diagram, not in the editor
        await p.locator('.md-stage-canvas [tabindex="0"]').first().focus();
        await p.keyboard.press('0');
        await settle(p);
        check((await level()) === fitted, `0 gave ${await level()}%, not the fitted ${fitted}%`);
        await p.keyboard.press('+');
        check((await level()) > fitted, '+ did not zoom in');
        await p.keyboard.press('-');
        await p.keyboard.press('-');
        const keyed = await level();
        check(keyed < fitted, '- did not zoom out');
        await p.keyboard.press('Control+0');
        check((await level()) === keyed, "ctrl + 0 is the browser's");
        await p.locator('.cm-content').click();
        await p.keyboard.type('-0=');
        check((await level()) === keyed, 'typing in the editor zoomed');
        // at a limit the button says so and keeps the focus
        await button('Zoom out').focus();
        for (let i = 0; i < 12; i++) await p.keyboard.press('Enter');
        check((await level()) === 25, 'no lower limit');
        check((await button('Zoom out').getAttribute('aria-disabled')) === 'true', 'not disabled');
        check(
          await button('Zoom out').evaluate((e) => e === document.activeElement),
          'the focus was lost',
        );
        await button('Fit').click();
        await settle(p);
        check((await level()) === fitted, 'Fit did not fit');
        await c.close();
      },
    );

    await step('zoom: nothing to draw, repeated presses, a preview, a narrow toolbar', async () => {
      const c = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const p = await open(c, base);
      const level = () => p.getByTestId('zoom-level').textContent();
      const button = (name: string) =>
        p.locator('.diagram-tools').getByRole('button', { name, exact: true });
      // a script string: the number of ctrl + wheel events left to the browser, and of announcements
      await p.evaluate(`(() => {
        window.__zoomed = 0;
        window.__said = 0;
        window.addEventListener('wheel', (e) => { if (e.ctrlKey && !e.defaultPrevented) window.__zoomed++; });
        new MutationObserver(() => window.__said++).observe(
          document.querySelector('.zoom-controls [role="status"]'),
          { childList: true, subtree: true, characterData: true });
      })()`);
      const ctrlWheel = async (over: string) => {
        const box = await p.locator(over).first().boundingBox();
        check(box, `no ${over}`);
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.keyboard.down('Control');
        await p.mouse.wheel(0, 100);
        await p.keyboard.up('Control');
        await p.evaluate(
          'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
        );
        check(
          (await p.evaluate('window.__zoomed')) === 0,
          `ctrl + wheel over ${over} zooms the page`,
        );
      };

      // nothing to draw: no zooming, by button, key or wheel
      await setSource(p, 'pass\n');
      await runAndWait(p);
      await p.getByTestId('nothing-to-draw').waitFor({ timeout: 5000 });
      for (const name of ['Zoom in', 'Zoom out', 'Fit'])
        check(
          (await button(name).getAttribute('aria-disabled')) === 'true',
          `${name} is live with nothing drawn`,
        );
      await button('Zoom in').click({ force: true });
      await p.keyboard.press('-');
      await ctrlWheel('.twopane-host');
      check(
        (await level())?.includes('100%'),
        `with nothing drawn the level became ${await level()}`,
      );

      // the same words are announced again
      await setSource(p, program('notebook.py'));
      await runToEnd(p);
      await gotoStep(p, (await stepCount(p)).m - 2);
      await settle(p);
      check((await level())?.includes('100%'), `the next run opened at ${await level()}`);
      const said = () => p.evaluate('window.__said') as Promise<number>;
      await button('Fit').click();
      await ctrlWheel('.md-twopane .md-stage');
      const before = await said();
      await button('Fit').click();
      await p.waitForFunction(`window.__said > ${before}`, undefined, { timeout: 5000 });

      // a pinned preview over the diagram
      let at: { x: number; y: number } | null = null;
      for (let k = 0; k < 8 && !at; k++) at = await pointOnEdge(p, k);
      check(at, 'no wire is in view');
      await p.mouse.move(at.x, at.y);
      await p.mouse.click(at.x, at.y);
      await p.locator('.pv-popover.pinned').waitFor({ timeout: 5000 });
      await ctrlWheel('.pv-popover.pinned');
      await p.keyboard.press('Escape');

      // zoomed and scrolled, nothing of the drawing shows above or beside the sentence
      for (let i = 0; i < 12 && !(await level())?.includes('300%'); i++)
        await button('Zoom in').click();
      const bare = (await p.evaluate(`(() => {
        const sec = document.querySelector('.md-twopane .md-stage');
        sec.scrollTo(200, 200);
        const s = sec.getBoundingClientRect(), head = sec.querySelector('.stage-head');
        const h = head.getBoundingClientRect();
        const right = s.left + sec.clientLeft + sec.clientWidth;
        return [[s.left + 12, s.top + 3], [right - 3, s.top + 12], [right - 3, h.bottom - 3]]
          .filter(([x, y]) => !head.contains(document.elementFromPoint(x, y))).length;
      })()`)) as number;
      check(bare === 0, `the drawing shows beside the sentence at ${bare} of 3 points`);
      await shot(p, '14-zoom-300-head');

      // the narrowest diagram: the toolbar keeps one row and its width while a run goes
      await p.setViewportSize({ width: 768, height: 1024 });
      const divider = p.getByRole('separator', { name: 'Resize code and diagram' });
      await divider.focus();
      for (let i = 0; i < 40; i++) await p.keyboard.press('ArrowRight');
      const tools = () =>
        p
          .locator('.diagram-tools')
          .evaluate((e) => [e.clientHeight, e.scrollWidth - e.clientWidth, e.clientWidth]);
      const [idle = 0] = await tools();
      await setSource(p, 'while True:\n    pass\n');
      await runButton(p).click();
      await p.locator('.run-status').waitFor({ timeout: 5000 });
      const [busy = 0, over = 0, width = 0] = await tools();
      await shot(p, '15-toolbar-768');
      check(over <= 0, `the toolbar of ${width} px overflows by ${over} px`);
      check(busy === idle, `the toolbar went from ${idle} to ${busy} px when the run started`);
      await stopButton(p).click();
      await c.close();
    });

    await step('temporary: its chip opens into a card and folds again', async () => {
      const c = await browser.newContext({ viewport: VIEWPORT });
      const p = await open(c, base);
      const errors: string[] = [];
      p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await setSource(p, program('notebook.py'));
      await runAndWait(p);
      const { m } = await stepCount(p);
      const toggle = p.locator('.md-stage-canvas .md-chip-toggle').first();
      await p.locator('.md-stage-canvas .md-card').first().waitFor({ timeout: 10_000 });
      for (let n = 1; n <= m && !(await toggle.count()); n++) await gotoStep(p, n);
      check(await toggle.count(), 'no temporary at any step');
      await settle(p);
      const at = (await stepCount(p)).n;
      const expanded = () => toggle.getAttribute('aria-expanded');
      const focused = () => toggle.evaluate((b) => b === document.activeElement);
      const box = p.locator('.md-stage-canvas .md-chip-body g.md-node[data-node]').first();
      const shelf = () =>
        p
          .locator('.md-shelf .md-slot:not([hidden])')
          .evaluateAll((l) =>
            l.map((e) => `${e.getBoundingClientRect().x},${e.getBoundingClientRect().y}`).join(' '),
          );
      /** The whole card is inside the drawing's pane, below the sentence. */
      const inView = async () => {
        await settle(p);
        return p.evaluate(`(() => {
          const card = document.querySelector('.md-stage-canvas .md-chip-open').getBoundingClientRect();
          const sec = document.querySelector('.md-twopane .md-stage');
          const s = sec.getBoundingClientRect();
          const top = s.top + sec.querySelector('.stage-head').offsetHeight - 8;
          return card.top >= top && card.bottom <= s.bottom + 1 && card.left >= s.left &&
            card.right <= s.right + 1;
        })()`);
      };
      const slots = await shelf();
      const first = () =>
        p
          .locator('.md-stage-canvas > .md-card')
          .first()
          .evaluate((e) => JSON.stringify(e.getBoundingClientRect()));
      const input = await first();
      check((await expanded()) === 'false', 'a chip does not say it is folded');
      await toggle.click();
      check((await expanded()) === 'true', 'a click did not open the card');
      check(await focused(), 'focus left the control on opening');
      await box.waitFor({ timeout: 5000 });
      check(await inView(), 'the opened card is not in view');
      check((await stepCount(p)).n === at, 'opening changed the step');
      check((await shelf()) === slots, 'opening moved the shelf');
      check((await first()) === input, 'opening moved the card before the temporary');
      await shotBothThemes(p, '20-temporary-card');
      await p.keyboard.press('Enter');
      check((await expanded()) === 'false', 'Enter did not fold');
      check(await focused(), 'focus left the control on folding');
      await p.keyboard.press(' ');
      check((await expanded()) === 'true', 'Space did not open');
      await settle(p);
      // the box of the card: its attribute panel, like any object's
      await p.keyboard.press('ArrowRight');
      check(await box.evaluate((g) => g === document.activeElement), '→ did not reach the box');
      await p.keyboard.press('i');
      const panel = p.getByRole('complementary', { name: /^Attributes of temporary/ });
      await panel.waitFor({ timeout: 5000 });
      await p.getByRole('button', { name: 'Close attributes panel' }).click();
      await panel.waitFor({ state: 'detached' });
      // it stays open while stepping
      await gotoStep(p, at === m ? at - 1 : at + 1);
      await gotoStep(p, at);
      await settle(p);
      check((await expanded()) === 'true', 'the card folded by stepping');
      // zoomed in: folding and opening again leaves the card in view
      const zoomIn = p
        .locator('.diagram-tools')
        .getByRole('button', { name: 'Zoom in', exact: true });
      for (let k = 0; k < 2; k++) await zoomIn.click();
      await toggle.click();
      await settle(p);
      await toggle.click();
      check(await inView(), 'zoomed in, the opened card is not in view');
      // a new run folds everything
      await runAndWait(p);
      await gotoStep(p, at);
      await settle(p);
      check((await expanded()) === 'false', 'a new run kept a card open');
      check(errors.length === 0, `console errors: ${errors.join(' | ')}`);
      await c.close();
    });

    await step('no request left the page origin', async () => {
      check(offOrigin.length === 0, `requests off origin: ${[...new Set(offOrigin)].join(', ')}`);
    });
  } finally {
    await browser.close();
    stopPreview(preview);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length} of ${results.length} checks passed. Screenshots: ${SHOTS}`,
  );
  for (const f of failed) console.log(`  FAILED: ${f.name}: ${f.note}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
