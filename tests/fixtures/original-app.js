'use strict';
const key = 'vehicle-mileage-log-v1';
const defaults = { records: {}, settings: { normal: 'business', holiday: 'private', fuelPrice: null, commuteDistance: 0, commuteAdjustment: true } };
const month = document.querySelector('#month');
const days = document.querySelector('#days');
const status = document.querySelector('#status');
const dialog = document.querySelector('#dialog');
const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
});
let today = dateFormatter.format(new Date());
const number = new Intl.NumberFormat('ja-JP');
const weekdays = '日月火水木金土';
let data = defaults;
try {
  const saved = localStorage.getItem(key);
  if (saved) data = JSON.parse(saved);
} catch {
  status.textContent = '保存済みの記録を読み込めませんでした';
}
data.settings = { ...defaults.settings, ...data.settings };
month.value = today.slice(0, 7);
let lastFields = toFields(data);
let pending = {};
try { pending = JSON.parse(localStorage.getItem(key + '-pending') || '{}'); } catch {}
let syncing = false;
let syncTimer;

function save() {
  try {
    localStorage.setItem(key, JSON.stringify(data));
    const fields = toFields(data);
    for (const [field, value] of Object.entries(fields)) {
      if (JSON.stringify(value) !== JSON.stringify(lastFields[field])) pending[field] = value;
    }
    lastFields = fields;
    localStorage.setItem(key + '-pending', JSON.stringify(pending));
    status.textContent = 'クラウドに保存中…';
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncCloud, 600);
  } catch {
    status.textContent = '端末への保存に失敗しました。画面を閉じずに通信を確認してください';
  }
}

