import assert from 'node:assert/strict';
import { calculate } from '../public/calc.js';
import { toFields, fromFields, validField, stateValues, parseBackup } from '../public/sync.js';

// 12/1〜12/5：私用 10, 20, 30, 0(業務のみ) の日。業務=0 なので通勤は不足扱いにならない（commute未選択）
function build(privates) {
  const records = {}; let meter = 1000;
  privates.forEach((p, i) => { records['2026-12-0' + (i + 1)] = { start: meter, split: { business: 0, private: p } }; meter += p; });
  records['2026-12-0' + (privates.length + 1)] = { start: meter };
  return records;
}
const settings = { normal: 'business', holiday: 'private', fuelPrice: 170, commuteDistance: 0, commuteAdjustment: true };
const priv = (r, d) => r.get('2026-12-0' + d).private;
const sum = r => [...r].reduce((s, [, v]) => s + (v.private ?? 0), 0);

// 空欄・0・未指定は現行と同じ
const records = build([10, 20, 30]);
const base = calculate(records, settings);
for (const adj of [undefined, {}, { '2026-12': 0 }, { '2026-12': null }]) {
  assert.deepEqual(JSON.parse(JSON.stringify([...calculate(records, settings, adj)])), JSON.parse(JSON.stringify([...base])));
}

// 按分：6km を 10:20:30 に → 1:2:3 でちょうど
let r = calculate(records, settings, { '2026-12': 6 });
assert.deepEqual([priv(r, 1), priv(r, 2), priv(r, 3)], [9, 18, 27]);
assert.equal(r.distanceAdjustments.get('2026-12').applied, 6);

// 端数：10km を 10:20:30(計60) → 1.67, 3.33, 5.00 → 2,3,5（合計10）
r = calculate(records, settings, { '2026-12': 10 });
assert.deepEqual([10 - priv(r, 1), 20 - priv(r, 2), 30 - priv(r, 3)], [2, 3, 5]);
// 合計が必ず入力値に一致
for (let km = 1; km <= 60; km++) {
  const x = calculate(records, settings, { '2026-12': km });
  assert.equal(60 - sum(x), km, 'km=' + km);
}

// 同点の端数は日付が早い日から（10,10,10 に 1km）
r = calculate(build([10, 10, 10]), settings, { '2026-12': 1 });
assert.deepEqual([priv(r, 1), priv(r, 2), priv(r, 3)], [9, 10, 10]);

// 超過：合計を超えた分は未調整
r = calculate(records, settings, { '2026-12': 100 });
assert.equal(sum(r), 0);
assert.deepEqual({ ...r.distanceAdjustments.get('2026-12'), deductions: 0 }, { requested: 100, applied: 60, remaining: 40, deductions: 0 });

// 他の月には影響しない
r = calculate(records, settings, { '2026-11': 30 });
assert.equal(sum(r), 60);

// 通勤差分調整との組み合わせ：業務5・私用の日に通勤20 → 不足15。ONなら按分後の私用から最大日に差引
const rc = {
  '2026-12-01': { start: 1000, split: { business: 5, private: 25 }, commuteSelected: true },
  '2026-12-02': { start: 1030, split: { business: 0, private: 15 } },
  '2026-12-03': { start: 1045 }
};
const sc = { ...settings, commuteDistance: 20 };
r = calculate(rc, sc, { '2026-12': 10 });          // 私用40 → 6.25, 3.75 → 6,4（端数は大きい方）
assert.equal(r.get('2026-12-01').distanceDeduction, 6);
assert.equal(r.get('2026-12-02').distanceDeduction, 4);
assert.equal(r.get('2026-12-01').private, 19 - 15);   // 25-6=19 から通勤不足15を差引
assert.equal(r.get('2026-12-02').private, 11);
assert.equal(r.get('2026-12-01').business, 0);
// OFF：私用は按分のみ、不足は業務に加算
r = calculate(rc, { ...sc, commuteAdjustment: false }, { '2026-12': 10 });
assert.equal(r.get('2026-12-01').private, 19);
assert.equal(r.get('2026-12-02').private, 11);
assert.equal(r.get('2026-12-01').business, 15);

// 同期：保存形式
const fields = toFields({ records: {}, settings: {}, monthAdjust: { '2026-12': 25, '2026-11': null } });
assert.equal(fields['month:2026-12:distanceAdjust'], 25);
assert.ok(validField('month:2026-12:distanceAdjust', 25));
assert.ok(validField('month:2026-12:distanceAdjust', null));
assert.ok(!validField('month:2026-13:distanceAdjust', 5));
assert.ok(!validField('month:2026-12:distanceAdjust', -1));
assert.ok(!validField('month:2026-12:distanceAdjust', 1.5));
const back = fromFields({ 'month:2026-12:distanceAdjust': 25 }, 'table');
assert.equal(back.monthAdjust['2026-12'], 25);
assert.deepEqual(fromFields({}, 'table').monthAdjust, {});
console.log('distance.test: OK');
