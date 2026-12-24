// 項目単位の保存形式、競合解決（項目ごとの更新時刻）、OneDrive(Graph)連携。
// 現行の項目名（record:日付:項目 / setting:項目）と検証ルールをそのまま引き継いでいる。

export const RECORD_FIELDS = ['start', 'holiday', 'split', 'note', 'commuteSelected', 'holidayBusiness', 'businessInput', 'fuelOdometer', 'fuelLiters'];
export const SETTING_FIELDS = ['normal', 'holiday', 'fuelPrice', 'commuteDistance', 'commuteAdjustment'];
export const DEFAULT_SETTINGS = { normal: 'business', holiday: 'private', fuelPrice: null, commuteDistance: 0, commuteAdjustment: true };

export function toFields(source) {
  const fields = {};
  for (const [date, row] of Object.entries(source.records)) {
    for (const [field, value] of Object.entries(row)) {
      if (RECORD_FIELDS.includes(field)) fields['record:' + date + ':' + field] = value;
    }
  }
  for (const field of SETTING_FIELDS) fields['setting:' + field] = source.settings[field] ?? null;
  for (const [month, km] of Object.entries(source.monthAdjust ?? {})) fields['month:' + month + ':distanceAdjust'] = km ?? null;
  return fields;
}

export function fromFields(fields, view) {
  const records = {};
  const settings = { ...DEFAULT_SETTINGS };
  const monthAdjust = {};
  for (const [key, value] of Object.entries(fields)) {
    const [kind, name, field] = key.split(':');
    if (kind === 'setting') settings[name] = value;
    if (kind === 'month') monthAdjust[name] = value;
    if (kind === 'record') {
      records[name] ??= {};
      records[name][field] = value;
    }
  }
  return { records, settings, monthAdjust, view };
}

const isInt = (value, max = 999999999) => Number.isSafeInteger(value) && value >= 0 && value <= max;
function realDate(text) {
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

// 現行 worker/api.mjs の validField と同じ規則（日付の実在チェックのみ追加）。
export function validField(key, value) {
  const record = /^record:(\d{4}-\d{2}-\d{2}):(\w+)$/.exec(key);
  if (record) {
    if (!realDate(record[1])) return false;
    switch (record[2]) {
      case 'start': case 'holidayBusiness': case 'businessInput': case 'fuelOdometer': return value === null || isInt(value);
      case 'holiday': case 'commuteSelected': return typeof value === 'boolean';
      case 'note': return typeof value === 'string' && value.length <= 20000;
      case 'split': return value === null || Boolean(value) && typeof value === 'object' && ['business', 'private'].every(k => isInt(value[k]));
      case 'fuelLiters': return value === null || Number.isFinite(value) && value >= 0 && value <= 99999.99 && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
      default: return false;
    }
  }
  if (/^month:\d{4}-(0[1-9]|1[0-2]):distanceAdjust$/.test(key)) return value === null || isInt(value, 999999);
  if (key === 'setting:normal' || key === 'setting:holiday') return value === 'business' || value === 'private';
  if (key === 'setting:commuteAdjustment') return typeof value === 'boolean';
  if (key === 'setting:commuteDistance') return value === null || isInt(value, 999999);
  if (key === 'setting:fuelPrice') return value === null || Number.isFinite(value) && value >= 0 && value <= 99999;
  return false;
}

// state: { キー: { v: 値, t: 最終更新(ms) } }
export const stateValues = state => Object.fromEntries(Object.entries(state).map(([key, entry]) => [key, entry.v]));

export function mergeFields(local, remote) {
  const merged = {};
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const a = local[key];
    const b = remote[key];
    merged[key] = !a ? b : !b ? a : a.t > b.t ? a : b;
  }
  return merged;
}

export function sameState(a, b) {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(key => b[key] && a[key].t === b[key].t && JSON.stringify(a[key].v) === JSON.stringify(b[key].v));
}

