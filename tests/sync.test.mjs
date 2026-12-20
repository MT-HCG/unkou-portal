import assert from 'node:assert/strict';
import { GraphCloud, syncOnce, mergeFields, parseBackup, validField, toFields, fromFields, stateValues } from '../public/sync.js';

// OneDrive(Graph)の最小限の模擬。ETag(If-Match)と conflictBehavior=fail を再現する。
function fakeGraph() {
  const g = { file: null, etag: 0, puts: 0, failNextPut: null, calls: [] };
  g.fetch = async (url, init = {}) => {
    g.calls.push((init.method ?? 'GET') + ' ' + url);
    assert.equal(init.headers.Authorization, 'Bearer token');
    const isContent = url.includes(':/content');
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (!init.method || init.method === 'GET') {
      if (!g.file) return json({ error: 'notFound' }, 404);
      return isContent ? new Response(g.file) : json({ eTag: '"' + g.etag + '"' });
    }
    g.puts++;
    if (g.failNextPut) { const s = g.failNextPut; g.failNextPut = null; return json({}, s); }
    if (init.headers['If-Match'] ? init.headers['If-Match'] !== '"' + g.etag + '"' : g.file && url.includes('conflictBehavior=fail')) return json({ error: 'conflict' }, init.headers['If-Match'] ? 412 : 409);
    g.file = init.body; g.etag++;
    return json({ eTag: '"' + g.etag + '"' });
  };
  return g;
}
const cloudFor = g => new GraphCloud(async () => 'token', '運行記録簿アプリ/records.json', g.fetch);
const entry = (v, t) => ({ v, t });
const remoteFields = g => JSON.parse(g.file).fields;

// 初回: ファイルがなければ作成、URLは日本語パスをエンコード
let g = fakeGraph();
let r = await syncOnce({ 'record:2026-12-01:start': entry(1000, 10) }, cloudFor(g));
assert.equal(r.uploaded, true); assert.equal(remoteFields(g)['record:2026-12-01:start'].v, 1000);
assert.ok(g.calls[0].includes(encodeURIComponent('運行記録簿アプリ')));
// 差がなければ保存しない
const puts = g.puts;
r = await syncOnce(r.fields, cloudFor(g)); assert.equal(r.uploaded, false); assert.equal(g.puts, puts);

// 2台の端末: PC が 1000→1005 に更新(t=20)、iPhone が別の日を入力(t=30)
const pc = { 'record:2026-12-01:start': entry(1005, 20) };
const iphone = { 'record:2026-12-02:start': entry(1050, 30) };
await syncOnce(pc, cloudFor(g));
r = await syncOnce(iphone, cloudFor(g));
assert.equal(r.fields['record:2026-12-01:start'].v, 1005); assert.equal(r.fields['record:2026-12-02:start'].v, 1050);
assert.equal(remoteFields(g)['record:2026-12-01:start'].v, 1005);

// オフライン中の古い編集(t=15)は、他端末の新しい編集(t=20)を上書きしない
r = await syncOnce({ 'record:2026-12-01:start': entry(999, 15) }, cloudFor(g));
assert.equal(r.fields['record:2026-12-01:start'].v, 1005);
// 新しい編集(t=40)は反映される
r = await syncOnce({ 'record:2026-12-01:start': entry(1010, 40) }, cloudFor(g));
assert.equal(remoteFields(g)['record:2026-12-01:start'].v, 1010);

// 保存直前に他端末が更新(412) → 読み直して再試行し、両方の変更が残る
g.failNextPut = 412;
const before = g.puts;
r = await syncOnce({ 'setting:fuelPrice': entry(170, 50) }, cloudFor(g));
assert.equal(g.puts, before + 2); assert.equal(remoteFields(g)['setting:fuelPrice'].v, 170); assert.equal(remoteFields(g)['record:2026-12-02:start'].v, 1050);
// 新規作成の競合(409)も同様
g = fakeGraph(); g.failNextPut = 409;
r = await syncOnce({ 'setting:normal': entry('private', 1) }, cloudFor(g)); assert.equal(remoteFields(g)['setting:normal'].v, 'private');

// 競合が続く場合はエラー(code=conflict)。壊れたファイルは上書きしない
g = fakeGraph(); await syncOnce({ 'setting:normal': entry('business', 1) }, cloudFor(g));
const realFetch = g.fetch; g.fetch = async (url, init = {}) => init.method === 'PUT' ? new Response('{}', { status: 412 }) : realFetch(url, init);
await assert.rejects(syncOnce({ 'setting:fuelPrice': entry(1, 2) }, cloudFor(g)), { code: 'conflict' });
g = fakeGraph(); g.file = 'not json'; g.etag = 1;
await assert.rejects(syncOnce({ 'setting:fuelPrice': entry(1, 2) }, cloudFor(g)), { code: 'format' }); assert.equal(g.file, 'not json');
// 認証エラー
g = fakeGraph(); const auth = new GraphCloud(async () => 'token', 'a/b.json', async () => new Response('{}', { status: 401 }));
await assert.rejects(syncOnce({}, auth), { code: 'auth' });
// クラウド上の不正な項目は読み飛ばす
g = fakeGraph(); g.file = JSON.stringify({ fields: { 'record:2026-12-01:start': entry('x', 1), 'setting:normal': entry('business', 1) } }); g.etag = 1;
r = await syncOnce({}, cloudFor(g)); assert.deepEqual(Object.keys(r.fields), ['setting:normal']);

// マージ・変換・検証・取り込み
assert.deepEqual(mergeFields({ a: entry(1, 5) }, { a: entry(2, 5), b: entry(3, 1) }), { a: entry(2, 5), b: entry(3, 1) });
const data = { records: { '2026-12-01': { start: 1000, split: { business: 1, private: 2 }, note: 'メモ' } }, settings: { normal: 'business', holiday: 'private', fuelPrice: 168, commuteDistance: 40, commuteAdjustment: false } };
const fields = toFields(data);
assert.deepEqual(fromFields(fields, 'cards').records, data.records); assert.equal(fromFields(fields).settings.commuteAdjustment, false);
assert.equal(validField('record:2026-02-31:start', 1), false); assert.equal(validField('record:2026-12-01:fuelLiters', 12.345), false);
assert.equal(validField('record:2026-12-01:fuelLiters', 12.34), true); assert.equal(validField('setting:evil', 1), false);
// 現行(ChatGPT版)の端末保存形式 / クラウドGET形式 / 新バックアップ形式のどれも取り込める
let p = parseBackup(JSON.parse(JSON.stringify({ ...data, view: 'cards' }))); assert.equal(p.fields['record:2026-12-01:start'], 1000); assert.equal(p.skipped, 0);
p = parseBackup({ fields: { 'record:2026-12-01:split': { business: 5, private: 6 }, 'record:2026-12-01:start': 7, 'bad:key': 1 } });
assert.deepEqual(p.fields['record:2026-12-01:split'], { business: 5, private: 6 }); assert.equal(p.skipped, 1);
p = parseBackup({ fields: { 'record:2026-12-01:start': { v: 9, t: 1 } } }); assert.equal(p.fields['record:2026-12-01:start'], 9);
assert.deepEqual(parseBackup('x'), { fields: {}, skipped: 0 });
assert.deepEqual(stateValues({ a: entry(1, 2) }), { a: 1 });
console.log('sync.test: OK');
