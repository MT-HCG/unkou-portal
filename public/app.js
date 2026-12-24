import { calculate, monthlyTotals, fuelEconomy, adjustmentText, distanceAdjustmentText, businessInputText } from './calc.js';
import { toFields, fromFields, stateValues, mergeFields, sameState, parseBackup, syncOnce, GraphCloud } from './sync.js';
import { createAuth } from './auth.js';

const config = window.APP_CONFIG ?? {};
// github.io は同じドメインを他のアプリ（炎上・懲戒など）と共有するため、保存キーには専用の接頭辞を付ける。
const prefix = 'unkou-portal:';
const fieldsKey = prefix + 'fields';
const viewKey = prefix + 'view';
const month = document.querySelector('#month');
const days = document.querySelector('#days');
const status = document.querySelector('#status');
const signinButton = document.querySelector('#signin');
const dialog = document.querySelector('#dialog');
const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
});
let today = dateFormatter.format(new Date());
const number = new Intl.NumberFormat('ja-JP');
const weekdays = '日月火水木金土';
// state: { 項目名: { v: 値, t: 最終更新時刻(ms) } } 。クラウドとの項目ごとのマージに使う。
let state = {};
let view;
try {
  state = JSON.parse(localStorage.getItem(fieldsKey) || '{}');
  view = localStorage.getItem(viewKey) || undefined;
} catch {
  status.textContent = '保存済みの記録を読み込めませんでした';
}
let data = fromFields(stateValues(state), view);
month.value = today.slice(0, 7);
let lastFields = toFields(data);
let syncing = false;
let syncTimer;
let auth = null;
let cloud = null;
const LOCAL_ONLY = 'この端末のみに保存';

function save() {
  try {
    const fields = toFields(data);
    const now = Date.now();
    for (const [field, value] of Object.entries(fields)) {
      if (JSON.stringify(value) !== JSON.stringify(lastFields[field])) state[field] = { v: value, t: now };
    }
    lastFields = fields;
    localStorage.setItem(fieldsKey, JSON.stringify(state));
    localStorage.setItem(viewKey, data.view ?? '');
    status.textContent = cloud ? 'クラウドに保存中…' : auth ? '端末に保存済み' : LOCAL_ONLY;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncCloud, 600);
  } catch {
    status.textContent = '端末への保存に失敗しました。画面を閉じずに通信を確認してください';
  }
}

