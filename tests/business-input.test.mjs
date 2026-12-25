import assert from 'node:assert/strict';
import { calculate } from '../public/calc.js';
import { toFields, fromFields, validField } from '../public/sync.js';

const settings = { normal: 'private', holiday: 'private', fuelPrice: 170, commuteDistance: 20, commuteAdjustment: true };
const sum = r => [...r].reduce((s, [, v]) => s + (v.private ?? 0), 0);
const plain = r => JSON.parse(JSON.stringify([...r]));

// 12/18〜12/20（通常日は私用走行）。12/18は通勤の日
const days = extra => ({
  '2025-12-18': { start: 930, commuteSelected: true, ...(extra[18] ?? {}) },
  '2025-12-19': { start: 950, ...(extra[19] ?? {}) },
  '2025-12-20': { start: 1000, commuteSelected: true, ...(extra[20] ?? {}) },
  '2025-12-21': { start: 1020 }
});

// 空欄（未入力・null）は今までと同じ
const base = calculate(days({}), settings);
assert.deepEqual(plain(calculate(days({ 20: { businessInput: null } }), settings)), plain(base));
assert.ok([...base].every(([, v]) => v.recalcStart === undefined && v.recalcReturning === undefined && v.manualBusiness === undefined));

// ご依頼の例：12/20（出発1000・通勤20・帰着1020・業務0）に業務走行20を手入力
const r = calculate(days({ 20: { businessInput: 20 } }), settings);
const d20 = r.get('2025-12-20');
assert.equal(d20.business, 20);                    // 業務走行は入力値のまま（通勤とは別）
assert.equal(d20.commute, 20);
assert.equal(d20.returning, 1020);                 // 帰着距離は変えない
assert.equal(d20.recalcStart, 980);                // 1020 − 20 − 20
assert.equal(d20.recalcReturning, undefined);
// 私用走行 20/50/20 のうち 20 を按分 → 5, 11, 4（同じ端数は日付が早い日が先）、続いて通勤の不足20を最も多い日（12/19）から差し引く
assert.equal(r.get('2025-12-18').private, 15);
assert.equal(r.get('2025-12-19').private, 19);
assert.equal(d20.private, 16);
// 12/19：帰着980（元は1000）、出発 ＝ 980 − 私用19 − 業務0 ＝ 961
assert.equal(r.get('2025-12-19').recalcReturning, 980);
assert.equal(r.get('2025-12-19').recalcStart, 961);
// 12/18（通勤の日）：帰着961、出発 ＝ 961 − 通勤20 − 業務0 ＝ 941
assert.equal(r.get('2025-12-18').recalcReturning, 961);
assert.equal(r.get('2025-12-18').recalcStart, 941);
// 後の日は変えない
assert.equal(r.get('2025-12-21').recalcStart, undefined);
assert.equal(r.get('2025-12-21').recalcReturning, undefined);
// 保存値は変えない
const input = days({ 20: { businessInput: 20 } });
calculate(input, settings);
assert.equal(input['2025-12-20'].start, 1000);

// 入力した距離の全部を私用走行の月合計から差し引く（通勤の差引を除く）：通勤なしの設定で確認
const noCommute = { ...settings, commuteDistance: 0 };
for (let km = 1; km <= 90; km++) {
  const x = calculate(days({ 20: { businessInput: km } }), noCommute);
  assert.equal(90 - sum(x), km, 'km=' + km);
}
// 超過分は未調整
const over = calculate(days({ 20: { businessInput: 200 } }), noCommute);
const adj = over.businessInputAdjustments.get('2025-12');
assert.deepEqual({ requested: adj.requested, applied: adj.applied, remaining: adj.remaining }, { requested: 200, applied: 90, remaining: 110 });
assert.equal(sum(over), 0);

// 差分調整OFFでも、手入力した日には通勤の不足分を業務に足さない
const off = calculate(days({ 20: { businessInput: 20 } }), { ...settings, commuteAdjustment: false });
assert.equal(off.get('2025-12-20').business, 20);
assert.equal(off.get('2025-12-20').shortageAdded, 0);

// 手入力が複数日：合算して按分し、日ごとに遡る
const two = calculate(days({ 19: { businessInput: 10 }, 20: { businessInput: 20 } }), noCommute);
assert.equal(two.businessInputAdjustments.get('2025-12').requested, 30);
assert.equal(90 - sum(two), 30);
assert.equal(two.get('2025-12-20').recalcStart, 1020 - 0 - 20);
assert.equal(two.get('2025-12-19').returning, 1000);

// 前の月は変えない・月の最初の日に手入力しても前の日は変えない
const nov = { '2025-11-30': { start: 900 }, '2025-12-01': { start: 950, businessInput: 5 }, '2025-12-02': { start: 1000 } };
const rn = calculate(nov, noCommute);
assert.equal(rn.get('2025-11-30').recalcReturning, undefined);
assert.equal(rn.get('2025-12-01').recalcStart, 1000 - 0 - 5);

// 休日は従来の holidayBusiness（businessInput は無視）
const hol = calculate(days({ 19: { holiday: true, businessInput: 5 } }), noCommute);
assert.equal(hol.get('2025-12-19').manualBusiness, undefined);

// 保存形式
assert.ok(validField('record:2025-12-20:businessInput', 20));
assert.ok(validField('record:2025-12-20:businessInput', null));
assert.ok(!validField('record:2025-12-20:businessInput', -1));
assert.ok(!validField('record:2025-12-20:businessInput', 1.5));
assert.equal(toFields({ records: { '2025-12-20': { businessInput: 20 } }, settings: {} })['record:2025-12-20:businessInput'], 20);
assert.equal(fromFields({ 'record:2025-12-20:businessInput': 20 }, 'table').records['2025-12-20'].businessInput, 20);
console.log('business-input.test: OK');
