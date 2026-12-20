import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createWorkbook } from '../public/excel.js';
import { calculate, monthlyTotals, adjustmentText } from '../public/calc.js';

const records = { '2026-12-01': { start: 1000, commuteSelected: true, note: '備考 <&>' }, '2026-12-02': { start: 1010, holiday: true }, '2026-12-03': { start: 1030, holiday: true, fuelOdometer: 1030, fuelLiters: 12.5 }, '2026-12-04': { start: 1045 } };
const settings = { commuteDistance: 40, normal: 'business', holiday: 'private', fuelPrice: 168, commuteAdjustment: true };
const m = calculate(records, settings);
const t = monthlyTotals(m, '2026-12', 168);
const rows = [['日にち', '休日', '出発時距離（km）', '帰着距離（km）', '業務走行（km）', '通勤（km）', '私用走行（km）', '給油時走行距離（km）', '給油量（L）', '備考']];
for (let d = 1; d <= 31; d++) {
  const date = '2026-12-' + String(d).padStart(2, '0'); const r = records[date] ?? {}; const v = m.get(date) ?? {};
  rows.push([date, r.holiday ? '休日' : '', r.start, v.returning, v.business, v.commute ?? 0, v.private, r.fuelOdometer, r.fuelLiters, r.note ?? '']);
}
rows.push(['当月合計', null, null, null, t.business, 40, t.personal]);
rows.push(['差分調整', 'ON']); rows.push(['通勤調整', adjustmentText(m.commuteAdjustments.get('2026-12'), true)]);
const blob = createWorkbook(rows);
assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
writeFileSync('/tmp/unkou-test.xlsx', Buffer.from(await blob.arrayBuffer()));
const py = spawnSync('python3', ['-I', '-c', `
import openpyxl
wb = openpyxl.load_workbook('/tmp/unkou-test.xlsx'); ws = wb['運行記録簿']
h = ws['A1']
assert h.font.name == 'Meiryo UI' and h.font.b, h.font.name
assert h.fill.fgColor.rgb == '00D9D9D9' or h.fill.fgColor.rgb == 'FFD9D9D9', h.fill.fgColor.rgb
assert h.font.color.rgb in ('FF000000','00000000'), h.font.color.rgb
assert ws['B2'].font.name == 'Meiryo UI'
assert ws['A1'].value == '日にち' and ws['J1'].value == '備考'
assert ws['J2'].value == '備考 <&>'
assert ws['E33'].value == ${t.business} and ws['G33'].value == ${t.personal}
assert ws.freeze_panes == 'A2'
print('openpyxl OK', ws.max_row)
`], { encoding: 'utf8' });
console.log(py.stdout.trim(), py.stderr.trim());
assert.equal(py.status, 0);
console.log('excel.test: OK');
