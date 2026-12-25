// 現行（ChatGPT版 公開版19）の app.js と、切り出した calc.js が同じ結果を返すことを確認する。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import * as mine from '../public/calc.js';

const src = readFileSync(new URL('./fixtures/original-app.js', import.meta.url), 'utf8');
const ctx = vm.createContext({});
const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
vm.runInContext(cut('function calculate(', 'function render(') + '\n' + cut('function monthlyTotals(', 'function updateFuelEconomy('), ctx);

let seed = 12345;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const pick = n => Math.floor(rnd() * n);
const norm = value => JSON.parse(JSON.stringify(value ?? null)); // 別realm(vm)のオブジェクトと比べるためJSON化
const plain = result => norm({
  rows: [...result].map(([k, v]) => { const { allocationInvalid, ...rest } = v; return [k, rest]; }),  // 休日入力の統合で廃止した allocationInvalid（常に false）は比較から除く
  adjustments: [...result.commuteAdjustments].map(([k, v]) => [k, v])
});

let cases = 0;
for (let n = 0; n < 3000; n++) {
  const records = {};
  let meter = 1000 + pick(500);
  for (const [monthKey, last] of [['2026-11', 30], ['2026-12', 31]]) {
    for (let day = 1; day <= last; day++) {
      if (rnd() < 0.25) continue;
      const row = {};
      if (rnd() < 0.9) { row.start = meter; meter += rnd() < 0.05 ? -pick(30) : pick(120); }
      if (rnd() < 0.3) row.holiday = true;
      if (rnd() < 0.5) row.commuteSelected = true;
      if (rnd() < 0.1) row.split = { business: pick(80), private: pick(80) };
      // 休日の業務走行入力は「業務手入力」に統合したため、原版との一致対象外
      if (rnd() < 0.15) { row.fuelOdometer = meter + pick(50); row.fuelLiters = pick(6000) / 100; }
      records[monthKey + '-' + String(day).padStart(2, '0')] = row;
    }
  }
  const settings = { commuteDistance: pick(5) * 20, normal: rnd() < 0.8 ? 'business' : 'private', holiday: rnd() < 0.8 ? 'private' : 'business', fuelPrice: rnd() < 0.2 ? null : 100 + pick(100), commuteAdjustment: [true, false, undefined][pick(3)] };
  const a = ctx.calculate(JSON.parse(JSON.stringify(records)), settings);
  const b = mine.calculate(JSON.parse(JSON.stringify(records)), settings);
  assert.deepEqual(plain(b), plain(a));
  for (const m of ['2026-11', '2026-12']) {
    assert.deepEqual(norm(mine.monthlyTotals(b, m, settings.fuelPrice)), norm(ctx.monthlyTotals(a, m, settings.fuelPrice)));
    assert.deepEqual(norm(mine.fuelEconomy(records, m)), norm(ctx.fuelEconomy(records, m)));
  }
  cases++;
}
console.log('equivalence.test: OK (' + cases + ' random datasets identical to the original)');
