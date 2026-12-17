import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import ts from 'typescript';
const src = fs.readFileSync(new URL('../src/components/shared/DailyResult.tsx', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('const DAY'), src.indexOf('/** One bar a day'));
const { dailyChanges } = await import('data:text/javascript,' + encodeURIComponent(ts.transpileModule(body, { compilerOptions: { module: 'ESNext', target: 'ES2022' } }).outputText));
const D = 86400;
test('the change of each day, a day without a point changes nothing', () => {
  assert.deepEqual(dailyChanges([{ time: D + 5, value: 10 }, { time: D + 900, value: 14 }, { time: 2 * D + 1, value: 9 }, { time: 4 * D, value: 20 }]).map((d) => [d.day / D, d.change]), [[2, -5], [3, 0], [4, 11]]);
  assert.deepEqual(dailyChanges([{ time: D, value: 1 }]), []);
});
