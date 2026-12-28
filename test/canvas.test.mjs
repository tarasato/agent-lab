import test from 'node:test';
import assert from 'node:assert/strict';

const load = async (stored, tag) => {
  const kept = new Map(stored ? [['agentlab.noGpu', '1']] : []);
  globalThis.sessionStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  return { kept, ...await import('../public/canvas.js?' + tag) };
};
const asked = { getContext: (_, options) => options ?? null };

test('pictures that are painted once are painted by the processor', async (t) => {
  const { OffscreenCanvas } = globalThis;
  t.after(() => { globalThis.OffscreenCanvas = OffscreenCanvas; });
  globalThis.OffscreenCanvas = class { constructor(w, h) { Object.assign(this, { width: w, height: h }); } getContext(_, options) { return options; } };
  const { newPicture } = await load(false, 'a');
  const { cv, g } = newPicture(30, 20);
  assert.deepEqual([cv.width, cv.height, g], [30, 20, { willReadFrequently: true }]);
});
test('the graphics chip draws the screen until it fails three times within a minute', async () => {
  const first = await load(false, 'b');
  assert.equal(first.screenContext(asked), null);
  let gaveUp = 0;
  const lost = first.countLosses(() => { gaveUp++; });
  for (const at of [0, 30000, 70000]) lost(at);
  assert.deepEqual([gaveUp, first.kept.size], [0, 0]);
  lost(80000);
  assert.deepEqual([gaveUp, first.kept.get('agentlab.noGpu')], [1, '1']);
  const next = await load(true, 'c'); // after the reload
  assert.deepEqual(next.screenContext(asked), { willReadFrequently: true });
  const again = next.countLosses(() => { gaveUp++; });
  for (const at of [0, 1, 2, 3]) again(at);
  assert.equal(gaveUp, 1, 'no reload over and over');
});
