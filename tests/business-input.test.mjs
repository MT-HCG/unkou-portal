import assert from 'node:assert/strict';
import { calculate } from '../public/calc.js';
import { toFields, fromFields, validField } from '../public/sync.js';

const settings = { normal: 'private', holiday: 'private', fuelPrice: 170, commuteDistance: 20, commuteAdjustment: true };
const plain = r => JSON.parse(JSON.stringify([...r]));

// 12/18〜12/21（通常日は私用走行）。12/18と12/20は通勤の日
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
assert.equal(d20.private, 0);
assert.equal(d20.returning, 1020);                 // 帰着距離は変えない
assert.equal(d20.recalcStart, 980);                // 1020 − 20 − 20
// 差し引く分 ＝ 通勤20＋手入力20−元の走行20 ＝ 20。12/18（私用20）と12/19（私用50）から均等に10kmずつ
const adj = r.businessInputAdjustments.get('2025-12');
assert.deepEqual({ requested: adj.requested, applied: adj.applied, remaining: adj.remaining }, { requested: 20, applied: 20, remaining: 0 });
assert.deepEqual(adj.deductions, [{ date: '2025-12-18', deduction: 10 }, { date: '2025-12-19', deduction: 10 }]);
// 12/19：帰着980、出発 ＝ 980 −（50−10）＝ 940。12/18は月の最初の日なので出発は930のまま（再計算しない）で、帰着が940
assert.equal(r.get('2025-12-19').recalcReturning, 980);
assert.equal(r.get('2025-12-19').recalcStart, 940);
assert.equal(r.get('2025-12-18').recalcReturning, 940);
assert.equal(r.get('2025-12-18').recalcStart, undefined);      // 月の最初の日の出発距離は固定
assert.equal(940 - (r.get('2025-12-18').totalDistance - 10), 930); // 固定の出発距離とちょうどつながる
// 後の日は変えない
assert.equal(r.get('2025-12-21').recalcStart, undefined);
assert.equal(r.get('2025-12-21').recalcReturning, undefined);
// 保存値は変えない
const input = days({ 20: { businessInput: 20 } });
calculate(input, settings);
assert.equal(input['2025-12-20'].start, 1000);

// 均等（上限付き）：私用 10 と 50 から 20 → 10, 10 ／ 私用 5 と 50 から 20 → 5, 15 ／ 割り切れない 21（30,30）→ 11, 10
const mk = (p1, p2, input, extra = {}) => ({
  '2025-12-01': { start: 1000, split: { business: 0, private: p1 } },
  '2025-12-02': { start: 1000 + p1, split: { business: 0, private: p2 } },
  '2025-12-03': { start: 1000 + p1 + p2, businessInput: input, ...extra },
  '2025-12-04': { start: 1000 + p1 + p2 + 20 }
});
const noCommute = { ...settings, commuteDistance: 0 };
const ded = (p1, p2, input) => calculate(mk(p1, p2, input), noCommute).businessInputAdjustments.get('2025-12').deductions;
assert.deepEqual(ded(10, 50, 40), [{ date: '2025-12-01', deduction: 10 }, { date: '2025-12-02', deduction: 10 }]);   // need=40−20=20
assert.deepEqual(ded(5, 50, 40), [{ date: '2025-12-01', deduction: 5 }, { date: '2025-12-02', deduction: 15 }]);
assert.deepEqual(ded(30, 30, 41), [{ date: '2025-12-01', deduction: 11 }, { date: '2025-12-02', deduction: 10 }]);

// 差し引く分の合計は必要額とぴったり合う。月の1日目の出発距離とつながる
for (let input = 21; input <= 80; input++) {
  const x = calculate(mk(30, 30, input), noCommute);
  const a = x.businessInputAdjustments.get('2025-12');
  assert.equal(a.applied, input - 20);
  assert.equal(a.remaining, 0);
  const d1 = x.get('2025-12-01');
  assert.equal(d1.recalcReturning - (d1.totalDistance - d1.businessInputDeduction), 1000, 'input=' + input);
}

