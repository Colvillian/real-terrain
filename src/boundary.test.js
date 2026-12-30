// Boundary rule: src/core/ and src/plugins/ must never reference MapLibre,
// the DOM, or window. Scans every .js file in those directories.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const FORBIDDEN = /\bwindow\b|\bdocument\b|maplibre|ImageData|createElement|requestAnimationFrame/i;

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