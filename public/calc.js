// 計算ロジック。現行（ChatGPT版 公開版19）の app.js から関数本体を変更せずに移したもの。
// 現行との一致は tests/equivalence.mjs で確認する。
export function calculate(records, settings, distanceAdjust) {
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
  applyBusinessInputs(result, records, settings);
  applyCommute(result, records, settings, distanceAdjust);
  return result;
}

// distanceAdjust: { 'YYYY-MM': km } 月ごとの走行距離調整。私用走行から、各日の元の私用走行に比例して按分して差し引く。
// 整数kmの按分（最大剰余法）。items: [{date, weight}]。合計がちょうど amount になる（amount <= weight合計）。
// 端数は小数部の大きい日から1kmずつ多く配り、同じなら weight の大きい日、さらに同じなら日付が早い日。
function apportion(items, amount) {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  const shares = items.map(item => ({ ...item, share: Math.floor(amount * item.weight / total), fraction: amount * item.weight % total }));
  let left = amount - shares.reduce((sum, item) => sum + item.share, 0);
  for (const item of [...shares].sort((a, b) => b.fraction - a.fraction || b.weight - a.weight || a.date.localeCompare(b.date))) {
    if (left > 0 && item.fraction > 0) { item.share++; left--; }
  }
  return shares.filter(item => item.share > 0).sort((a, b) => a.date.localeCompare(b.date)).map(({ date, share }) => ({ date, deduction: share }));
}

// 業務走行の手入力（records[日付].businessInput、通勤を差し引く前の値。休日は従来の holidayBusiness を使うので対象外）。
// 入力した値の全部を、同じ月の私用走行（手入力した日も含む）から、各日の私用走行に比例して按分して差し引く（整数km、合計は一致）。
// 手入力した日の業務走行は入力値になる。私用走行の月合計を超える分は未調整として残す。
function applyBusinessInputs(result, records, settings) {
  const months = new Map();
  for (const [date, values] of result) {
    const input = records[date]?.businessInput;
    if (input == null || records[date].holiday || values.invalid || values.returning == null) continue;
    values.manualBusiness = true;
    values.business = input;
    const monthKey = date.slice(0, 7);
    if (!months.has(monthKey)) months.set(monthKey, { requested: 0 });
    months.get(monthKey).requested += input;
  }
  result.businessInputAdjustments = new Map();
  for (const [monthKey, group] of months) {
    const targets = [...result]
      .filter(([date, values]) => date.slice(0, 7) === monthKey && !values.invalid && values.returning != null && values.private > 0)
      .map(([date, values]) => ({ date, weight: values.private }));
    const available = targets.reduce((sum, item) => sum + item.weight, 0);
    const applied = Math.min(group.requested, available);
    const deductions = applied > 0 ? apportion(targets, applied) : [];
    for (const { date, deduction } of deductions) {
      result.get(date).private -= deduction;
      result.get(date).businessInputDeduction = deduction;
    }
    result.businessInputAdjustments.set(monthKey, { requested: group.requested, applied, remaining: group.requested - applied, deductions });
    recalculateOdometer(result, records, settings, monthKey);
  }
}

// 手入力の月だけ、日付順に出発時距離・帰着距離を再計算する（保存値は変えず recalcStart / recalcReturning に持つ）。
// 手入力した日：出発距離 ＝ その日の元の帰着距離 ＋ 通勤距離 ＋ 手入力した業務走行。その値が前日の帰着距離になる。
//               その日の帰着距離 ＝ 出発距離 ＋ 差引後の私用走行。
// 手入力していない日：出発距離 ＝ 前日の（再計算後の）帰着距離、帰着距離 ＝ 出発距離 ＋ 業務走行 ＋ 差引後の私用走行。
// 月をまたいでは持ち越さない（月の最初の日は元の出発距離から始める）。
function recalculateOdometer(result, records, settings, monthKey) {
  const days = [...result].filter(([date]) => date.slice(0, 7) === monthKey).sort(([a], [b]) => a.localeCompare(b));
  const startOf = [];
  const returnOf = [];
  days.forEach(([date, values], i) => {
    const original = records[date].start;
    const determined = !values.invalid && values.returning != null;
    if (values.manualBusiness) {
      const commute = records[date].commuteSelected ? settings.commuteDistance ?? 0 : 0;
      startOf[i] = values.returning + commute + records[date].businessInput;
      if (i > 0) returnOf[i - 1] = startOf[i];
    } else {
      startOf[i] = i > 0 && returnOf[i - 1] != null ? returnOf[i - 1] : original;
    }
    if (determined) returnOf[i] = startOf[i] + (values.manualBusiness ? 0 : values.business) + values.private;
  });
  days.forEach(([date, values], i) => {
    if (startOf[i] !== records[date].start) values.recalcStart = startOf[i];
    if (returnOf[i] != null && returnOf[i] !== values.returning) values.recalcReturning = returnOf[i];
  });
}