// 前の日の私用走行が足りない：差し引ける分だけ引いて、足りない分は未調整
const short = calculate(mk(5, 5, 100), noCommute).businessInputAdjustments.get('2025-12');
assert.deepEqual({ requested: short.requested, applied: short.applied, remaining: short.remaining }, { requested: 80, applied: 10, remaining: 70 });

// need が 0 以下（元の走行が通勤＋手入力より大きい）：差し引かず、余りは私用走行に残す・出発距離は変えない
const roomy = calculate(mk(30, 30, 5, { split: { business: 0, private: 50 } }), noCommute);
assert.equal(roomy.get('2025-12-03').business, 5);
assert.equal(roomy.get('2025-12-03').private, 45);
assert.equal(roomy.get('2025-12-03').recalcStart, undefined);
assert.equal(roomy.businessInputAdjustments.size, 0);

// 差分調整OFFでも、手入力した日には通勤の不足分を業務に足さない
const off = calculate(days({ 20: { businessInput: 20 } }), { ...settings, commuteAdjustment: false });
assert.equal(off.get('2025-12-20').business, 20);
assert.equal(off.get('2025-12-20').shortageAdded, 0);

// 手入力が複数日：それぞれ、直前の手入力の日（なければ月の最初の日）から前日までの私用走行から引く
const multi = calculate({
  '2025-12-01': { start: 1000, split: { business: 0, private: 20 } },
  '2025-12-02': { start: 1020, split: { business: 0, private: 20 } },
  '2025-12-03': { start: 1040, businessInput: 30 },                              // 元の走行20 → need 10、12/1〜12/2から
  '2025-12-04': { start: 1060, split: { business: 0, private: 20 } },
  '2025-12-05': { start: 1080, businessInput: 40 },                              // 元の走行20 → need 20、12/4だけから
  '2025-12-06': { start: 1100 }
}, noCommute);
assert.deepEqual(multi.businessInputAdjustments.get('2025-12').deductions,
  [{ date: '2025-12-01', deduction: 5 }, { date: '2025-12-02', deduction: 5 }, { date: '2025-12-04', deduction: 20 }]);
assert.equal(multi.businessInputAdjustments.get('2025-12').remaining, 0);
assert.equal(multi.get('2025-12-03').recalcStart, 1060 - 0 - 30);
assert.equal(multi.get('2025-12-05').recalcStart, 1100 - 0 - 40);
assert.equal(multi.get('2025-12-04').recalcStart, undefined);                    // 手入力した日の次の日の出発は固定

// 月の最初の日に手入力：出発は固定、差し引けないので未調整
const first = calculate({ '2025-12-01': { start: 1000, businessInput: 30 }, '2025-12-02': { start: 1020 } }, noCommute);
assert.equal(first.get('2025-12-01').recalcStart, undefined);
assert.equal(first.businessInputAdjustments.get('2025-12').remaining, 10);

// 休日も同じ手入力。以前の holidayBusiness は休日の手入力として引き継ぐ
const hol = calculate(days({ 19: { holiday: true, businessInput: 5 } }), noCommute);
assert.equal(hol.get('2025-12-19').manualBusiness, true);
assert.equal(hol.get('2025-12-19').business, 5);
const old = calculate(days({ 19: { holiday: true, holidayBusiness: 5 } }), noCommute);
assert.equal(old.get('2025-12-19').manualBusiness, true);
assert.equal(old.get('2025-12-19').business, 5);
const nonHoliday = calculate(days({ 19: { holidayBusiness: 5 } }), noCommute);   // 休日でない日の古い値は無視
assert.equal(nonHoliday.get('2025-12-19').manualBusiness, undefined);

// 保存形式
assert.ok(validField('record:2025-12-20:businessInput', 20));
assert.ok(validField('record:2025-12-20:businessInput', null));
assert.ok(!validField('record:2025-12-20:businessInput', -1));
assert.ok(!validField('record:2025-12-20:businessInput', 1.5));
assert.equal(toFields({ records: { '2025-12-20': { businessInput: 20 } }, settings: {} })['record:2025-12-20:businessInput'], 20);
assert.equal(fromFields({ 'record:2025-12-20:businessInput': 20 }, 'table').records['2025-12-20'].businessInput, 20);
console.log('business-input.test: OK');
