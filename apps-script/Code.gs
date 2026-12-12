/**
 * Мост Клары: Google Таблица «Клара · база» + Google Календарь → приложение на телефоне.
 * Вставляется в Таблицу: Расширения → Apps Script. Секретный ключ хранится только
 * в свойствах скрипта и на телефоне, в этом файле его нет.
 */
const TZ = 'Europe/Istanbul';
const PACKET_FOLDER = 'Клара → приложение';

const SHEETS = {
  tasks: { name: 'Задачи', key: 'id', cols: [
    ['id','id'],['title','название'],['note','заметка'],['source','откуда'],['date','дата'],['start','начало'],['end','конец'],
    ['block','часть дня'],['work','с Кларой'],['hard','жёсткая'],['deadline','дедлайн'],['study','учёба'],['learnId','id обучения'],
    ['repeat','повтор'],['days','дни недели'],['skip','пропуски'],['track','учитывать в серии'],['done','выполнено'],['doneAt','когда выполнено'],
    ['moves','переносов'],['created','создано'],['helpSession','день сессии с Кларой'],['helpSessionUrl','ссылка на сессию с Кларой'],['timeWas','было время']] },
  done: { name: 'Отметки', key: 'key', cols: [['key','ключ'],['at','когда']] },
  failed: { name: 'Не получилось', key: 'key', cols: [['key','ключ'],['title','название'],['day','день'],['at','когда']] },
  days: { name: 'Дни', key: 'date', cols: [['date','дата'],['mood','настроение'],['energy','энергия'],['sleep_q','сон'],['nap','дневной сон'],
    ['protein','белок'],['note','пара слов о дне'],['updatedAt','обновлено']] },
  conflicts: { name: 'Пересечения', key: 'id', cols: [['id','id'],['day','день'],['text','текст'],['options','варианты (id и подпись)'],['chosen','выбрано'],['applied','применено']] },
  settings: { name: 'Настройки', key: 'k', cols: [['k','ключ'],['v','значение']] }
};
const BOOL = { work:1, hard:1, study:1, track:1, done:1, applied:1 };
const LIST = { days:1, skip:1 };