export function applyCommute(result, records, settings, distanceAdjust) {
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
  applyDistanceAdjustments(result, months, distanceAdjust);
  result.commuteAdjustments = new Map();
  for (const [monthKey, group] of months) {
    let remaining = enabled ? group.shortage : 0;
    const deductions = [];
    group.targets.sort((a, b) => b.values.basePrivate - a.values.basePrivate || a.date.localeCompare(b.date));
    for (const {date, values} of group.targets) {
      if (!remaining) break;
      if (values.private <= 0) continue;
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

// 走行距離調整：整数kmで按分する。端数は小数部の大きい日から1kmずつ多く差し引き、合計が入力値と一致するようにする
// （同じ大きさなら、元の私用走行が多い日、日付が早い日の順）。私用走行の月合計を超える分は未調整として残す。
function applyDistanceAdjustments(result, months, distanceAdjust) {
  result.distanceAdjustments = new Map();
  const requests = new Map(Object.entries(distanceAdjust ?? {}).filter(([, km]) => Number.isSafeInteger(km) && km > 0));
  for (const monthKey of new Set([...months.keys(), ...requests.keys()])) {
    const requested = requests.get(monthKey);
    if (!requested) continue;
    const targets = months.get(monthKey)?.targets ?? [];
    const base = targets.reduce((sum, { values }) => sum + values.basePrivate, 0);
    const applied = Math.min(requested, base);
    const deductions = [];
    if (applied > 0) {
      deductions.push(...apportion(targets.map(({ date, values }) => ({ date, weight: values.basePrivate })), applied));
      for (const { date, deduction } of deductions) {
        const values = result.get(date);
        values.private -= deduction;
        values.distanceDeduction = deduction;
      }
    }
    result.distanceAdjustments.set(monthKey, { requested, applied, remaining: requested - applied, deductions });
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

// 業務走行手入力の説明文。手入力がなければ空文字。
export function businessInputText(adjustment) {
  if (!adjustment?.requested) return '';
  return '業務走行の手入力 ' + number.format(adjustment.requested) + ' km：私用走行から ' + number.format(adjustment.applied) + ' km按分して差引済み' +
    (adjustment.deductions.length ? '（' + adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）' : '') + '。' +
    (adjustment.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '') + '出発時距離・帰着距離は再計算して表示しています。';
}

// 走行距離調整の説明文（画面とExcelで共通）。調整がなければ空文字。
export function distanceAdjustmentText(adjustment) {
  if (!adjustment?.requested) return '';
  return '走行距離調整 ' + number.format(adjustment.requested) + ' km：私用走行から ' + number.format(adjustment.applied) + ' km按分して差引済み' +
    (adjustment.deductions.length ? '（' + adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）' : '') + '。' +
    (adjustment.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '');
}

// 画面とExcelで共通の「通勤調整」説明文（現行 updateSummary 内の文言をそのまま関数化）。
export function adjustmentText(adjustment, enabled) {
  const detail = adjustment?.total ? '確定分の通勤合計 ' + number.format(adjustment.total) + ' km。' : '';
  return detail + (enabled
    ? (adjustment?.deduction ? '私用走行から ' + number.format(adjustment.deduction) + ' km差引済み（' +
       adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）。' : '不足分は私用走行の多い日から差し引きます。') +
      (adjustment?.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '')
    : (adjustment?.added ? '不足分 ' + number.format(adjustment.added) + ' kmを該当日の業務走行にプラス計上。' : '不足分は該当日の業務走行にプラス計上します。') + '私用走行からは差し引きません。');
}