function cleanState(fields) {
  const clean = {};
  for (const [key, entry] of Object.entries(fields ?? {})) {
    if (entry && typeof entry === 'object' && Number.isFinite(entry.t) && 'v' in entry && validField(key, entry.v)) clean[key] = { v: entry.v, t: entry.t };
  }
  return clean;
}

// 書き出したバックアップ、現行(ChatGPT版)のクラウド形式 {fields}、現行の端末保存形式 {records, settings} を読み取る。
export function parseBackup(object) {
  let raw = {};
  if (object && typeof object === 'object') {
    if (object.fields && typeof object.fields === 'object') {
      for (const [key, entry] of Object.entries(object.fields)) {
        raw[key] = entry && typeof entry === 'object' && 'v' in entry && 't' in entry ? entry.v : entry;
      }
    } else if (object.records && typeof object.records === 'object') {
      raw = toFields({ records: object.records, settings: { ...DEFAULT_SETTINGS, ...object.settings } });
    }
  }
  const fields = {};
  let skipped = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (validField(key, value)) fields[key] = value;
    else skipped++;
  }
  return { fields, skipped };
}

const codeError = (message, code) => Object.assign(new Error(message), { code });

export class GraphCloud {
  constructor(getToken, path, fetchImpl = (...args) => globalThis.fetch(...args)) {
    this.getToken = getToken;
    this.path = path;
    this.fetch = fetchImpl;
  }
  url(suffix) {
    return 'https://graph.microsoft.com/v1.0/me/drive/root:/' + this.path.split('/').map(encodeURIComponent).join('/') + suffix;
  }
  async request(url, init = {}) {
    const token = await this.getToken();
    const response = await this.fetch(url, { cache: 'no-store', ...init, headers: { Authorization: 'Bearer ' + token, ...init.headers } });
    if (response.status === 401 || response.status === 403) throw codeError('サインインが必要です', 'auth');
    return response;
  }
  async load() {
    const meta = await this.request(this.url(''));
    if (meta.status === 404) return null;
    if (!meta.ok) throw codeError('OneDriveを読み込めません(' + meta.status + ')', 'network');
    const { eTag } = await meta.json();
    const content = await this.request(this.url(':/content'));
    if (content.status === 404) return null;
    if (!content.ok) throw codeError('OneDriveを読み込めません(' + content.status + ')', 'network');
    let doc;
    try { doc = await content.json(); } catch { throw codeError('保存ファイルの形式が不正です。上書きを中止しました', 'format'); }
    if (!doc || typeof doc !== 'object' || typeof doc.fields !== 'object' || Array.isArray(doc.fields)) throw codeError('保存ファイルの形式が不正です。上書きを中止しました', 'format');
    return { doc, etag: eTag };
  }
  async save(doc, etag) {
    const headers = { 'Content-Type': 'application/json' };
    if (etag) headers['If-Match'] = etag;
    const query = etag ? '' : '?@microsoft.graph.conflictBehavior=fail';
    const response = await this.request(this.url(':/content' + query), { method: 'PUT', headers, body: JSON.stringify(doc) });
    if (response.status === 412 || response.status === 409) throw codeError('他の端末が先に更新しました', 'conflict');
    if (!response.ok) throw codeError('OneDriveへ保存できません(' + response.status + ')', 'network');
    return (await response.json()).eTag;
  }
}

// クラウドの内容と端末の内容を項目ごとに新しい方でマージし、差があればOneDriveへ保存する。
// 保存はETag(If-Match)つき。他の端末が先に更新していたら読み直してやり直す。
export async function syncOnce(local, cloud, retries = 4) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const remote = await cloud.load();
    const remoteFields = cleanState(remote?.doc?.fields);
    const merged = mergeFields(local, remoteFields);
    if (remote && sameState(merged, remoteFields)) return { fields: merged, uploaded: false };
    try {
      await cloud.save({ app: 'unkou-portal', version: 1, savedAt: new Date().toISOString(), fields: merged }, remote?.etag);
      return { fields: merged, uploaded: true };
    } catch (error) {
      if (error.code !== 'conflict') throw error;
    }
  }
  throw codeError('他の端末と同時に更新されました。自動で再試行します', 'conflict');
}
