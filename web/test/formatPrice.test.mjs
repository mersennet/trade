// Prices in the decimals their market trades in. The function is read from the source file:
// it has no imports, and the tests run without a build.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import ts from 'typescript';
const src = fs.readFileSync(new URL('../src/lib/utils.ts', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('export function formatPrice('), src.indexOf('export function formatPct'));
const mod = await import('data:text/javascript,' + encodeURIComponent(ts.transpileModule(body, { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText));
test('each market in its own steps', () => {
  const f = mod.formatPrice;
  assert.deepEqual([f(45160, 1), f(1408, 1), f(114.9, 100), f(56.25, 100), f(0.1017, 10000), f(2.1, 10000)], ['45,160', '1,408', '114.90', '56.25', '0.1017', '2.1000']);
  assert.equal(f(45123.5678, 1), '45,123.57', 'an average entry keeps two more decimals');
  assert.deepEqual([f(45160), f(1408), f(56.25), f(0.1017), f(114.95)], ['45,160', '1,408', '56.25', '0.1017', '114.95'], 'without the scale');
  assert.deepEqual([f(0), f(NaN), f(null)], ['-', '-', '-']);
});