/* ---------- вход ---------- */
function doGet() {
  return ContentService.createTextOutput('Мост Клары работает. Данные отдаются только приложению с ключом.');
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || req.key !== key) throw new Error('Неверный ключ');
    out = { ok: true, data: run_(req) };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function run_(req) {
  switch (req.action) {
    case 'ping': return { time: new Date().toISOString() };
    case 'load': return load_(req.from, req.to);
    case 'events': return { events: events_(req.from, req.to) };
    case 'batch': return withLock_(() => (req.ops || []).map(op => { try { return { ok: true, r: apply_(op) }; } catch (e) { return { ok: false, error: String(e.message || e) }; } }));
    default: return withLock_(() => apply_(req));
  }
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- операции записи (их же принимают пакеты от Клары) ---------- */
function apply_(op) {
  switch (op.action) {
    case 'putTask': return upsert_('tasks', op.task);
    case 'delTask': return remove_('tasks', op.id);
    case 'mark': return op.on === false ? remove_('done', op.key) : upsert_('done', { key: op.key, at: op.at || new Date().toISOString() });
    case 'fail': return op.on === false ? remove_('failed', op.key) : upsert_('failed', { key: op.key, title: op.title || '', day: op.day || '', at: op.at || new Date().toISOString() });
    case 'day': return upsert_('days', Object.assign({ date: op.date, note: op.note || '', updatedAt: new Date().toISOString() }, op.answers || {}));
    case 'conflict': return upsert_('conflicts', op.conflict);
    case 'chooseConflict': return patch_('conflicts', op.id, { chosen: op.chosen });
    case 'setting': return upsert_('settings', { k: op.k, v: typeof op.v === 'string' ? op.v : JSON.stringify(op.v) });
    case 'evCreate': return evCreate_(op);
    case 'evUpdate': return evUpdate_(op);
    case 'evDelete': return evDelete_(op);
    default: throw new Error('Неизвестное действие: ' + op.action);
  }
}

/* ---------- таблица ---------- */
function sheet_(kind) {
  const def = SHEETS[kind];
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(def.name);
  if (!sh) { sh = ss.insertSheet(def.name); sh.appendRow(def.cols.map(c => c[1])); }
  const head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
  def.cols.forEach(c => { if (head.indexOf(c[1]) < 0) { head.push(c[1]); sh.getRange(1, head.length).setValue(c[1]); } });
  const idx = {}; def.cols.forEach(c => idx[c[0]] = head.indexOf(c[1]));
  return { sh, def, head, idx };
}

function toCell_(k, v) {
  if (v === null || v === undefined) return '';
  if (BOOL[k]) return v === true || v === 'да' ? 'да' : '';
  if (Array.isArray(v)) return LIST[k] ? v.join(',') : JSON.stringify(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function fromRow_(def, idx, row) {
  const o = {};
  def.cols.forEach(([k]) => {
    let v = idx[k] >= 0 ? row[idx[k]] : '';
    if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    v = v === null || v === undefined ? '' : String(v);
    if (BOOL[k]) { o[k] = v === 'да' || v === 'TRUE' || v === 'true'; return; }
    if (v === '') return;
    if (k === 'days') o[k] = v.split(',').filter(s => s !== '').map(Number);
    else if (k === 'skip') o[k] = v.split(',').filter(Boolean);
    else if (k === 'moves') o[k] = Number(v) || 0;
    else if (k === 'options') { try { o[k] = JSON.parse(v); } catch (_) { o[k] = []; } }
    else o[k] = v;
  });
  return o;
}

function readAll_(kind) {
  const { sh, def, idx } = sheet_(kind);
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, sh.getLastColumn()).getValues().map(r => fromRow_(def, idx, r)).filter(o => o[def.key]);
}

function findRow_(sh, col, id) {
  const n = sh.getLastRow() - 1;
  if (n < 1) return -1;
  const vals = sh.getRange(2, col + 1, n, 1).getValues();
  for (let i = 0; i < n; i++) if (String(vals[i][0]) === String(id)) return i + 2;
  return -1;
}

function upsert_(kind, obj) {
  const { sh, def, head, idx } = sheet_(kind);
  const id = obj && obj[def.key];
  if (!id) throw new Error('Нет ' + def.key);
  let r = findRow_(sh, idx[def.key], id);
  const width = head.length;
  let row;
  if (r < 0) { r = sh.getLastRow() + 1; row = new Array(width).fill(''); }
  else row = sh.getRange(r, 1, 1, width).getValues()[0];
  def.cols.forEach(([k]) => { if (k in obj) row[idx[k]] = toCell_(k, obj[k]); });
  const range = sh.getRange(r, 1, 1, width);
  range.setNumberFormat('@');
  range.setValues([row.map(v => v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : v)]);
  return { id };
}

function patch_(kind, id, fields) {
  const o = {}; o[SHEETS[kind].key] = id;
  return upsert_(kind, Object.assign(o, fields));
}

function remove_(kind, id) {
  const { sh, def, idx } = sheet_(kind);
  const r = findRow_(sh, idx[def.key], id);
  if (r > 0) sh.deleteRow(r);
  return { id, removed: r > 0 };
}

function settings_() {
  const s = {};
  readAll_('settings').forEach(o => s[o.k] = o.v);
  return s;
}

/* ---------- чтение для приложения ---------- */
function load_(from, to) {
  const since = new Date(Date.now() - 120 * 864e5).toISOString();
  const s = settings_();
  delete s['calendar.health'];
  return {
    tasks: readAll_('tasks'),
    done: readAll_('done').filter(d => !d.at || d.at >= since),
    failed: readAll_('failed').filter(d => !d.at || d.at >= since),
    days: readAll_('days').filter(d => d.date >= since.slice(0, 10)),
    conflicts: readAll_('conflicts').filter(c => !c.applied || c.day >= since.slice(0, 10)),
    settings: s,
    events: from && to ? events_(from, to) : [],
    now: new Date().toISOString()
  };
}

/* ---------- календарь (через службу Google Calendar API) ---------- */
function cals_() {
  const health = settings_()['calendar.health'];
  const list = [{ k: 'main', id: 'primary' }];
  if (health) list.push({ k: 'health', id: health, ro: true });
  return list;
}

function events_(from, to) {
  if (typeof Calendar === 'undefined') throw new Error('Не подключена служба Google Calendar API в Apps Script');
  const out = [];
  cals_().forEach(c => {
    let token;
    do {
      const res = Calendar.Events.list(c.id, { timeMin: from + 'T00:00:00+03:00', timeMax: to + 'T23:59:59+03:00', singleEvents: true,
        orderBy: 'startTime', maxResults: 250, timeZone: TZ, pageToken: token });
      (res.items || []).forEach(ev => {
        if (ev.status === 'cancelled') return;
        const s = ev.start || {}, e = ev.end || {};
        out.push({ id: ev.id, cal: c.k, ro: !!c.ro, title: ev.summary || '(без названия)', desc: ev.description || '',
          start: s.dateTime || s.date, end: e.dateTime || e.date, allDay: !s.dateTime, rec: !!ev.recurringEventId, color: ev.colorId || '' });
      });
      token = res.nextPageToken;
    } while (token);
  });
  return out;
}

function when_(date, start, end) {
  if (!start) {
    const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
    return { start: { date: date }, end: { date: d.toISOString().slice(0, 10) } };
  }
  let fin = end;
  if (!fin) { const [h, m] = start.split(':').map(Number); const t = h * 60 + m + 30; fin = ('0' + Math.min(23, Math.floor(t / 60))).slice(-2) + ':' + ('0' + (t >= 1440 ? 59 : t % 60)).slice(-2); }
  return { start: { dateTime: date + 'T' + start + ':00', timeZone: TZ }, end: { dateTime: date + 'T' + fin + ':00', timeZone: TZ } };
}

function evCreate_(op) {
  const study = !!op.study;
  const desc = (study ? 'Обучение: самостоятельно\n' : '') + (op.note ? op.note + '\n\n' : '') + 'Откуда: вручную в приложении «Центр управления»\nДобавлено через приложение «Центр управления»';
  const body = Object.assign({ summary: (study ? '📚 ' : '') + op.title, description: desc }, when_(op.date, op.start, op.end));
  if (study) body.colorId = '1';
  if (op.remind !== undefined && op.remind !== '') body.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: Number(op.remind) }] };
  const ev = Calendar.Events.insert(body, 'primary');
  return { id: ev.id };
}