function calculate(records, settings) {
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

function applyCommute(result, records, settings) {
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

function render() {
  if (!month.value || !month.validity.valid) return;
  const [year, selectedMonth] = month.value.split('-').map(Number);
  const last = new Date(Date.UTC(year, selectedMonth, 0)).getUTCDate();
  const mileage = calculate(data.records, data.settings);
  const fragment = document.createDocumentFragment();
  for (let day = 1; day <= last; day++) {
    const date = month.value + '-' + String(day).padStart(2, '0');
    const row = data.records[date] ?? {};
    const values = mileage.get(date) ?? { commute: row.commuteSelected ? data.settings.commuteDistance ?? 0 : 0 };
    const weekday = weekdays[new Date(Date.UTC(year, selectedMonth - 1, day)).getUTCDay()];
    const tr = document.createElement('tr');
    tr.classList.toggle('holiday', Boolean(row.holiday));
    tr.classList.toggle('today', date === today);
    tr.innerHTML = '<td><button type="button"></button></td><td><span class="mobile-label">休日</span><input type="checkbox"></td><td><span class="mobile-label">出発時距離</span><input type="number" min="0" max="999999999" step="1" inputmode="numeric" placeholder="—"></td><td><span class="mobile-label">帰着距離</span><span></span></td><td><span class="mobile-label">業務走行</span><span></span></td><td><label class="commute-control"><input type="checkbox"><span>通勤</span></label> <span></span></td><td><span class="mobile-label">私用走行</span><span></span></td><td><span class="mobile-label">給油時距離（km）</span><input class="fuel-odometer" type="number" min="0" max="999999999" step="1" inputmode="numeric" placeholder="—"></td><td><span class="mobile-label">給油量（L）</span><input class="fuel-liters" type="number" min="0" max="99999.99" step="0.01" inputmode="decimal" placeholder="—"></td><td><span class="mobile-label">備考</span><input type="text"></td>';
    const dateButton = tr.querySelector('button');
    dateButton.textContent = selectedMonth + '/' + day + '（' + weekday + '）';
    dateButton.onclick = () => editDay(date, dateButton.textContent);
    const [holiday, start, commute, fuelOdometer, fuelLiters, note] = tr.querySelectorAll('input');
    holiday.checked = Boolean(row.holiday);
    commute.checked = Boolean(row.commuteSelected);
    start.value = row.start ?? '';
    note.value = row.note ?? '';
    fuelOdometer.value = row.fuelOdometer ?? '';
    fuelLiters.value = row.fuelLiters ?? '';
    for (const [input, label] of [[holiday,'休日'], [start,'出発時距離'], [commute,'通勤'], [fuelOdometer,'給油時走行距離（km）'], [fuelLiters,'給油量（L）'], [note,'備考']]) {
      input.setAttribute('aria-label', date + ' ' + label);
    }
    holiday.onchange = () => { update(date, { holiday: holiday.checked }); refresh(date, 1); };
    commute.onchange = () => {
      update(date, { commuteSelected: commute.checked });
      updateCalculatedCells();
    };
    start.oninput = () => {
      if (!start.validity.valid) {
        status.textContent = '出発時距離は0以上の整数を入力してください';
        return;
      }
      const fields = { start: start.value === '' ? null : start.valueAsNumber };
      if (fields.start == null) fields.split = null;
      update(date, fields);
      updateCalculatedCells();
    };
    if (row.holiday) {
      const businessInput = document.createElement('input');
      businessInput.type = 'number';
      businessInput.min = '0';
      businessInput.max = '999999999';
      businessInput.step = '1';
      businessInput.inputMode = 'numeric';
      businessInput.className = 'holiday-business';
      businessInput.placeholder = '自動';
      businessInput.setAttribute('aria-label', date + ' 休日の業務走行・通勤差引前');
      businessInput.oninput = () => {
        if (!businessInput.validity.valid) {
          status.textContent = '業務走行は0以上の整数を入力してください';
          return;
        }
        update(date, { holidayBusiness: businessInput.value === '' ? null : businessInput.valueAsNumber });
        updateCalculatedCells();
      };
      tr.cells[4].insertBefore(businessInput, tr.cells[4].lastElementChild);
    }
    for (const [input, field, message] of [
      [fuelOdometer, 'fuelOdometer', '給油時走行距離は0以上の整数で入力してください'],
      [fuelLiters, 'fuelLiters', '給油量は0以上、小数点以下2桁までで入力してください']
    ]) {
      input.oninput = () => {
        if (!input.validity.valid) {
          status.textContent = message;
          return;
        }
        update(date, { [field]: input.value === '' ? null : input.valueAsNumber });
        updateFuelEconomy();
      };
    }
    note.oninput = () => update(date, { note: note.value });
    tr.dataset.date = date;
    fillCells(tr, values);
    fragment.append(tr);
  }
  days.replaceChildren(fragment);
  updateSummary(mileage);
}

function monthlyTotals(mileage, selectedMonth, fuelPrice) {
  let business = 0;
  let personal = 0;
  for (const [date, values] of mileage) {
    if (date.slice(0, 7) !== selectedMonth || values.invalid) continue;
    business += values.business ?? 0;
    personal += values.private ?? 0;
  }
  return { business, personal, fuel: fuelPrice == null ? null : Math.round(personal / 14 * fuelPrice) };
}

function fuelEconomy(records, selectedMonth) {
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

function updateFuelEconomy() {
  const economy = fuelEconomy(data.records, month.value);
  const output = document.querySelector('#fuel-economy');
  output.textContent = economy.value == null ? '— km/L' : economy.value.toFixed(1) + ' km/L';
  document.querySelector('#fuel-economy-note').textContent = economy.message;
  output.parentElement.title = economy.value == null ? economy.message
    : economy.previousDate + '〜' + economy.date + '：' + economy.distance + ' km ÷ ' +
      economy.liters + ' L（満タン給油を前提とした目安）';
}

function updateSummary(mileage) {
  updateFuelEconomy();
  const totals = monthlyTotals(mileage, month.value, data.settings.fuelPrice);
  document.querySelector('#business-total').textContent = number.format(totals.business) + ' km';
  document.querySelector('#private-total').textContent = number.format(totals.personal) + ' km';
  document.querySelector('#fuel-total').textContent = totals.fuel == null ? '単価未設定' : number.format(totals.fuel) + ' 円';
  const adjustment = mileage.commuteAdjustments?.get(month.value);
  const enabled = data.settings.commuteAdjustment !== false;
  const toggle = document.querySelector('#commute-adjustment-toggle');
  toggle.setAttribute('aria-pressed', String(enabled));
  toggle.textContent = '差分調整 ' + (enabled ? 'ON' : 'OFF');
  const adjustmentNote = document.querySelector('#commute-adjustment');
  adjustmentNote.classList.toggle('error', Boolean(adjustment?.remaining));
  const detail = adjustment?.total ? '確定分の通勤合計 ' + number.format(adjustment.total) + ' km。' : '';
  adjustmentNote.textContent = detail + (enabled
    ? (adjustment?.deduction ? '私用走行から ' + number.format(adjustment.deduction) + ' km差引済み（' +
       adjustment.deductions.map(item => item.date.slice(5).replace('-', '/') + '：' + number.format(item.deduction) + ' km').join('、') + '）。' : '不足分は私用走行の多い日から差し引きます。') +
      (adjustment?.remaining ? '私用走行が不足しています。未調整 ' + number.format(adjustment.remaining) + ' km。' : '')
    : (adjustment?.added ? '不足分 ' + number.format(adjustment.added) + ' kmを該当日の業務走行にプラス計上。' : '不足分は該当日の業務走行にプラス計上します。') + '私用走行からは差し引きません。');
  document.querySelector('#fuel-formula').textContent = '私用走行 ÷ 14 km/L × ' +
    (data.settings.fuelPrice == null ? 'ガソリン単価（設定から入力）' : number.format(data.settings.fuelPrice) + ' 円/L') +
    '・円未満四捨五入';
}

function fillCells(tr, values) {
  for (const [column, field] of ['returning', 'business', 'commute', 'private'].entries()) {
    const cell = tr.cells[column + 3].lastElementChild;
    cell.textContent = values[field] == null ? '—' : number.format(values[field]);
    cell.classList.remove('error');
    if (field === 'business') {
      const input = tr.cells[4].querySelector('.holiday-business');
      if (input) {
        if (document.activeElement !== input) input.value = data.records[tr.dataset.date]?.holidayBusiness ?? '';
        cell.textContent = values.allocationInvalid
          ? '総走行距離を超えています'
          : values.business == null ? '走行距離の確定待ち' : '計上 ' + number.format(values.business) + ' km';
        cell.classList.toggle('error', Boolean(values.allocationInvalid));
      }
    }
  }
  const businessCell = tr.cells[4].lastElementChild;
  businessCell.title = values.shortageAdded ? '差分調整OFF：通勤不足分 +' + number.format(values.shortageAdded) + ' kmを業務走行に計上' : '';
  if (values.shortageAdded) businessCell.textContent = '+' + number.format(values.business) + ' km（差分）';
  const privateCell = tr.cells[6].lastElementChild;
  privateCell.title = values.deduction ? '業務の不足分 ' + number.format(values.deduction) + ' kmを差引済み' : '';
  if (values.deduction) privateCell.textContent += ' ※';
  if (values.invalid && !values.allocationInvalid) {
    const cell = tr.cells[3].lastElementChild;
    cell.textContent = 'メーター値を確認';
    cell.classList.add('error');
  }
}

function updateCalculatedCells() {
  const values = calculate(data.records, data.settings);
  for (const row of days.rows) fillCells(row, values.get(row.dataset.date) ?? { commute: data.records[row.dataset.date]?.commuteSelected ? data.settings.commuteDistance ?? 0 : 0 });
  updateSummary(values);
}

function update(date, fields) {
  data.records[date] = { ...data.records[date], ...fields };
  save();
}

function refresh(date, column) {
  render();
  days.querySelector('[data-date="' + date + '"]')?.cells[column].querySelector('button,input')?.focus();
}

function editDay(date, label) {
  const row = data.records[date];
  const values = calculate(data.records, data.settings).get(date);
  dialog.innerHTML = '<form><h2></h2><div class="fields"><p>通勤を差し引く前の業務・私用の内訳を入力します。業務から通勤を差し引きます。不足分は差分調整ONなら当月の私用走行から、OFFならその日の業務走行にプラス表示します。</p><label>業務走行（km）<input name="business" type="number" min="0" max="999999999" step="1" inputmode="numeric" required></label><label>私用走行（km）<input name="private" type="number" min="0" max="999999999" step="1" inputmode="numeric" required></label></div><div class="actions"><button type="button" name="cancel">閉じる</button><button type="button" name="automatic">自動計算に戻す</button><button class="primary">保存</button></div></form>';
  const form = dialog.querySelector('form');
  form.querySelector('h2').textContent = label + ' の走行距離';
  const { business, private: personal, cancel, automatic } = form.elements;
  const finish = () => { dialog.close(); refresh(date, 0); };
  cancel.onclick = () => dialog.close();
  if (row?.start == null) {
    form.querySelector('.fields').replaceChildren('先に出発時距離を入力してください。');
    automatic.hidden = true;
    form.querySelector('.primary').hidden = true;
  } else {
    business.value = values?.baseBusiness ?? values?.business ?? 0;
    personal.value = values?.basePrivate ?? values?.private ?? 0;
    automatic.hidden = !row.split && row.holidayBusiness == null;
    automatic.onclick = () => { update(date, { split: null, holidayBusiness: null }); finish(); };
    form.onsubmit = event => {
      event.preventDefault();
      update(date, { holidayBusiness: null, split: { business: business.valueAsNumber, private: personal.valueAsNumber } });
      finish();
    };
  }
  dialog.showModal();
}

document.querySelector('#settings').onclick = () => {
  dialog.innerHTML = '<form><h2>設定</h2><p>自動計算する記録に適用します。</p><label>通勤距離・1日往復（km）<input name="commuteDistance" type="number" min="0" max="999999" step="1" inputmode="numeric" required></label><label>ガソリン単価（円/L）<input name="fuelPrice" type="number" min="0" max="99999" step="0.01" inputmode="decimal" placeholder="例 175"></label><label>通常日<select name="normal"><option value="business">業務走行</option><option value="private">私用走行</option></select></label><label>休日<select name="holiday"><option value="business">業務走行</option><option value="private">私用走行</option></select></label><div class="actions"><button type="button" name="cancel">閉じる</button><button class="primary">保存</button></div></form>';
  const form = dialog.querySelector('form');
  const { normal, holiday, fuelPrice, commuteDistance, cancel } = form.elements;
  fuelPrice.value = data.settings.fuelPrice ?? "";
  commuteDistance.value = data.settings.commuteDistance ?? 0;
  normal.value = data.settings.normal;
  holiday.value = data.settings.holiday;
  cancel.onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    data.settings = { ...data.settings, commuteDistance: commuteDistance.valueAsNumber, normal: normal.value, holiday: holiday.value, fuelPrice: fuelPrice.value === "" ? null : fuelPrice.valueAsNumber };
    save();
    dialog.close();
    render();
  };
  dialog.showModal();
};
document.querySelector('#commute-adjustment-toggle').onclick = () => {
  data.settings.commuteAdjustment = data.settings.commuteAdjustment === false;
  save();
  updateCalculatedCells();
};
function setView(view) {
  document.body.dataset.view = view;
  document.querySelector('#card-view').setAttribute('aria-pressed', String(view === 'cards'));
  document.querySelector('#table-view').setAttribute('aria-pressed', String(view === 'table'));
}

setView(data.view === 'cards' || data.view === 'table'
  ? data.view
  : window.matchMedia('(max-width: 650px)').matches ? 'cards' : 'table');

for (const [id, view] of [['card-view', 'cards'], ['table-view', 'table']]) {
  document.querySelector('#' + id).onclick = () => {
    data.view = view;
    setView(view);
    save();
  };
}
const todayButton = document.querySelector('#today-button');
function refreshToday() {
  today = dateFormatter.format(new Date());
  const [year, selectedMonth, day] = today.split('-').map(Number);
  todayButton.textContent = '今日 ' + selectedMonth + '/' + day;
  todayButton.setAttribute('aria-label', year + '年' + selectedMonth + '月' + day + '日の出発時距離へ移動');
}

todayButton.onclick = () => {
  refreshToday();
  month.value = today.slice(0, 7);
  render();
  const input = days.querySelector('[data-date="' + today + '"] input[type="number"]');
  const controlsHeight = document.querySelector('.sticky-controls').getBoundingClientRect().height;
  input.style.scrollMarginTop = (controlsHeight + 16) + 'px';
  input.focus({ preventScroll: true });
  input.scrollIntoView({ block: 'start', inline: 'center' });
};
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshToday();
    render();
  }
});
refreshToday();
month.onchange = render;
render();

