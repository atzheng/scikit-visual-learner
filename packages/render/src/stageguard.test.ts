// @vitest-environment jsdom
// svl-waq: a layout that throws must not take the page down.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { buildGraph } from '@machines/log';
import type { EventLog } from '@machines/log';
import { mountTwoPane } from './twopane';

const broken = vi.hoisted(() => ({ now: false }));
vi.mock('./flow', async (original) => {
  const flow = await original<typeof import('./flow')>();
  return {
    ...flow,
    layoutFlow: (...args: Parameters<typeof flow.layoutFlow>) => {
      if (broken.now) throw new Error('injected');
      return flow.layoutFlow(...args);
    },
  };
});

test('a throw while planning shows the step in one row, logs it, and the next step works', async () => {
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../../fixtures/logs/golden_linreg.json',
  );
  const log = JSON.parse(readFileSync(path, 'utf8')) as EventLog;
  const model = buildGraph(log, { expanded: new Set() });
  const host = document.createElement('div');
  document.body.append(host);
  const tp = await mountTwoPane(host, model, log, { measure: (t) => t.length * 7 });
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const last = model.steps.length;
  broken.now = true;
  for (let s = 1; s <= last; s++) tp.setStep(s);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('laid out'), expect.any(Error));
  expect(tp.plan!.items.length).toBeGreaterThan(0);
  expect(tp.plan!.wires).toEqual([]);
  expect(tp.stageEl.querySelectorAll('.md-on-stage').length).toBeGreaterThan(0);
  broken.now = false;
  tp.setStep(last - 1);
  expect(tp.plan!.wires.length).toBeGreaterThan(0);
  error.mockRestore();
  tp.destroy();
  host.remove();
});
