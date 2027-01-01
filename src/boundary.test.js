// Boundary rules: src/core/ and src/plugins/ must never reference MapLibre,
// the DOM, or window; every src/**/*.js file stays under 250 non-blank lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const FORBIDDEN = /\bwindow\b|\bdocument\b|maplibre|ImageData|createElement|requestAnimationFrame/i;
const MAX_LINES = 250;

function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? jsFiles(full) : entry.name.endsWith('.js') ? [full] : [];
  });
}

test('src/core and src/plugins are free of DOM/MapLibre/window references', () => {
  const offenders = [];
  for (const sub of ['core', 'plugins']) {
    for (const file of jsFiles(join(SRC, sub))) {
      const text = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '') // block comments
        .replace(/\/\/.*$/gm, '');        // line comments
      const m = text.match(FORBIDDEN);
      if (m) offenders.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('every src/**/*.js file stays under 250 non-blank lines', () => {
  const offenders = [];
  for (const file of jsFiles(SRC)) {
    const n = readFileSync(file, 'utf8')
      .split('\n').filter((line) => line.trim() !== '').length;
    if (n > MAX_LINES) offenders.push(`${file}: ${n}`);
  }
  assert.deepEqual(offenders, []);
});