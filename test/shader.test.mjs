// The light of the shader: the hours of the day and what the weather takes away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_S, hourAt, overcast } from '../public/shader.js';

test('a whole day goes through all lights and joins at its ends', () => {
  assert.deepEqual(hourAt('cycle', 0), hourAt('day', 0));
  assert.deepEqual(hourAt('cycle', DAY_S * 0.54), hourAt('sunset', 0));
  assert.deepEqual(hourAt('cycle', DAY_S * 0.75), hourAt('night', 0));
  let last = hourAt('cycle', 0);
  for (let s = 1; s <= DAY_S; s++) {
    const now = hourAt('cycle', s);
    now.light.forEach((v, i) => assert.ok(Math.abs(v - last.light[i]) < 0.03, `a jump at ${s} s`));
    last = now;
  }
});

test('clouds hide some of the sun, a storm most of it', () => {
  const none = { clear: 0, clouds: 0, rain: 0, storm: 0, snow: 0, fog: 0 };
  assert.equal(overcast({ ...none, clear: 1 }), 0);
  assert.ok(overcast({ ...none, clouds: 1 }) < overcast({ ...none, storm: 1 }));
  assert.ok(overcast({ clear: 0, clouds: 1, rain: 1, storm: 1, snow: 1, fog: 1 }) <= 1);
});
