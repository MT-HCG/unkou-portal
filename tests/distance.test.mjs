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

// ---- 業務走行の手入力（businessInput） ----
{
  const s = { normal: 'business', holiday: 'private', fuelPrice: 170, commuteDistance: 0, commuteAdjustment: true };
  // 1日目:総10(業務0/私用10) 2日目:総20 3日目:総30 （すべて私用）
  const mk = extra => ({
    '2026-12-01': { start: 1000, split: { business: 0, private: 10 }, ...(extra[1] ?? {}) },
    '2026-12-02': { start: 1010, split: { business: 0, private: 20 }, ...(extra[2] ?? {}) },
    '2026-12-03': { start: 1030, split: { business: 0, private: 30 }, ...(extra[3] ?? {}) },
    '2026-12-04': { start: 1060 }
  });
  const none = calculate(mk({}), s);
  assert.deepEqual(JSON.parse(JSON.stringify([...calculate(mk({ 2: { businessInput: null } }), s)])), JSON.parse(JSON.stringify([...none])));

  // 総走行距離以内：その日の私用だけが変わる
  let r = calculate(mk({ 2: { businessInput: 15 } }), s);
  assert.equal(r.get('2026-12-02').business, 15);
  assert.equal(r.get('2026-12-02').private, 5);
  assert.equal(priv(r, 1), 10); assert.equal(priv(r, 3), 30);
  assert.equal(r.businessInputAdjustments.size, 1);
  assert.equal(r.businessInputAdjustments.get('2026-12').excess, 0);

  // 自動計算より小さい入力：私用に戻る（1日目が業務10の日として手入力0 → 私用10）
  const biz = { 1: { split: { business: 10, private: 0 } } };
  assert.equal(calculate(mk(biz), s).get('2026-12-01').private, 0);
  r = calculate(mk({ 1: { split: { business: 10, private: 0 }, businessInput: 4 } }), s);
  assert.equal(r.get('2026-12-01').business, 4);
  assert.equal(r.get('2026-12-01').private, 6);

  // 総走行距離を超える：その日の私用は0、超過分を他の日の私用から按分（2日目に超過10 → 1日目と3日目に 10:30 → 2.5, 7.5 → 3,7?）
  r = calculate(mk({ 2: { businessInput: 30 } }), s);   // 総20なので超過10。他の日の私用 10 と 30
  assert.equal(r.get('2026-12-02').business, 30);
  assert.equal(r.get('2026-12-02').private, 0);
  assert.equal(10 - priv(r, 1), 2); assert.equal(30 - priv(r, 3), 8);   // 2.5→(端数同じ0.5/0.5)で私用の大きい日が+1
  assert.equal(r.businessInputAdjustments.get('2026-12').applied, 10);
  // 合計：2日目の私用20が業務に回り、超過10を他の日から差引 → 60−20−10=30
  assert.equal(sum(r), 30);

  // 不足：他の日の私用を超える超過は未調整
  r = calculate(mk({ 2: { businessInput: 200 } }), s);
  const a = r.businessInputAdjustments.get('2026-12');
  assert.equal(a.excess, 180); assert.equal(a.applied, 40); assert.equal(a.remaining, 140);
  assert.equal(sum(r), 0);

  // 手入力した日どうしは按分の対象にならない
  r = calculate(mk({ 1: { businessInput: 10 }, 2: { businessInput: 40 } }), s);   // 2日目超過20、対象は3日目のみ
  assert.equal(r.get('2026-12-01').private, 0);
  assert.equal(priv(r, 3), 10);

  // 走行距離調整・通勤調整と併用：手入力→距離調整→通勤の順
  r = calculate(mk({ 2: { businessInput: 30 } }), s, { '2026-12': 8 });  // 手入力後の私用: 1日目8, 3日目22 計30 → 8kmを按分
  assert.equal(30 - sum(r), 8);

  // 休日は従来の holidayBusiness（businessInput は無視）
  r = calculate(mk({ 2: { holiday: true, businessInput: 5 } }), s);
  assert.equal(r.get('2026-12-02').manualBusiness, undefined);

  // 保存形式
  assert.ok(validField('record:2026-12-02:businessInput', 15));
  assert.ok(validField('record:2026-12-02:businessInput', null));
  assert.ok(!validField('record:2026-12-02:businessInput', -1));
  assert.equal(toFields({ records: { '2026-12-02': { businessInput: 15 } }, settings: {} })['record:2026-12-02:businessInput'], 15);
  console.log('business input test: OK');
}

// ---- 出発時距離・帰着距離の再計算 ----
{
  const s = { normal: 'business', holiday: 'private', fuelPrice: 170, commuteDistance: 0, commuteAdjustment: true };
  const rec = extra => ({
    '2026-12-01': { start: 1000, split: { business: 0, private: 10 } },
    '2026-12-02': { start: 1010, split: { business: 0, private: 20 }, ...extra },
    '2026-12-03': { start: 1030, split: { business: 0, private: 30 } },
    '2026-12-04': { start: 1060 },
    '2026-12-05': { start: 1070 }
  });
  // 手入力なし／総走行距離以内：再計算値は出ない
  let r = calculate(rec({}), s);
  assert.ok([...r].every(([, v]) => v.recalcStart === undefined && v.recalcReturning === undefined));
  r = calculate(rec({ businessInput: 15 }), s);
  assert.ok([...r].every(([, v]) => v.recalcStart === undefined && v.recalcReturning === undefined));
  // 2日目 30（総20）→ 超過10：1日目 -2, 2日目 +10, 3日目 -8
  r = calculate(rec({ businessInput: 30 }), s);
  assert.equal(r.get('2026-12-01').recalcStart, undefined);
  assert.equal(r.get('2026-12-01').recalcReturning, 1008);      // 1000+8
  assert.equal(r.get('2026-12-02').recalcStart, 1008);
  assert.equal(r.get('2026-12-02').recalcReturning, 1038);      // 1008+30
  assert.equal(r.get('2026-12-03').recalcStart, 1038);
  assert.equal(r.get('2026-12-03').recalcReturning, undefined); // 1038+22=1060 → 月末で元に戻る（元と同じなので持たない）
  assert.equal(r.get('2026-12-04').recalcStart, undefined);     // 以降はずれない
  assert.equal(r.get('2026-12-04').recalcReturning, undefined);
  // 未調整が残る場合：残り分だけ月末の帰着距離がずれる（翌日以降へは持ち越さない）
  r = calculate(rec({ businessInput: 200 }), s);     // 超過180、他の日40まで → 未調整140
  assert.equal(r.get('2026-12-03').recalcReturning, 1060 + 140);
  assert.equal(r.get('2026-12-04').recalcStart, 1200);   // 同月内の後の日は続けてずれる
  // 保存値は変えない
  const input = rec({ businessInput: 30 });
  calculate(input, s);
  assert.equal(input['2026-12-02'].start, 1010);
  console.log('recalc odometer test: OK');
}
