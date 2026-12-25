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
  applyBusinessInputs(result, records, settings);
  applyCommute(result, records, settings);
  recalculateOdometer(result, records);
  return result;
}

// 整数kmを「均等に」配る。items: [{date, cap}]（cap＝その日から引ける上限）。上限のある日は上限まで、残りを他の日に回す。
// 割り切れない端数は、残りの多い日、同じなら日付が早い日から1kmずつ。上限の合計を超える分は配らない。
function spreadEqually(items, amount) {
  const total = Math.min(amount, items.reduce((sum, item) => sum + item.cap, 0));
  const given = items.reduce((map, item) => map.set(item.date, 0), new Map());
  let level = 0;                                   // 全員が同じ量（上限のある日は上限まで）で、合計が total を超えない最大の量
  while (items.reduce((sum, item) => sum + Math.min(item.cap, level + 1), 0) <= total && level < total) level++;
  for (const item of items) given.set(item.date, Math.min(item.cap, level));
  let remaining = total - items.reduce((sum, item) => sum + given.get(item.date), 0);
  const byRoom = () => items.filter(item => item.cap > given.get(item.date))
    .sort((a, b) => (b.cap - given.get(b.date)) - (a.cap - given.get(a.date)) || a.date.localeCompare(b.date));
  while (remaining > 0 && byRoom().length) {
    for (const item of byRoom()) {
      if (remaining <= 0) break;
      given.set(item.date, given.get(item.date) + 1);
      remaining--;
    }
  }
  return items.filter(item => given.get(item.date) > 0).sort((a, b) => a.date.localeCompare(b.date))
    .map(item => ({ date: item.date, deduction: given.get(item.date) }));
}

// 業務走行の手入力（records[日付].businessInput。休日は従来の holidayBusiness を使うので対象外）。
// 手入力した日の業務走行は入力値（通勤とは別に加算）。通勤を足してもその日の走行距離に収まらない分
//   need ＝ 通勤距離 ＋ 手入力 − その日の元の走行距離
// を、直前の手入力の日（なければ月の最初の日）から手入力した日の前日までの私用走行から、均等に差し引く。
// 足りない分は未調整として残す。need が 0 以下なら差し引かず、余った走行は手入力した日の私用走行に残す。
function applyBusinessInputs(result, records, settings) {
  const dailyCommute = settings.commuteDistance ?? 0;
  result.businessInputAdjustments = new Map();
  const dates = [...result.keys()].sort();
  const manual = dates.filter(date => {
    const values = result.get(date);
    return records[date].businessInput != null && !records[date].holiday && !values.invalid && values.returning != null;
  });
  for (const date of manual) {
    const values = result.get(date);
    const monthKey = date.slice(0, 7);
    const commute = records[date].commuteSelected ? dailyCommute : 0;
    const need = commute + records[date].businessInput - values.totalDistance;
    values.manualBusiness = true;
    values.business = records[date].businessInput;
    values.private = Math.max(0, -need);
    const previousManual = manual.filter(other => other < date && other.slice(0, 7) === monthKey).pop() ?? '';
    const segment = dates.filter(other => other.slice(0, 7) === monthKey && other > previousManual && other < date && !result.get(other).invalid && result.get(other).returning != null);
    values.segmentSize = segment.length;
    if (need <= 0) continue;
    const targets = segment.filter(other => result.get(other).private > 0).map(other => ({ date: other, cap: result.get(other).private }));
    const deductions = spreadEqually(targets, need);
    for (const { date: target, deduction } of deductions) {
      result.get(target).private -= deduction;
      result.get(target).businessInputDeduction = deduction;
    }
    const applied = deductions.reduce((sum, item) => sum + item.deduction, 0);
    values.businessInputNeed = need;
    const month = result.businessInputAdjustments.get(monthKey) ?? { requested: 0, applied: 0, remaining: 0, deductions: [] };
    month.requested += need;
    month.applied += applied;
    month.remaining += need - applied;
    month.deductions.push(...deductions);
    result.businessInputAdjustments.set(monthKey, month);
  }
  for (const month of result.businessInputAdjustments.values()) month.deductions.sort((a, b) => a.date.localeCompare(b.date));
}

// 業務走行を手入力した日から後ろ向きに、出発距離・帰着距離を再計算する（保存値は変えず recalcStart / recalcReturning に持つ）。
// 手入力した日：帰着距離は変えず、出発距離 ＝ 帰着距離 − 通勤距離 − 手入力した業務走行。
// 前の日：帰着距離 ＝ 後の日の出発距離、出発距離 ＝ 帰着距離 −（その日の元の走行距離 − 差し引いた私用走行）。
//   （通勤を選ばない日は出発＋業務＋私用＝帰着、通勤の日は出発＋通勤＋業務＝帰着と同じ式になる）
// 月の最初の日と、手入力した日の次の日の出発距離は固定（再計算しない）。手入力した日より後の日は変えない。
function recalculateOdometer(result, records) {
  const months = new Set([...result].filter(([, values]) => values.manualBusiness).map(([date]) => date.slice(0, 7)));
  for (const monthKey of months) {
    const days = [...result].filter(([date]) => date.slice(0, 7) === monthKey).sort(([a], [b]) => a.localeCompare(b));
    let carry = null;
    for (let i = days.length - 1; i >= 0; i--) {
      const [date, values] = days[i];
      const record = records[date];
      if (values.manualBusiness) {
        if (values.businessInputNeed > 0 && values.segmentSize > 0) {
          carry = values.returning - values.commute - record.businessInput;
          values.recalcStart = carry;
        } else carry = null;
        continue;
      }
      if (carry == null) continue;
      if (values.invalid || values.returning == null) { carry = null; continue; }
      if (carry !== values.returning) values.recalcReturning = carry;
      carry -= values.totalDistance - (values.businessInputDeduction ?? 0);
      const anchored = i === 0 || days[i - 1][1].manualBusiness;
      if (anchored) carry = null;
      else if (carry !== record.start) values.recalcStart = carry;
    }
  }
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
    // 業務走行を手入力した日は、通勤とは別に加算するので、通勤の不足分の調整はしない
    const shortage = values.manualBusiness ? 0 : Math.max(0, values.commute - values.business);
    if (!values.manualBusiness) values.business = Math.max(0, values.business - values.commute);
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

// 業務走行手入力の説明文（Excelで使う）。手入力がなければ空文字。
export function businessInputText(adjustment) {
  if (!adjustment?.requested) return '';
  return '業務走行の手入力：前の日の私用走行から ' + number.format(adjustment.applied) + ' km差引済み' +
    (adjustment.deductions.length ? '（' + adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）' : '') + '。' +
    (adjustment.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '');
}

export function adjustmentText(adjustment, enabled) {
  const detail = adjustment?.total ? '確定分の通勤合計 ' + number.format(adjustment.total) + ' km。' : '';
  return detail + (enabled
    ? (adjustment?.deduction ? '私用走行から ' + number.format(adjustment.deduction) + ' km差引済み（' +
       adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）。' : '不足分は私用走行の多い日から差し引きます。') +
      (adjustment?.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '')
    : (adjustment?.added ? '不足分 ' + number.format(adjustment.added) + ' kmを該当日の業務走行にプラス計上。' : '不足分は該当日の業務走行にプラス計上します。') + '私用走行からは差し引きません。');
}