function toFields(source) {
  const fields = {};
  for (const [date, row] of Object.entries(source.records)) {
    for (const [field, value] of Object.entries(row)) {
      if (['start', 'holiday', 'split', 'note', 'commuteSelected', 'holidayBusiness', 'fuelOdometer', 'fuelLiters'].includes(field)) fields['record:' + date + ':' + field] = value;
    }
  }
  for (const field of ['normal', 'holiday', 'fuelPrice', 'commuteDistance', 'commuteAdjustment']) fields['setting:' + field] = source.settings[field] ?? null;
  return fields;
}

function fromFields(fields) {
  const records = {};
  const settings = { ...defaults.settings };
  for (const [key, value] of Object.entries(fields)) {
    const [kind, name, field] = key.split(':');
    if (kind === 'setting') settings[name] = value;
    if (kind === 'record') {
      records[name] ??= {};
      records[name][field] = value;
    }
  }
  return { records, settings, view: data.view };
}

async function cloudRequest(options) {
  const response = await fetch('/api/records', { credentials: 'same-origin', cache: 'no-store', ...options });
  if (!response.ok) throw new Error('Cloud unavailable');
  return response.json();
}

async function sendFields(fields, importOnly = false) {
  const entries = Object.entries(fields);
  for (let offset = 0; offset < entries.length; offset += 200) {
    await cloudRequest({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: Object.fromEntries(entries.slice(offset, offset + 200)), importOnly })
    });
  }
}