function render() {
  if (!month.value || !month.validity.valid) return;
  const [year, selectedMonth] = month.value.split('-').map(Number);
  const last = new Date(Date.UTC(year, selectedMonth, 0)).getUTCDate();
  const mileage = calculate(data.records, data.settings, data.monthAdjust);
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
    {
      // 休日：従来の holidayBusiness（総走行距離を超えるとエラー）。休日以外：businessInput（超えた分は他の日の私用から按分）
      const field = row.holiday ? 'holidayBusiness' : 'businessInput';
      const businessInput = document.createElement('input');
      businessInput.type = 'number';
      businessInput.min = '0';
      businessInput.max = '999999999';
      businessInput.step = '1';
      businessInput.inputMode = 'numeric';
      businessInput.className = row.holiday ? 'holiday-business' : 'manual-business';
      businessInput.placeholder = '自動';
      businessInput.setAttribute('aria-label', date + (row.holiday ? ' 休日の業務走行・通勤差引前' : ' 業務走行（手入力・通勤差引前）'));
      businessInput.oninput = () => {
        if (!businessInput.validity.valid) {
          status.textContent = '業務走行は0以上の整数を入力してください';
          return;
        }
        update(date, { [field]: businessInput.value === '' ? null : businessInput.valueAsNumber });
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
  const distanceAdjustment = mileage.distanceAdjustments?.get(month.value);
  const inputAdjustment = mileage.businessInputAdjustments?.get(month.value);
  adjustmentNote.classList.toggle('error', Boolean(adjustment?.remaining || distanceAdjustment?.remaining || inputAdjustment?.remaining));
  adjustmentNote.textContent = [businessInputText(inputAdjustment), adjustmentText(adjustment, enabled), distanceAdjustmentText(distanceAdjustment)].filter(Boolean).join(' ');
  const distanceInput = document.querySelector('#distance-adjust');
  if (document.activeElement !== distanceInput) distanceInput.value = data.monthAdjust?.[month.value] ?? '';
  document.querySelector('#fuel-formula').textContent = '私用走行 ÷ 14 km/L × ' +
    (data.settings.fuelPrice == null ? 'ガソリン単価（設定から入力）' : number.format(data.settings.fuelPrice) + ' 円/L') +
    '・円未満四捨五入';
}

// 再計算距離＝再計算後の帰着距離 − 通勤距離 − 業務走行距離（業務走行を手入力した日だけ）
function recalcDistanceOf(values) {
  return (values.recalcReturning ?? values.returning) - (values.commute ?? 0) - values.business;
}

function fillCells(tr, values) {
  for (const [column, field] of ['returning', 'business', 'commute', 'private'].entries()) {
    const cell = column === 0 ? tr.cells[3].querySelector('span:not(.mobile-label)') : tr.cells[column + 3].lastElementChild;
    cell.textContent = values[field] == null ? '—' : number.format(values[field]);
    cell.classList.remove('error');
    if (field === 'business') {
      const input = tr.cells[4].querySelector('.holiday-business, .manual-business');
      if (input) {
        const holidayRow = input.classList.contains('holiday-business');
        if (document.activeElement !== input) input.value = data.records[tr.dataset.date]?.[holidayRow ? 'holidayBusiness' : 'businessInput'] ?? '';
        cell.textContent = values.allocationInvalid
          ? '総走行距離を超えています'
          : values.business == null ? '走行距離の確定待ち' : '計上 ' + number.format(values.business) + ' km';
        cell.classList.toggle('error', Boolean(values.allocationInvalid));
      }
    }
  }
  const returningCell = tr.cells[3].querySelector('span:not(.mobile-label)');
  if (values.recalcReturning != null) {
    returningCell.textContent = number.format(values.recalcReturning) + ' ※';
    returningCell.title = '業務走行の手入力に合わせて再計算（元の値 ' + number.format(values.returning) + ' km）';
  } else returningCell.title = '';
  let recalcDistance = tr.cells[3].querySelector('.recalc-distance');
  if (!recalcDistance) {
    recalcDistance = document.createElement('small');
    recalcDistance.className = 'recalc-distance';
    tr.cells[3].append(recalcDistance);
  }
  recalcDistance.hidden = !values.manualBusiness;
  recalcDistance.textContent = values.manualBusiness ? '再計算距離 ' + number.format(recalcDistanceOf(values)) : '';
  let recalcStart = tr.cells[2].querySelector('.recalc-start');
  if (!recalcStart) {
    recalcStart = document.createElement('small');
    recalcStart.className = 'recalc-start';
    tr.cells[2].append(recalcStart);
  }
  recalcStart.hidden = values.recalcStart == null;
  recalcStart.textContent = values.recalcStart == null ? '' : '再計算後 ' + number.format(values.recalcStart);
  const businessCell = tr.cells[4].lastElementChild;
  businessCell.title = values.shortageAdded ? '差分調整OFF：通勤不足分 +' + number.format(values.shortageAdded) + ' kmを業務走行に計上' : '';
  if (values.shortageAdded) businessCell.textContent = '+' + number.format(values.business) + ' km（差分）';
  const privateCell = tr.cells[6].lastElementChild;
  privateCell.title = [
    values.businessInputDeduction ? '業務走行の手入力 ' + number.format(values.businessInputDeduction) + ' km分を按分して差引済み' : '',
    values.distanceDeduction ? '走行距離調整 ' + number.format(values.distanceDeduction) + ' kmを按分して差引済み' : '',
    values.deduction ? '業務の不足分 ' + number.format(values.deduction) + ' kmを差引済み' : ''
  ].filter(Boolean).join('、');
  if (values.deduction || values.distanceDeduction || values.businessInputDeduction) privateCell.textContent += ' ※';
  if (values.invalid && !values.allocationInvalid) {
    const cell = tr.cells[3].querySelector('span:not(.mobile-label)');
    cell.textContent = 'メーター値を確認';
    cell.classList.add('error');
  }
}

function updateCalculatedCells() {
  const values = calculate(data.records, data.settings, data.monthAdjust);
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
  const values = calculate(data.records, data.settings, data.monthAdjust).get(date);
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
    automatic.hidden = !row.split && row.holidayBusiness == null && row.businessInput == null;
    automatic.onclick = () => { update(date, { split: null, holidayBusiness: null, businessInput: null }); finish(); };
    form.onsubmit = event => {
      event.preventDefault();
      update(date, { holidayBusiness: null, businessInput: null, split: { business: business.valueAsNumber, private: personal.valueAsNumber } });
      finish();
    };
  }
  dialog.showModal();
}

document.querySelector('#settings').onclick = () => {
  dialog.innerHTML = '<form><h2>設定</h2><p>自動計算する記録に適用します。</p><label>通勤距離・1日往復（km）<input name="commuteDistance" type="number" min="0" max="999999" step="1" inputmode="numeric" required></label><label>ガソリン単価（円/L）<input name="fuelPrice" type="number" min="0" max="99999" step="0.01" inputmode="decimal" placeholder="例 175"></label><label>通常日<select name="normal"><option value="business">業務走行</option><option value="private">私用走行</option></select></label><label>休日<select name="holiday"><option value="business">業務走行</option><option value="private">私用走行</option></select></label><section class="data-section"><h3>データ</h3><p class="account-line"></p><div class="actions"><button type="button" name="signout" hidden>サインアウト</button><button type="button" name="export">バックアップを書き出す</button><button type="button" name="import">バックアップを取り込む</button></div><input type="file" name="file" accept=".json,application/json" hidden></section><div class="actions"><button type="button" name="cancel">閉じる</button><button class="primary">保存</button></div></form>';
  const form = dialog.querySelector('form');
  const { normal, holiday, fuelPrice, commuteDistance, cancel, signout, export: exportButton, import: importButton, file } = form.elements;
  fuelPrice.value = data.settings.fuelPrice ?? "";
  commuteDistance.value = data.settings.commuteDistance ?? 0;
  normal.value = data.settings.normal;
  holiday.value = data.settings.holiday;
  form.querySelector('.account-line').textContent = auth?.account
    ? 'サインイン中：' + (auth.account.username ?? '')
    : auth ? '未サインイン（この端末のみに保存中）' : 'クラウド未設定（この端末のみに保存）';
  signout.hidden = !auth?.account;
  signout.onclick = () => auth.signOut();
  exportButton.onclick = exportBackup;
  importButton.onclick = () => file.click();
  file.onchange = async () => {
    if (!file.files[0]) return;
    await importBackup(file.files[0]);
    dialog.close();
  };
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
document.querySelector('#distance-adjust').oninput = event => {
  const input = event.target;
  if (input.value === '') data.monthAdjust[month.value] = null;
  else if (input.validity.valid) data.monthAdjust[month.value] = input.valueAsNumber;
  else return;
  save();
  updateCalculatedCells();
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

function persistState() {
  localStorage.setItem(fieldsKey, JSON.stringify(state));
}

function exportBackup() {
  const doc = { app: 'unkou-portal', version: 1, exportedAt: new Date().toISOString(), fields: state };
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'unkou-backup_' + today.replace(/-/g, '') + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  status.textContent = 'バックアップを書き出しました';
}

async function importBackup(file) {
  try {
    const { fields, skipped } = parseBackup(JSON.parse(await file.text()));
    const count = Object.keys(fields).length;
    if (!count) { status.textContent = '取り込める項目がありませんでした'; return; }
    const now = Date.now();
    for (const [key, value] of Object.entries(fields)) state[key] = { v: value, t: now };
    persistState();
    data = fromFields(stateValues(state), data.view);
    lastFields = toFields(data);
    render();
    status.textContent = count + '項目を取り込みました' + (skipped ? '（読み取れない' + skipped + '項目は除外）' : '');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncCloud, 600);
  } catch {
    status.textContent = 'バックアップを読み込めませんでした。ファイルを確認してください';
  }
}

async function syncCloud() {
  if (!cloud || syncing) return;
  if (!navigator.onLine) {
    status.textContent = 'オフライン・接続後に自動保存します';
    return;
  }
  syncing = true;
  let retryIn = 0;
  try {
    const result = await syncOnce(JSON.parse(JSON.stringify(state)), cloud);
    state = mergeFields(state, result.fields);
    persistState();
    data = fromFields(stateValues(state), data.view);
    lastFields = toFields(data);
    if (!document.activeElement?.matches('input,select,textarea') && !dialog.open) render();
    else updateCalculatedCells();
    if (sameState(state, result.fields)) status.textContent = 'クラウドに保存済み';
    else { status.textContent = 'クラウドに保存中…'; retryIn = 600; }
  } catch (error) {
    if (error.code === 'auth') {
      cloud = null;
      status.textContent = 'サインインしてください';
      signinButton.hidden = false;
    } else if (error.code === 'format') {
      status.textContent = error.message;
    } else {
      status.textContent = error.code === 'conflict' ? error.message : '通信を確認してください・保存を自動再試行します';
      retryIn = 5000;
    }
  } finally {
    syncing = false;
    if (retryIn) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(syncCloud, retryIn);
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

signinButton.onclick = () => auth?.signIn();
(async () => {
  auth = createAuth(config);
  if (!auth) { status.textContent = LOCAL_ONLY; return; }
  try {
    await auth.init();
  } catch {
    status.textContent = 'サインイン機能を初期化できませんでした';
    return;
  }
  if (auth.account) {
    cloud = new GraphCloud(() => auth.getToken(), config.dataPath || '運行記録簿アプリ/records.json');
    signinButton.hidden = true;
    syncCloud();
  } else {
    signinButton.hidden = false;
    status.textContent = 'サインインして同期';
  }
})();

document.querySelector('#download-excel').onclick = async () => {
  const button = document.querySelector('#download-excel');
  button.disabled = true;
  try {
    const { createWorkbook } = await import('./excel.js');
    const mileage = calculate(data.records, data.settings, data.monthAdjust);
    const rows = [['日にち', '休日', '出発時距離（km）', '帰着距離（km）', '業務走行（km）', '通勤（km）', '私用走行（km）', '給油時走行距離（km）', '給油量（L）', '備考']];
    const [year, selectedMonth] = month.value.split('-').map(Number);
    const last = new Date(Date.UTC(year, selectedMonth, 0)).getUTCDate();
    for (let day = 1; day <= last; day++) {
      const date = month.value + '-' + String(day).padStart(2, '0');
      const record = data.records[date] ?? {};
      const values = mileage.get(date) ?? {};
      const business = values.invalid ? '要確認' : values.business;
      const personal = values.invalid ? '要確認' : values.private;
      rows.push([date, record.holiday ? '休日' : '', values.recalcStart ?? record.start, values.recalcReturning ?? values.returning,
        business, values.commute ?? (record.commuteSelected ? data.settings.commuteDistance ?? 0 : 0),
        personal, record.fuelOdometer, record.fuelLiters, record.note ?? '']);
    }
    const totals = monthlyTotals(mileage, month.value, data.settings.fuelPrice);
    rows.push(['当月合計', null, null, null, totals.business, mileage.commuteAdjustments.get(month.value)?.total ?? 0, totals.personal]);
    rows.push(['ガソリン単価（円/L）', data.settings.fuelPrice]);
    rows.push(['私用ガソリン代（円）', totals.fuel]);
    rows.push(['私用ガソリン代の計算', '私用走行 ÷ 14 × ガソリン単価（円未満四捨五入）']);
    const adjustment = adjustmentText(mileage.commuteAdjustments.get(month.value), data.settings.commuteAdjustment !== false);
    rows.push(['差分調整', data.settings.commuteAdjustment === false ? 'OFF' : 'ON']);
    if (adjustment) rows.push(['通勤調整', adjustment]);
    const inputAdjustment = businessInputText(mileage.businessInputAdjustments.get(month.value));
    if (inputAdjustment) rows.push(['業務走行手入力', inputAdjustment]);
    const recalcDays = [...mileage].filter(([date, values]) => date.slice(0, 7) === month.value && values.manualBusiness)
      .map(([date, values]) => date.slice(5).replace('-', '/') + '：' + number.format(recalcDistanceOf(values)));
    if (recalcDays.length) rows.push(['再計算距離', recalcDays.join('、')]);
    const distanceAdjustment = mileage.distanceAdjustments.get(month.value);
    if (distanceAdjustment) {
      rows.push(['走行距離調整（km）', distanceAdjustment.requested]);
      rows.push(['走行距離調整の内訳', distanceAdjustmentText(distanceAdjustment)]);
    }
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
