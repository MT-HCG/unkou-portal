import assert from 'node:assert/strict';
import { calculate, monthlyTotals, fuelEconomy, adjustmentText } from '../public/calc.js';

const settings = { commuteDistance: 40, normal: 'business', holiday: 'private', fuelPrice: 168 };
const records = { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1010, holiday: true }, '2026-12-03': { start: 1030, holiday: true }, '2026-12-04': { start: 1045 } };
const run = (enabled, data = records, extra = {}) => calculate(data, { ...settings, ...extra, commuteAdjustment: enabled });
const month = (r, m = '2026-12') => r.commuteAdjustments.get(m);
const tot = (r, m = '2026-12', price = 168) => monthlyTotals(r, m, price);

// --- 引き継ぎ書 3.5 の確認例（往復40km） ---
let r = run(true), a = month(r);
assert.equal(a.shortage, 30); assert.equal(a.deduction, 30); assert.equal(a.remaining, 0);
assert.deepEqual(a.deductions, [{ date: '2026-12-02', deduction: 20 }, { date: '2026-12-03', deduction: 10 }]);
assert.equal(r.get('2026-12-01').business, 0); assert.equal(r.get('2026-12-02').private, 0); assert.equal(r.get('2026-12-03').private, 5);
assert.equal(tot(r).business, 0); assert.equal(tot(r).personal, 5); assert.equal(tot(r).fuel, 60);
r = run(false); a = month(r);
assert.equal(r.get('2026-12-01').business, 30); assert.equal(r.get('2026-12-01').shortageAdded, 30); assert.equal(a.deduction, 0);
assert.equal(r.get('2026-12-02').private, 20); assert.equal(r.get('2026-12-03').private, 15);
assert.equal(tot(r).business, 30); assert.equal(tot(r).personal, 35); assert.equal(tot(r).fuel, 420);
r = run(true); assert.equal(r.get('2026-12-03').private, 5); assert.equal(tot(r).personal, 5); // ONへ戻すと復元
r = run(undefined); assert.equal(r.get('2026-12-03').private, 5); // 未設定はON扱い

// --- 実走行60km・通勤40km → ON/OFFとも業務20km ---
for (const enabled of [true, false]) {
  r = run(enabled, { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1060 } });
  assert.equal(r.get('2026-12-01').business, 20);
}
// --- 実走行が通勤と同値（不足0・業務0）／通勤なし ---
r = run(true, { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1040 } });
assert.equal(r.get('2026-12-01').business, 0); assert.equal(month(r).shortage, 0);
r = run(true, { '2026-12-01': { start: 1000 }, '2026-12-02': { start: 1010 } });
assert.equal(r.get('2026-12-01').business, 10); assert.equal(r.get('2026-12-01').commute, 0);

// --- 差引: 全日使っても不足 → 未調整、同距離は日付の早い順、月をまたがない ---
r = run(true, { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1010, holiday: true }, '2026-12-03': { start: 1020 } });
assert.equal(month(r).remaining, 20); assert.equal(r.get('2026-12-02').private, 0);
r = run(true, { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1020, holiday: true }, '2026-12-03': { start: 1040, holiday: true }, '2026-12-04': { start: 1060 } });
assert.equal(r.get('2026-12-02').private, 0); assert.equal(r.get('2026-12-03').private, 20); // 同距離20kmなら12/2から先に差引
assert.deepEqual(month(r).deductions, [{ date: '2026-12-02', deduction: 20 }]);
r = run(true, { '2026-11-30': { start: 1000, commuteSelected: true }, '2026-12-01': { start: 1010, holiday: true }, '2026-12-02': { start: 1100 } });
assert.equal(month(r, '2026-11').remaining, 30); assert.equal(r.get('2026-12-01').private, 90);
// 大きい日から先に差引
r = run(true, { '2026-12-01': { start: 1000, commuteSelected: true }, '2026-12-02': { start: 1010, holiday: true }, '2026-12-03': { start: 1060, holiday: true }, '2026-12-04': { start: 1070 } });
assert.equal(r.get('2026-12-02').private, 20); assert.equal(r.get('2026-12-03').private, 10); // 不足30は私用50kmの12/2から差引（12/3は10kmのまま）

// --- 未確定日・不正距離は集計しない ---
r = run(true, { '2026-12-01': { start: 1000, holiday: true }, '2026-12-02': { start: 1100, commuteSelected: true } });
assert.equal(r.get('2026-12-02').business, null); assert.equal(month(r).shortage, 0); assert.equal(tot(r).business, 0);
r = run(true, { '2026-12-01': { start: 1100, commuteSelected: true }, '2026-12-02': { start: 1000 } }); // オドメーター逆転
assert.equal(r.get('2026-12-01').invalid, true); assert.equal(tot(r).business, 0); assert.equal(tot(r).personal, 0); assert.equal(month(r)?.shortage ?? 0, 0);
r = run(true, { '2026-12-01': { start: 1000, holiday: true, holidayBusiness: 50 }, '2026-12-02': { start: 1030 } }); // 休日業務が総距離超過
assert.equal(r.get('2026-12-01').allocationInvalid, true); assert.equal(tot(r).business, 0);

// --- 休日の業務走行・手動内訳（通勤差引前の値） ---
r = run(true, { '2026-12-01': { start: 1000, holiday: true, holidayBusiness: 15 }, '2026-12-02': { start: 1050 } });
assert.equal(r.get('2026-12-01').business, 15); assert.equal(r.get('2026-12-01').private, 35);
r = run(true, { '2026-12-01': { start: 1000, commuteSelected: true, split: { business: 60, private: 5 } }, '2026-12-02': { start: 9999 } });
assert.equal(r.get('2026-12-01').returning, 1065); assert.equal(r.get('2026-12-01').business, 20); assert.equal(r.get('2026-12-01').private, 5);

// --- 燃費（14km/Lの固定計算とは別） ---
let fuel = fuelEconomy({ '2026-11-30': { fuelOdometer: 1000, fuelLiters: 30 }, '2026-12-02': { fuelOdometer: 1420, fuelLiters: 30 } }, '2026-12');
assert.equal(fuel.value, 14);
fuel = fuelEconomy({ '2026-12-01': { start: 1000 }, '2026-12-05': { fuelOdometer: 1200, fuelLiters: 20 } }, '2026-12');
assert.equal(fuel.value, 10); assert.match(fuel.message, /参考値/);
assert.equal(fuelEconomy({ '2026-12-05': { fuelLiters: 0 } }, '2026-12').value, undefined);
assert.equal(fuelEconomy({ '2026-12-01': { fuelOdometer: 1500, fuelLiters: 10 }, '2026-12-05': { fuelOdometer: 1500, fuelLiters: 10 } }, '2026-12').value, undefined);

// --- 元データを書き換えない ---
assert.equal(records['2026-12-02'].start, 1010);
assert.match(adjustmentText(month(run(true)), true), /私用走行から 30 km差引済み/);
assert.match(adjustmentText(month(run(false)), false), /プラス計上/);
console.log('calc.test: OK');