async function syncCloud() {
  if (syncing || !navigator.onLine) {
    if (!navigator.onLine) status.textContent = 'オフライン・接続後に自動保存します';
    return;
  }
  syncing = true;
  try {
    if (!localStorage.getItem(key + '-imported')) {
      await sendFields(toFields(data), true);
      localStorage.setItem(key + '-imported', '1');
    }
    const sending = { ...pending };
    await sendFields(sending);
    for (const [field, value] of Object.entries(sending)) {
      if (JSON.stringify(pending[field]) === JSON.stringify(value)) delete pending[field];
    }
    localStorage.setItem(key + '-pending', JSON.stringify(pending));
    const result = await cloudRequest();
    data = fromFields({ ...result.fields, ...pending });
    lastFields = toFields(data);
    localStorage.setItem(key, JSON.stringify(data));
    if (!document.activeElement?.matches('input,select,textarea') && !dialog.open) render();
    else updateCalculatedCells();
    status.textContent = Object.keys(pending).length ? 'クラウドに保存中…' : 'クラウドに保存済み';
  } catch {
    status.textContent = '通信を確認してください・保存を自動再試行します';
  } finally {
    syncing = false;
    if (Object.keys(pending).length) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(syncCloud, 5000);
    }
  }
}

window.addEventListener('online', syncCloud);
window.addEventListener('focus', syncCloud);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncCloud();
});
setInterval(() => {
  if (!document.hidden && !document.activeElement?.matches('input,select,textarea') && !dialog.open) syncCloud();
}, 15000);
syncCloud();

