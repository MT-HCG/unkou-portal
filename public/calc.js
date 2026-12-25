// 計算ロジック。現行（ChatGPT版 公開版19）の app.js から関数本体を変更せずに移したもの。
// 現行との一致は tests/equivalence.mjs で確認する。
export function calculate(records, settings) {
  const result = new Map();
  let next;
  for (const date of Object.keys(records).sort().reverse()) {
    const row = records[date];
    if (row.start == null) continue;
    const manual = row.split;
    const returning = manual ? row.start + manual.business + manual.private : next;
    const distance = returning == null || returning < row.start ? null : returning - row.start;
    const kind = settings[row.holiday ? 'holiday' : 'normal'];
    const holidayBusiness = row.holiday ? row.holidayBusiness : null;
    const allocationInvalid = distance != null && holidayBusiness != null && holidayBusiness > distance;
    result.set(date, {
      returning: distance == null ? null : returning,
      business: distance == null ? null : holidayBusiness ?? manual?.business ?? (kind === 'business' ? distance : 0),
      private: distance == null ? null : holidayBusiness != null ? Math.max(0, distance - holidayBusiness) : manual?.private ?? (kind === 'private' ? distance : 0),
      totalDistance: distance,
      allocationInvalid,
      invalid: allocationInvalid || returning != null && returning < row.start
    });
    next = row.start;
  }
  applyCommute(result, records, settings);
  return result;
}

export function applyCommute(result, records, settings) {
  const dailyCommute = settings.commuteDistance ?? 0;
  const enabled = settings.commuteAdjustment !== false;
  const months = new Map();
  for (const [date, values] of [...result].sort(([a], [b]) => a.localeCompare(b))) {
    values.commute = records[date].commuteSelected ? dailyCommute : 0;
    values.basePrivate = values.private;
    values.baseBusiness = values.business;
    values.deduction = 0;
    values.shortageAdded = 0;
    if (values.invalid || values.returning == null) continue;
    const shortage = Math.max(0, values.commute - values.business);
    values.business = Math.max(0, values.business - values.commute);
    if (!enabled && shortage) {
      values.business += shortage;
      values.shortageAdded = shortage;
    }
    const monthKey = date.slice(0, 7);
    if (!months.has(monthKey)) months.set(monthKey, { total: 0, shortage: 0, targets: [] });
    const group = months.get(monthKey);
    group.total += values.commute;
    group.shortage += shortage;
    if (values.private > 0) group.targets.push({ date, values });
  }
  result.commuteAdjustments = new Map();
  for (const [monthKey, group] of months) {
    let remaining = enabled ? group.shortage : 0;
    const deductions = [];
    group.targets.sort((a, b) => b.values.basePrivate - a.values.basePrivate || a.date.localeCompare(b.date));
    for (const {date, values} of group.targets) {
      if (!remaining) break;
      const deduction = Math.min(remaining, values.private);
      values.private -= deduction;
      values.deduction = deduction;
      remaining -= deduction;
      deductions.push({ date, deduction });
    }
    result.commuteAdjustments.set(monthKey, {
      enabled, total: group.total, shortage: group.shortage,
      deduction: enabled ? group.shortage - remaining : 0,
      remaining, deductions, added: enabled ? 0 : group.shortage
    });
  }
}

export function monthlyTotals(mileage, selectedMonth, fuelPrice) {
  let business = 0;
  let personal = 0;
  for (const [date, values] of mileage) {
    if (date.slice(0, 7) !== selectedMonth || values.invalid) continue;
    business += values.business ?? 0;
    personal += values.private ?? 0;
  }
  return { business, personal, fuel: fuelPrice == null ? null : Math.round(personal / 14 * fuelPrice) };
}

export function fuelEconomy(records, selectedMonth) {
  const dates = Object.keys(records).sort();
  const refuels = dates.filter(date => records[date].fuelLiters > 0);
  const index = refuels.findLastIndex(date => date.slice(0, 7) === selectedMonth);
  if (index < 0) return { message: '給油量を入力してください' };
  const date = refuels[index];
  const current = records[date];
  const currentMeter = current.fuelOdometer ?? current.start;
  if (currentMeter == null) return { message: '給油時距離または出発時距離を入力してください' };
  let previousDate = refuels[index - 1];
  let baselineLabel = '前回給油から';
  if (!previousDate) {
    previousDate = dates.find(day => day.slice(0, 7) === selectedMonth && day < date && records[day].start != null);
    baselineLabel = '月初の記録から・参考値';
  }
  if (!previousDate) return { message: '計算開始となる前回給油時距離が必要です' };
  const previous = records[previousDate];
  const previousMeter = baselineLabel === '前回給油から'
    ? previous.fuelOdometer ?? previous.start : previous.start;
  if (previousMeter == null) return { message: '前回給油日の走行距離を入力してください' };
  const distance = currentMeter - previousMeter;
  if (distance <= 0) return { message: '給油時の距離を確認してください' };
  const estimated = current.fuelOdometer == null || (baselineLabel === '前回給油から' && previous.fuelOdometer == null);
  return { value: distance / current.fuelLiters, distance, liters: current.fuelLiters,
    date, previousDate, message: baselineLabel + (estimated ? '（出発時距離を使用）' : '') };
}

const number = new Intl.NumberFormat('ja-JP');

// 画面とExcelで共通の「通勤調整」説明文（現行 updateSummary 内の文言をそのまま関数化）。
export function adjustmentText(adjustment, enabled) {
  const detail = adjustment?.total ? '確定分の通勤合計 ' + number.format(adjustment.total) + ' km。' : '';
  return detail + (enabled
    ? (adjustment?.deduction ? '私用走行から ' + number.format(adjustment.deduction) + ' km差引済み（' +
       adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）。' : '不足分は私用走行の多い日から差し引きます。') +
      (adjustment?.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '')
    : (adjustment?.added ? '不足分 ' + number.format(adjustment.added) + ' kmを該当日の業務走行にプラス計上。' : '不足分は該当日の業務走行にプラス計上します。') + '私用走行からは差し引きません。');
}