function evUpdate_(op) {
  if (op.cal && op.cal !== 'main') throw new Error('Календарь «Здоровье» приложение не меняет');
  const body = {};
  if (op.title !== undefined) body.summary = op.title;
  if (op.date) Object.assign(body, when_(op.date, op.start, op.end));
  Calendar.Events.patch(body, 'primary', op.id);
  return { id: op.id };
}

function evDelete_(op) {
  if (op.cal && op.cal !== 'main') throw new Error('Календарь «Здоровье» приложение не меняет');
  Calendar.Events.remove('primary', op.id);
  return { id: op.id };
}

/* ---------- пакеты от Клары: JSON-файлы в папке «Клара → приложение» ---------- */
function importPackets() {
  const it = DriveApp.getFoldersByName(PACKET_FOLDER);
  if (!it.hasNext()) return;
  const folder = it.next();
  const me = Session.getEffectiveUser().getEmail();
  const files = folder.getFiles();
  const log = [];
  while (files.hasNext()) {
    const f = files.next();
    if (f.getOwner() && f.getOwner().getEmail() !== me) continue;
    let pack;
    try { pack = JSON.parse(f.getBlob().getDataAsString('UTF-8')); } catch (e) { log.push(f.getName() + ': не JSON'); continue; }
    const ops = Array.isArray(pack) ? pack : (pack.ops || []);
    const res = withLock_(() => ops.map(op => { try { apply_(op); return 'ok'; } catch (e) { return String(e.message || e); } }));
    log.push(f.getName() + ': ' + res.filter(r => r === 'ok').length + '/' + ops.length);
    f.setTrashed(true);
  }
  if (log.length) upsert_('settings', { k: 'packets.last', v: new Date().toISOString() + ' ' + log.join('; ') });
}

/* ---------- настройка: запустить один раз из редактора ---------- */
function setup() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('KEY');
  if (!key) { key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 40); props.setProperty('KEY', key); }
  if (!DriveApp.getFoldersByName(PACKET_FOLDER).hasNext()) DriveApp.createFolder(PACKET_FOLDER);
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'importPackets').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('importPackets').timeBased().everyMinutes(15).create();
  events_(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'), Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'));
  console.log('Готово. Твой ключ для приложения: ' + key);
  return key;
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Клара').addItem('Показать ключ приложения', 'showKey').addToUi();
}

function showKey() {
  const key = PropertiesService.getScriptProperties().getProperty('KEY') || 'ещё нет — запусти setup';
  SpreadsheetApp.getUi().alert('Ключ для приложения', key, SpreadsheetApp.getUi().ButtonSet.OK);
}