document.querySelector('#download-excel').onclick = async () => {
  const button = document.querySelector('#download-excel');
  button.disabled = true;
  try {
    const { createWorkbook } = await import('/excel.js');
    const mileage = calculate(data.records, data.settings);
    const rows = [['日にち', '休日', '出発時距離（km）', '帰着距離（km）', '業務走行（km）', '通勤（km）', '私用走行（km）', '給油時走行距離（km）', '給油量（L）', '備考']];
    const [year, selectedMonth] = month.value.split('-').map(Number);
    const last = new Date(Date.UTC(year, selectedMonth, 0)).getUTCDate();
    for (let day = 1; day <= last; day++) {
      const date = month.value + '-' + String(day).padStart(2, '0');
      const record = data.records[date] ?? {};
      const values = mileage.get(date) ?? {};
      const business = values.invalid ? '要確認' : values.business;
      const personal = values.invalid ? '要確認' : values.private;
      rows.push([date, record.holiday ? '休日' : '', record.start, values.returning,
        business, values.commute ?? (record.commuteSelected ? data.settings.commuteDistance ?? 0 : 0),
        personal, record.fuelOdometer, record.fuelLiters, record.note ?? '']);
    }
    const totals = monthlyTotals(mileage, month.value, data.settings.fuelPrice);
    rows.push(['当月合計', null, null, null, totals.business, mileage.commuteAdjustments.get(month.value)?.total ?? 0, totals.personal]);
    rows.push(['ガソリン単価（円/L）', data.settings.fuelPrice]);
    rows.push(['私用ガソリン代（円）', totals.fuel]);
    rows.push(['私用ガソリン代の計算', '私用走行 ÷ 14 × ガソリン単価（円未満四捨五入）']);
    const adjustment = document.querySelector('#commute-adjustment').textContent;
    rows.push(['差分調整', data.settings.commuteAdjustment === false ? 'OFF' : 'ON']);
    if (adjustment) rows.push(['通勤調整', adjustment]);
    const url = URL.createObjectURL(createWorkbook(rows));
    const link = document.createElement('a');
    link.href = url;
    link.download = '運行記録簿_' + month.value.replace('-', '') + '.xlsx';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = 'Excelファイルを作成しました';
  } catch {
    status.textContent = 'Excelを作成できませんでした。もう一度お試しください';
  } finally {
    button.disabled = false;
  }
};
