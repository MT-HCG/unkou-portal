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

// ---- 業務走行の手入力（businessInput）：入力値の全部を月の私用走行から按分して差し引く ----
{
  const s = { normal: 'business', holiday: 'private', fuelPrice: 170, commuteDistance: 0, commuteAdjustment: true };
  const mk = extra => ({
    '2026-12-01': { start: 1000, split: { business: 0, private: 10 }, ...(extra[1] ?? {}) },
    '2026-12-02': { start: 1010, split: { business: 0, private: 20 }, ...(extra[2] ?? {}) },
    '2026-12-03': { start: 1030, split: { business: 0, private: 30 }, ...(extra[3] ?? {}) },
    '2026-12-04': { start: 1060 },
    '2026-12-05': { start: 1070 }
  });
  const none = calculate(mk({}), s);
  assert.deepEqual(JSON.parse(JSON.stringify([...calculate(mk({ 2: { businessInput: null } }), s)])), JSON.parse(JSON.stringify([...none])));

  // 2日目に30：私用60に対し 10:20:30 で按分 → 5, 10, 15（手入力した日も対象）
  let r = calculate(mk({ 2: { businessInput: 30 } }), s);
  assert.equal(r.get('2026-12-02').business, 30);
  assert.deepEqual([priv(r, 1), priv(r, 2), priv(r, 3)], [5, 10, 15]);
  const a = r.businessInputAdjustments.get('2026-12');
  assert.deepEqual({ requested: a.requested, applied: a.applied, remaining: a.remaining }, { requested: 30, applied: 30, remaining: 0 });
  assert.equal(sum(r), 30);
  // 再計算：2日目の出発 ＝ 帰着1030（変更しない）＋通勤0＋業務30 ＝ 1060。1日目の帰着 ＝ 1060、出発 ＝ 1060＋私用5＋業務0 ＝ 1065
  assert.equal(r.get('2026-12-02').recalcStart, 1060);
  assert.equal(r.get('2026-12-02').recalcReturning, undefined);   // 手入力した日の帰着は変更しない
  assert.equal(r.get('2026-12-01').recalcReturning, 1060);
  assert.equal(r.get('2026-12-01').recalcStart, 1065);
  for (const d of ['03', '04', '05']) {                            // 手入力した日より後は変えない
    assert.equal(r.get('2026-12-' + d).recalcStart, undefined);
    assert.equal(r.get('2026-12-' + d).recalcReturning, undefined);
  }
  // 通勤を選んだ日：出発 ＝ 帰着 ＋ 通勤 ＋ 業務。前の日の出発は、通勤を選んでいなければ私用を足す
  r = calculate(mk({ 2: { businessInput: 30, commuteSelected: true } }), { ...s, commuteDistance: 20 });
  assert.equal(r.get('2026-12-02').recalcStart, 1030 + 20 + 30);
  assert.equal(r.get('2026-12-01').recalcReturning, 1080);
  assert.equal(r.get('2026-12-01').recalcStart, 1085);
  // 前の日が通勤の日：通勤距離を足す（私用は足さない）
  r = calculate(mk({ 1: { commuteSelected: true }, 2: { businessInput: 30 } }), { ...s, commuteDistance: 20 });
  assert.equal(r.get('2026-12-01').recalcStart, 1060 + 20);
  // 遡って月の最初の日まで：3日目に手入力 → 2日目 → 1日目
  r = calculate(mk({ 3: { businessInput: 30 } }), s);              // 私用 10,20,30 に30按分 → 5,10,15
  assert.equal(r.get('2026-12-03').recalcStart, 1060 + 30);          // 3日目の帰着（=12/4出発）1060 ＋ 30
  assert.equal(r.get('2026-12-02').recalcReturning, 1090);
  assert.equal(r.get('2026-12-02').recalcStart, 1090 + 10);
  assert.equal(r.get('2026-12-01').recalcReturning, 1100);
  assert.equal(r.get('2026-12-01').recalcStart, 1105);
  // 手入力が連続する日：手入力した日の帰着は変更しない
  r = calculate(mk({ 1: { businessInput: 5 }, 2: { businessInput: 30 } }), s);
  assert.equal(r.get('2026-12-01').recalcReturning, undefined);
  assert.equal(r.get('2026-12-01').recalcStart, 1010 + 5);
  assert.equal(r.get('2026-12-02').recalcStart, 1060);

  // 端数：2日目に10 → 私用 10,20,30 に 10km → 1.67, 3.33, 5 → 2, 3, 5
  r = calculate(mk({ 2: { businessInput: 10 } }), s);
  assert.deepEqual([10 - priv(r, 1), 20 - priv(r, 2), 30 - priv(r, 3)], [2, 3, 5]);
  for (let km = 1; km <= 60; km++) assert.equal(60 - sum(calculate(mk({ 2: { businessInput: km } }), s)), km, 'km=' + km);

  // 不足：私用の月合計を超える分は未調整（すべて0、月末の帰着距離に残りがずれる）
  r = calculate(mk({ 2: { businessInput: 100 } }), s);
  const b = r.businessInputAdjustments.get('2026-12');
  assert.deepEqual({ applied: b.applied, remaining: b.remaining }, { applied: 60, remaining: 40 });
  assert.equal(sum(r), 0);

  // 複数日の手入力は合算して按分
  r = calculate(mk({ 1: { businessInput: 6 }, 3: { businessInput: 6 } }), s);
  assert.equal(r.businessInputAdjustments.get('2026-12').requested, 12);
  assert.equal(60 - sum(r), 12);

  // 他の月には影響しない
  assert.equal(calculate(mk({}), s).businessInputAdjustments.size, 0);

  // 通勤の差分調整・走行距離調整との併用：手入力→距離調整→通勤の順
  r = calculate(mk({ 2: { businessInput: 30 } }), s, { '2026-12': 6 });   // 手入力後の私用 5,10,15（計30）→ 6km按分
  assert.equal(30 - sum(r), 6);

  // 休日は従来の holidayBusiness（businessInput は無視）
  r = calculate(mk({ 2: { holiday: true, businessInput: 5 } }), s);
  assert.equal(r.get('2026-12-02').manualBusiness, undefined);

  // 保存値は変えない
  const input = mk({ 2: { businessInput: 30 } });
  calculate(input, s);
  assert.equal(input['2026-12-02'].start, 1010);

  // 保存形式
  assert.ok(validField('record:2026-12-02:businessInput', 15));
  assert.ok(validField('record:2026-12-02:businessInput', null));
  assert.ok(!validField('record:2026-12-02:businessInput', -1));
  assert.equal(toFields({ records: { '2026-12-02': { businessInput: 15 } }, settings: {} })['record:2026-12-02:businessInput'], 15);
  console.log('business input test: OK');
}
