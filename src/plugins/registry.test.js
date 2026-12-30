import test from 'node:test';
import assert from 'node:assert/strict';
import { register, get, list, run } from './registry.js';

test('register/get/list/run round-trip', () => {
  const plugin = { id: `probe-${Math.random()}`, run: (patch, env) => ({ id: plugin.id, patch, env }) };
  register(plugin);
  assert.equal(get(plugin.id), plugin);
  assert.ok(list().includes(plugin));

  const patch = { width: 1, height: 1 };
  const env = { date: new Date('2026-10-15') };
  const out = run(plugin.id, patch, env);
  assert.equal(out.id, plugin.id);
  assert.equal(out.patch, patch);
  assert.equal(out.env, env);
});

test('run throws on an unknown id', () => {
  assert.throws(() => run('no-such-plugin', {}, {}), /unknown plugin/);
});

test('register rejects malformed plugins', () => {
  assert.throws(() => register(null), /id/);
  assert.throws(() => register({ id: 'x' }), /run/);
  assert.throws(() => register({ run() {} }), /id/);
});