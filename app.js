/* Центр управления полётом — приложение на телефон.
   Данные живут в Google Таблице владелицы и её Google Календаре; сюда они приходят
   через её собственный мост Apps Script по секретному ключу. В этом коде нет ни ключа,
   ни личных данных: адрес моста и ключ хранятся только на телефоне. */
'use strict';
const TZ = 'Europe/Istanbul';
const MAX_MOVES = 2, DAY_LIMIT = 7, MIN_LIMIT = 3, NORM_DAYS = 14;
const BLOCKS = { am: ['Утро', '11:59'], pm: ['День', '17:59'], ev: ['Вечер', '23:58'] };
const DONE_MARK = /^✅\s*/;
const WORK_RE = /^(обсудить|тема для помощника|тема для клары|уточнить|перезапустить)|клар|помощник|двойник|артефакт|коннектор|плагин|(^|[^а-яё])ии([^а-яё]|$)/i;
const WD_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'], WD_ORDER = [1, 2, 3, 4, 5, 6, 0];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const TAG = {
  regime: { name: 'Режим', c: 'var(--rep)' }, clara: { name: 'С Кларой', c: 'var(--clara)' }, mine: { name: 'Моя задача', c: 'var(--mine)' },
  study: { name: 'Учёба', c: 'var(--study)' }, cal: { name: 'Календарь', c: 'var(--acc)' }, health: { name: 'Здоровье', c: 'var(--health)' }
};
const DAY_Q = [
  ['mood', 'Настроение', [1, 2, 3, 4, 5]], ['energy', 'Энергия', [1, 2, 3, 4, 5]], ['sleep_q', 'Как спала', [1, 2, 3, 4, 5]],
  ['nap', 'Дневной сон', ['не было', 'был']], ['protein', 'Белок в каждом приёме еды', ['да', 'частично', 'не сегодня']]
];
const REMIND = [['', 'как обычно'], ['0', 'в момент'], ['10', 'за 10 мин'], ['30', 'за 30 мин'], ['60', 'за час'], ['120', 'за 2 часа'], ['1440', 'за день']];

/* ---------- мелочи ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sf = x => String(x).replace(/[^A-Za-z0-9_\-.~:@+]/g, '_');
const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const localDay = iso => iso ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso)) : '';
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const wday = d => new Date(d + 'T12:00:00Z').getUTCDay();
const dm = d => { const [, m, dd] = d.split('-'); return +dd + ' ' + MONTHS[+m - 1]; };
const dLabel = d => { const t = todayStr(); return d === t ? 'сегодня' : d === addDays(t, 1) ? 'завтра' : d === addDays(t, -1) ? 'вчера' : WD_SHORT[wday(d)] + ', ' + dm(d); };
const mondayOf = d => addDays(d, -((wday(d) + 6) % 7));
const cleanTitle = t => String(t || '').replace(DONE_MARK, '');
const clamp = v => Math.max(MIN_LIMIT, Math.min(DAY_LIMIT, Math.round(v)));
const plural = (n, a, b, c) => n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? b : c;
const uid = () => 'app-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };

/* ---------- хранение на телефоне ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
};
let cfg = LS.get('cc.cfg', { url: '', key: '' });
let S = LS.get('cc.state', null) || { tasks: [], done: {}, failed: {}, days: {}, conflicts: [], settings: {}, events: [], evFrom: '', evTo: '', loadedAt: '' };
let queue = LS.get('cc.queue', []);
let hidden = LS.get('cc.morningHidden', null);
const extraEv = {};           // недели вне загруженного диапазона: from → events
let tab = 'day', viewDay = todayStr(), weekOff = 0, busy = false;
const saveState = () => LS.set('cc.state', S);
const saveQueue = () => LS.set('cc.queue', queue);

function status(msg, err) { const el = $('#status'); el.textContent = msg || ''; el.className = 'status' + (err ? ' err' : ''); }
let toastT;
function toast(msg) {
  let el = $('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 3200);
}

/* ---------- связь с мостом ---------- */
async function call(body) {
  if (!cfg.url || !cfg.key) throw new Error('Нет адреса моста или ключа');
  const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ key: cfg.key }, body)), redirect: 'follow' });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Мост ответил ошибкой');
  return j.data;
}

function ingest(d) {
  const done = {}; (d.done || []).forEach(x => done[x.key] = x.at || '');
  const failed = {}; (d.failed || []).forEach(x => failed[x.key] = x);
  const days = {}; (d.days || []).forEach(x => days[x.date] = x);
  S.tasks = (d.tasks || []).map(t => Object.assign(t, { moves: +t.moves || 0 }));
  S.done = done; S.failed = failed; S.days = days; S.conflicts = d.conflicts || []; S.settings = d.settings || {};
  S.events = d.events || []; S.loadedAt = new Date().toISOString();
  // то, что ещё не ушло в Таблицу, накладываем поверх свежих данных
  queue.forEach(applyLocal);
  saveState();
}

async function sync(quiet) {
  if (busy || !cfg.url) return;
  busy = true; if (!quiet) status('Обновляю…');
  try {
    await flush(true);
    const t = todayStr(), from = addDays(mondayOf(t), -7), to = addDays(mondayOf(t), 20);
    const d = await call({ action: 'load', from, to });
    S.evFrom = from; S.evTo = to; ingest(d);
    for (const k in extraEv) delete extraEv[k]; tried.clear();
    status(queue.length ? 'Обновлено. Ждут отправки: ' + queue.length : 'Обновлено в ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    status(navigator.onLine ? 'Не получилось обновить: ' + e.message : 'Нет сети. Показываю сохранённое, отметки отправлю позже.', navigator.onLine);
  } finally { busy = false; render(); }
}

let flushing = false;
async function flush(inSync) {
  if (flushing || !queue.length || !cfg.url) return;
  flushing = true;
  const ops = queue.slice();
  try {
    const res = await call({ action: 'batch', ops });
    queue = queue.slice(ops.length); saveQueue();
    const bad = res.filter(r => !r.ok);
    if (bad.length) status('Не сохранилось: ' + bad.map(b => b.error).join('; '), true);
    if (!inSync && ops.some(o => /^ev/.test(o.action))) { flushing = false; return sync(true); }
  } catch (e) {
    status(navigator.onLine ? 'Не отправилось: ' + e.message + '. Попробую ещё раз.' : 'Нет сети. Сохраню на телефоне и отправлю позже.', navigator.onLine);
  } finally { flushing = false; }
}

/* одно действие: сразу на экране, потом в Таблицу/Календарь */
function act(...ops) { ops.forEach(op => { applyLocal(op); queue.push(op); }); saveQueue(); saveState(); render(); flush(); }

function applyLocal(op) {
  const now = new Date().toISOString();
  switch (op.action) {
    case 'putTask': { const i = S.tasks.findIndex(t => t.id === op.task.id); if (i >= 0) S.tasks[i] = Object.assign({}, S.tasks[i], op.task); else S.tasks.push(Object.assign({}, op.task)); break; }
    case 'delTask': S.tasks = S.tasks.filter(t => t.id !== op.id); break;
    case 'mark': if (op.on === false) delete S.done[op.key]; else S.done[op.key] = op.at || now; break;
    case 'fail': if (op.on === false) delete S.failed[op.key]; else S.failed[op.key] = { key: op.key, title: op.title, day: op.day, at: now }; break;
    case 'day': S.days[op.date] = Object.assign({}, S.days[op.date], op.answers, { date: op.date, note: op.note || '' }); break;
    case 'chooseConflict': { const c = S.conflicts.find(x => x.id === op.id); if (c) c.chosen = op.chosen; break; }
    case 'setting': S.settings[op.k] = op.v; break;
    case 'evCreate': if (!S.events.some(e => e.id === op.tmp)) S.events.push({ id: op.tmp, tmp: true, cal: 'main', title: (op.study ? '📚 ' : '') + op.title, desc: op.study ? 'Обучение:' : '',
      start: op.start ? op.date + 'T' + op.start + ':00' : op.date, end: op.end ? op.date + 'T' + op.end + ':00' : '', allDay: !op.start }); break;
    case 'evUpdate': S.events.forEach(e => { if (e.id !== op.id) return; if (op.title !== undefined) e.title = op.title;
      if (op.date) { e.start = op.start ? op.date + 'T' + op.start + ':00' : op.date; e.end = op.end ? op.date + 'T' + op.end + ':00' : ''; e.allDay = !op.start; } }); break;
    case 'evDelete': S.events = S.events.filter(e => e.id !== op.id); break;
  }
}

/* ---------- логика «Центра» ---------- */
const taskById = id => S.tasks.find(t => t.id === id);
const looksWork = t => WORK_RE.test((t.title || '') + ' ' + (t.note || ''));
const isWork = t => t.work === true || t.work === 'да' || (t.work == null && looksWork(t));
function tagOf(t) { return t.repeat ? TAG.regime : isWork(t) ? TAG.clara : t.study || t.learnId ? TAG.study : TAG.mine; }
const needOf = t => { if (!t || t.repeat || t.done) return ''; const m = []; if (!t.date) m.push('дату'); if (!t.start && !t.block) m.push('часть дня'); return m.join(' и '); };
const isStudyEv = e => /^(✅\s*)?📚/.test(String(e.title || '').trim()) || /Обучение:/.test(String(e.desc || ''));
const evDay = e => String(e.start).slice(0, 10);
const evTime = e => e.allDay ? '' : String(e.start).slice(11, 16);
const evEnd = e => e.allDay || !e.end ? '' : String(e.end).slice(11, 16);
const evDone = e => DONE_MARK.test(e.title) || (sf(e.id) in S.done) || (e.id in S.done);

function eventsFor(from, to) { // включительно
  let list = S.events;
  if (!(S.evFrom && from >= S.evFrom && to <= S.evTo)) list = Object.values(extraEv).flat();
  const out = [];
  for (const e of list) {
    if (e.allDay) { // многодневные — на каждый день
      const end = e.end ? addDays(String(e.end).slice(0, 10), -1) : evDay(e);
      for (let d = evDay(e); d <= end; d = addDays(d, 1)) if (d >= from && d <= to) out.push(Object.assign({}, e, { day: d }));
    } else { const d = evDay(e); if (d >= from && d <= to) out.push(Object.assign({}, e, { day: d })); }
  }
  return out;
}
const tried = new Set();
const haveEvents = (from, to) => (S.evFrom && from >= S.evFrom && to <= S.evTo) || Object.keys(extraEv).some(k => from >= k && to <= addDays(k, 6));
async function ensureEvents(from, to) {
  if (haveEvents(from, to) || !cfg.url || tried.has(from + to)) return;
  tried.add(from + to);
  try { const d = await call({ action: 'events', from, to }); extraEv[from] = d.events || []; render(); }
  catch (e) { status('Календарь на эти дни не загрузился: ' + e.message, true); }
}

/* все пункты одного дня */
function itemsFor(day) {
  const items = [];
  for (const t of S.tasks) {
    if (t.repeat) {
      if (t.repeat !== 'daily' || t.done === true) continue;
      if (t.date && day < t.date) continue;
      if (Array.isArray(t.skip) && t.skip.includes(day)) continue;
      if (Array.isArray(t.days) && t.days.length && !t.days.includes(wday(day))) continue;
      const rkey = 'rep__' + t.id + '__' + day;
      items.push({ kind: 'task', t, tid: t.id, day, rkey, repeat: true, time: t.start || '', et: t.end || '', block: t.start ? '' : t.block || '',
        done: rkey in S.done, fkey: sf(rkey + '__' + day), tag: TAG.regime, track: t.track !== false });
    } else if (t.date === day) {
      items.push({ kind: 'task', t, tid: t.id, day, time: t.start || '', et: t.end || '', block: t.start ? '' : t.block || '', done: !!t.done,
        fkey: sf('task__' + t.id + '__' + day), tag: tagOf(t), need: needOf(t) });
    }
  }
  for (const e of eventsFor(day, day)) {
    items.push({ kind: 'ev', e, id: e.id, day, time: evTime(e), et: evEnd(e), allDay: e.allDay, done: evDone(e), fkey: sf(e.id + '__' + day),
      tag: e.cal === 'health' ? TAG.health : isStudyEv(e) ? TAG.study : TAG.cal });
  }
  items.forEach(i => { i.failed = i.fkey in S.failed; });
  return items;
}
const sortKey = i => i.time || (BLOCKS[i.block] ? BLOCKS[i.block][1] : '99');
const partOf = i => i.time ? (i.time < '12:00' ? 'am' : i.time < '18:00' ? 'pm' : 'ev') : (BLOCKS[i.block] ? i.block : '');

/* обычные задачи дня — то, что считается в норму */
function loadList(day) {
  const a = S.tasks.filter(t => !t.repeat && t.date === day);
  if (day === todayStr()) S.tasks.forEach(t => { if (!t.repeat && t.date && t.date < day && !t.done && !a.includes(t)) a.push(t); });
  return a;
}
const baseNorm = () => clamp(+S.settings['norm.base'] || DAY_LIMIT);
function busyHours(day) {
  const iv = eventsFor(day, day).filter(e => e.cal !== 'health' && !e.allDay).map(e => { const s = toMin(evTime(e)); const en = evEnd(e) ? toMin(evEnd(e)) : s + 30; return [s, Math.max(en, s)]; }).sort((a, b) => a[0] - b[0]);
  let total = 0, cur = null;
  for (const [s, e] of iv) { if (!cur || s > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [s, e]; } else cur[1] = Math.max(cur[1], e); }
  if (cur) total += cur[1] - cur[0];
  return total / 60;
}
const limitFor = day => { const h = busyHours(day); return Math.max(MIN_LIMIT, baseNorm() - (h > 5 ? 4 : h >= 3 ? 2 : 0)); };
const hoursText = h => (Math.round(h * 10) / 10).toString().replace('.', ',');

function normProposal() {
  const checked = S.settings['norm.checkedAt'];
  const today = todayStr(), start = addDays(today, -NORM_DAYS);
  if (checked && localDay(checked) > start) return null;
  const days = S.tasks.filter(t => t.done && !t.repeat && t.doneAt).map(t => localDay(t.doneAt));
  if (!days.some(d => d <= start)) return null;
  const win = days.filter(d => d >= start && d < today);
  if (new Set(win).size < 7) return null;
  const avg = win.length / NORM_DAYS, next = clamp(avg), base = baseNorm();
  if (next === base) { return null; }
  return { avg: hoursText(avg), next, base };
}

const moveCandidates = (list, day) => list.filter(t => !t.done && (t.moves || 0) < MAX_MOVES && !(t.deadline && t.deadline <= day))
  .sort((a, b) => (!!a.deadline - !!b.deadline) || String(b.deadline || '').localeCompare(String(a.deadline || '')) || (a.moves || 0) - (b.moves || 0) || String(b.created || '').localeCompare(String(a.created || '')));
function freeDay(t, day, taken, anyDay) {
  for (let i = 1; i <= 21; i++) {
    const d = addDays(day, i);
    if (!anyDay && t.deadline && d > t.deadline) return '';
    if (loadList(d).length + (taken[d] || 0) < limitFor(d)) return d;
  }
  return '';
}
function moveTask(id, to) {
  const t = taskById(id); if (!t) return;
  const today = todayStr(), upd = { id, date: to };
  if (t.date && t.date <= today && to > t.date) upd.moves = (t.moves || 0) + 1;
  if (t.deadline && to > t.deadline) upd.deadline = to;
  act({ action: 'putTask', task: upd });
  toast('Перенесла на ' + dLabel(to));
}

function yesterdayMissed() {
  const y = addDays(todayStr(), -1), out = [];
  for (const i of itemsFor(y)) {
    if (i.done || i.failed) continue;
    if (i.kind === 'task' && i.repeat && i.track) out.push(i);
    if (i.kind === 'ev' && i.e.cal === 'main' && !i.e.allDay) out.push(i);
  }
  return out;
}

/* ---------- отметки ---------- */
function toggleDone(i, on) {
  const ops = [];
  if (on && i.failed) ops.push({ action: 'fail', key: i.fkey, on: false });
  if (i.kind === 'task') {
    if (i.repeat) ops.push({ action: 'mark', key: i.rkey, on });
    else ops.push({ action: 'putTask', task: { id: i.tid, done: on, doneAt: on ? new Date().toISOString() : '' } });
  } else {
    const e = i.e;
    ops.push({ action: 'mark', key: sf(e.id), on });
    if (e.cal === 'main' && !e.rec && !e.tmp && on !== DONE_MARK.test(e.title)) ops.push({ action: 'evUpdate', id: e.id, cal: 'main', title: on ? '✅ ' + cleanTitle(e.title) : cleanTitle(e.title) });
  }
  act(...ops);
}
function toggleFail(i) {
  const title = i.kind === 'task' ? i.t.title : cleanTitle(i.e.title);
  act({ action: 'fail', key: i.fkey, title, day: i.day, on: !i.failed });
}

/* ---------- отрисовка ---------- */
let current = {}; // id пункта → пункт, для кнопок
function itemHtml(i, opts) {
  const id = i.kind === 'task' ? (i.rkey || 'task:' + i.tid) : 'ev:' + i.id + ':' + i.day;
  current[id] = i;
  const title = i.kind === 'task' ? i.t.title : cleanTitle(i.e.title);
  const meta = [];
  if (i.time) meta.push(i.time + (i.et ? '–' + i.et : ''));
  else if (BLOCKS[i.block]) meta.push(BLOCKS[i.block][0].toLowerCase());
  else if (i.allDay) meta.push('весь день');
  if (opts && opts.showDay) meta.push(dLabel(i.day));
  meta.push(`<span class="tag" style="color:${i.tag.c}">${i.tag.name}</span>`);
  if (i.kind === 'task' && !i.repeat) {
    if (i.t.hard === true || i.t.hard === 'да') meta.push('важное · 5 ✦');
    if (i.t.deadline && !i.done) meta.push('срок ' + dm(i.t.deadline));
    if (i.t.moves) meta.push(`<span class="${i.t.moves >= MAX_MOVES ? 'over' : ''}">перенос ×${i.t.moves}</span>`);
    if (i.need && !i.done) meta.push(`<span class="over">выбери ${esc(i.need)}</span>`);
  }
  if (i.failed) meta.push('не сегодня');
  if (i.e && i.e.tmp) meta.push('сохраняю…');
  return `<div class="item ${i.done ? 'done' : ''} ${i.failed ? 'fail' : ''}" style="--c:${i.tag.c}">
    <button class="chk" data-act="done" data-id="${esc(id)}" aria-label="Отметить">${i.done ? '✓' : i.failed ? '–' : ''}</button>
    <div class="body" data-act="open" data-id="${esc(id)}"><div class="t">${esc(title)}</div><div class="meta">${meta.join('<span>·</span>')}</div></div>
    <button class="more" data-act="open" data-id="${esc(id)}" aria-label="Действия">⋯</button></div>`;
}

function render() {
  current = {};
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const t = todayStr();
  $('#today').textContent = WD_SHORT[wday(t)] + ', ' + dm(t) + ' · по Стамбулу';
  $('#fab').hidden = tab === 'more';
  if (!cfg.url || !cfg.key) { tab = 'more'; document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === 'more')); }
  $('#view').innerHTML = tab === 'day' ? renderDay() : tab === 'week' ? renderWeek() : renderMore();
}

function renderDay() {
  const t = todayStr(), d = viewDay, isToday = d === t;
  ensureEvents(d, d);
  const tabs = [[addDays(t, -1), 'Вчера'], [t, 'Сегодня'], [addDays(t, 1), 'Завтра']];
  let h = `<div class="tabs">${tabs.map(([x, n]) => `<button data-act="day" data-d="${x}" class="${x === d ? 'on' : ''}">${n}</button>`).join('')}${tabs.some(x => x[0] === d) ? '' : `<button class="on">${dLabel(d)}</button>`}</div>`;
  if (isToday) h += morningCard() + normCard() + conflictCards();
  const items = itemsFor(d);
  const groups = { tail: [], need: [], am: [], pm: [], ev: [], none: [], done: [] };
  if (isToday) {
    S.tasks.filter(x => !x.repeat && !x.done && x.date && x.date < d).forEach(x => groups.tail.push({ kind: 'task', t: x, tid: x.id, day: x.date, time: x.start || '', block: x.block || '', fkey: sf('task__' + x.id + '__' + x.date), tag: tagOf(x), done: false }));
    eventsFor(addDays(d, -3), addDays(d, -1)).filter(e => !e.rec && !e.allDay && !e.tmp && !evDone(e)).forEach(e => {
      const fk = sf(e.id + '__' + e.day); if (!(fk in S.failed)) groups.tail.push({ kind: 'ev', e, id: e.id, day: e.day, time: evTime(e), et: evEnd(e), fkey: fk, tag: e.cal === 'health' ? TAG.health : isStudyEv(e) ? TAG.study : TAG.cal, done: false });
    });
    S.tasks.filter(x => !x.repeat && !x.done && !x.date).forEach(x => groups.need.push({ kind: 'task', t: x, tid: x.id, day: d, fkey: sf('task__' + x.id + '__' + d), tag: tagOf(x), need: needOf(x), done: false }));
    groups.tail.forEach(i => i.failed = i.fkey in S.failed);
  }
  items.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  for (const i of items) {
    if (i.done && isToday) groups.done.push(i);
    else if (isToday && i.need && !i.done) groups.need.push(i);
    else groups[partOf(i) || 'none'].push(i);
  }
  const G = [['tail', 'Хвосты · просроченные', '#ff9fb3'], ['need', 'Выбери дату или часть дня', '#ff9a3c'], ['am', 'Утро', '#ffd27a'], ['pm', 'День', '#8fd0ff'],
    ['ev', 'Вечер', '#b49cff'], ['none', 'Без времени', '#97a6d6'], ['done', 'Сделано сегодня', '#3fa36b']];
  let any = false;
  for (const [k, name, c] of G) {
    if (!groups[k].length) continue; any = true;
    h += `<div class="grp" style="color:${c}">${name} · ${groups[k].length}</div>` + groups[k].map(i => itemHtml(i, { showDay: k === 'tail' })).join('');
    if (k === 'pm' && d >= t) h += `<div class="small" style="margin:2px 4px">Обед 13:00–14:00</div>`;
  }
  if (!any) h += `<div class="empty">${S.loadedAt ? 'На этот день ничего нет.' : 'Данных пока нет. Нажми ↻, чтобы загрузить.'}</div>`;
  const nL = loadList(d).length, L = limitFor(d);
  h += `<div class="small" style="margin:12px 4px">Обычных задач: ${nL} · норма до ${L}${busyHours(d) ? ' · в календаре ' + hoursText(busyHours(d)) + ' ч' : ''}</div>`;
  if (d <= t && d >= addDays(t, -1)) h += dayCardBtn(d);
  return h;
}

function morningCard() {
  const t = todayStr(), L = loadList(t), n = L.length, limit = limitFor(t), over = n > limit, bh = busyHours(t);
  const nn = S.tasks.filter(x => needOf(x)).length, ms = yesterdayMissed(), nm = ms.length;
  if (!n && !nn && !nm) return '';
  const now = { day: t, n, nn, nm };
  if (hidden && hidden.day === t && n <= hidden.n && nn <= hidden.nn && nm <= (hidden.nm || 0)) return '';
  current.__morning = now;
  const why = limit < baseNorm() ? `, в календаре ${hoursText(bh)} ч` : '';
  let h = `<div class="card ${over ? 'banner' : ''}"><div style="display:flex;justify-content:space-between"><h3>Утро · Клара</h3><button class="more" data-act="hideMorning" aria-label="Убрать на сегодня">✕</button></div>`;
  h += over ? `<div class="over">Перегруз: ${n} ${plural(n, 'задача', 'задачи', 'задач')} при норме ${limit}${why}. Перенеси ${n - limit}</div>` : `<div>Задач на сегодня: ${n} (норма — до ${limit}${why})</div>`;
  if (over) {
    const cands = moveCandidates(L, t), taken = {}, rows = [];
    for (const x of cands.slice(0, n - limit)) { const to = freeDay(x, t, taken, true) || addDays(t, 1); taken[to] = (taken[to] || 0) + 1;
      rows.push(`<button class="btn" data-act="move" data-tid="${esc(x.id)}" data-to="${to}">«${esc(x.title.slice(0, 38))}${x.title.length > 38 ? '…' : ''}» → ${dLabel(to)}${x.deadline && to > x.deadline ? ' · срок тоже' : ''}</button>`); }
    if (rows.length < n - limit) rows.push(`<span class="small">Остальное защищено сроком или уже переносилось 2 раза — открой задачу и выбери: удалить, разбить или дать время.</span>`);
    h += `<div class="row">${rows.join('')}</div>`;
  }
  if (nn) h += `<div class="row"><button class="btn warn" data-act="jumpNeed">Выбрать дату или часть дня: ${nn} ↓</button></div>`;
  if (nm) {
    h += `<div class="small" style="margin-top:10px">Вчера не отмечено (10 минут — уже сделано):</div>`;
    h += ms.slice(0, 8).map(i => { const id = (i.rkey || 'ev:' + i.id + ':' + i.day); current[id] = i;
      return `<div class="row" style="align-items:center;margin-top:4px"><button class="chk" style="--c:${i.tag.c}" data-act="done" data-id="${esc(id)}"></button><span>${esc(i.kind === 'task' ? i.t.title : cleanTitle(i.e.title))}</span><button class="btn" style="margin-left:auto;padding:4px 10px" data-act="fail" data-id="${esc(id)}">не вышло</button></div>`; }).join('');
  }
  return h + '</div>';
}

function normCard() {
  const p = normProposal(); if (!p) return '';
  return `<div class="card"><h3>Норма задач</h3><div>За 2 недели ты закрывала в день в среднем: ${p.avg} (обычные задачи). Предлагаю базовую норму ${p.next} вместо ${p.base}.</div>
    <div class="row"><button class="btn pri" data-act="norm" data-v="${p.next}">Принять</button><button class="btn" data-act="norm" data-v="${p.base}">Оставить ${p.base}</button></div></div>`;
}

function conflictCards() {
  const t = todayStr();
  return S.conflicts.filter(c => !(c.applied === true || c.applied === 'да') && (!c.day || c.day >= addDays(t, -1))).map(c => {
    let opts = c.options; if (typeof opts === 'string') { try { opts = JSON.parse(opts); } catch (_) { opts = []; } }
    return `<div class="card banner"><h3>Пересечение${c.day ? ' · ' + dLabel(c.day) : ''}</h3><div>${esc(c.text)}</div>
      ${c.chosen ? `<div class="small" style="margin-top:6px">Выбрано: ${esc((opts.find(o => o.id === c.chosen) || {}).label || c.chosen)}. Клара применит.</div>` : ''}
      <div class="chips" style="margin-top:8px">${(opts || []).map(o => `<button class="chip ${c.chosen === o.id ? 'on' : ''}" data-act="conflict" data-cid="${esc(c.id)}" data-o="${esc(o.id)}">${esc(o.label)}</button>`).join('')}</div></div>`;
  }).join('');
}

function dayCardBtn(d) {
  const r = S.days[d], filled = r && DAY_Q.some(([k]) => r[k] !== undefined && r[k] !== '');
  return `<div class="card"><h3>${d === todayStr() ? 'Как ты сегодня' : 'Как было вчера'}</h3>
    <div class="hint">${filled ? 'Заполнено. ' + DAY_Q.filter(([k]) => r[k] !== '' && r[k] != null).map(([k, n]) => n.split(' ')[0] + ': ' + r[k]).join(' · ') : 'Пара касаний: настроение, энергия, сон, белок.'}</div>
    <div class="row"><button class="btn ${filled ? '' : 'pri'}" data-act="dayCard" data-d="${d}">${filled ? 'Изменить' : 'Заполнить'}</button></div></div>`;
}

function renderWeek() {
  const t = todayStr(), from = addDays(mondayOf(t), 7 * weekOff), to = addDays(from, 6);
  ensureEvents(from, to);
  let h = `<div class="tabs"><button data-act="wk" data-v="-1">‹</button><button data-act="wk" data-v="0" class="${weekOff === 0 ? 'on' : ''}">Текущая</button><button data-act="wk" data-v="1">›</button></div>
    <div class="small" style="margin:0 4px 8px">${dm(from)} — ${dm(to)}</div><div class="week">`;
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i), items = itemsFor(d).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    const n = loadList(d).length, L = limitFor(d);
    if (i) h += '<div class="sep"></div>';
    h += `<div class="day" data-act="day" data-d="${d}"><div class="dh ${d === t ? 'today' : ''}"><span>${WD_SHORT[wday(d)]}, ${dm(d)}</span><span class="small ${n > L ? 'over' : ''}">${n > L ? 'перегруз ' : ''}${n} / ${L}</span></div>`;
    h += items.length ? items.map(x => `<div class="ln ${x.done ? 'd' : ''}"><span class="tm">${x.time || (BLOCKS[x.block] ? BLOCKS[x.block][0].toLowerCase() : '')}</span><span style="color:${x.tag.c}">●</span><span>${esc(x.kind === 'task' ? x.t.title : cleanTitle(x.e.title))}</span></div>`).join('') : '<div class="small">свободно</div>';
    h += '</div>';
  }
  return h + '</div>';
}

function renderMore() {
  const days = Object.keys(S.days).length;
  return `<div class="card"><h3>Связь с Таблицей</h3>
    <div class="hint">Адрес моста и ключ хранятся только на этом телефоне.</div>
    <label>Адрес моста (ссылка веб-приложения Apps Script)</label><input id="cfgUrl" type="url" inputmode="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(cfg.url)}">
    <label>Секретный ключ</label><input id="cfgKey" type="password" autocomplete="off" value="${esc(cfg.key)}">
    <div class="row"><button class="btn pri" data-act="saveCfg">Сохранить и проверить</button></div></div>
    <div class="card"><h3>Состояние</h3><div class="hint">
      Последнее обновление: ${S.loadedAt ? new Date(S.loadedAt).toLocaleString('ru-RU', { timeZone: TZ }) : 'ещё не было'}<br>
      Задач в Таблице: ${S.tasks.length} · дней с отметками самочувствия: ${days}<br>
      Ждут отправки: ${queue.length}</div>
      <div class="row"><button class="btn" data-act="sync">Обновить всё</button>${queue.length ? '<button class="btn" data-act="flush">Отправить сейчас</button>' : ''}</div></div>
    <div class="card"><h3>На главный экран</h3><div class="hint">В Chrome: меню ⋮ → «Добавить на главный экран» (или «Установить приложение»).</div></div>`;
}

/* ---------- листы (формы) ---------- */
function openSheet(html, onReady) {
  const s = $('#sheet'); s.querySelector('.sheet-box').innerHTML = html; s.hidden = false;
  if (onReady) onReady(s.querySelector('.sheet-box'));
}
const closeSheet = () => { $('#sheet').hidden = true; };

function chips(name, list, val) { return `<div class="chips" data-chips="${name}">${list.map(([v, l]) => `<button type="button" class="chip ${String(val) === String(v) ? 'on' : ''}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`; }
const chipVal = (box, name) => { const b = box.querySelector(`[data-chips="${name}"] .chip.on`); return b ? b.dataset.v : ''; };

function openItem(i) {
  const isTask = i.kind === 'task', t = i.t, e = i.e;
  const title = isTask ? t.title : cleanTitle(e.title);
  let h = `<h2>${esc(title)}</h2>`;
  if (isTask && t.note) h += `<div class="hint" style="white-space:pre-wrap;margin-bottom:6px">${esc(t.note)}</div>`;
  if (isTask && t.source) h += `<div class="small" style="margin-bottom:6px">Откуда: ${esc(t.source)}</div>`;
  if (!isTask && e.desc) h += `<div class="small" style="white-space:pre-wrap;margin-bottom:6px">${esc(e.desc.slice(0, 600))}</div>`;
  if (isTask && t.helpSessionUrl && /^https:\/\/claude\.ai\//.test(t.helpSessionUrl)) h += `<div class="small"><a href="${esc(t.helpSessionUrl)}" target="_blank" rel="noopener">Открыть сессию с Кларой</a></div>`;
  const btns = [];
  btns.push(`<button class="btn pri" data-sact="done">${i.done ? 'Снять отметку' : 'Сделано'}</button>`);
  btns.push(`<button class="btn" data-sact="fail">${i.failed ? 'Вернуть' : 'Не получилось'}</button>`);
  if (isTask && !t.repeat && !i.done) {
    if ((t.moves || 0) >= MAX_MOVES) h += `<div class="card banner"><div>Задача перенесена 2 раза. Что сделать?</div><div class="row"><button class="btn danger" data-sact="del">Удалить</button><button class="btn" data-sact="split">Разбить на шаги</button><button class="btn" data-sact="edit">Дать время</button></div></div>`;
    else { const base = t.date && t.date > todayStr() ? t.date : todayStr(), to = freeDay(t, base, {}, true) || addDays(base, 1);
      btns.push(`<button class="btn" data-sact="move" data-to="${to}">Перенести на ${dLabel(to)}${t.deadline && to > t.deadline ? ' · срок тоже' : ''}</button>`); }
  }
  if (isTask && t.repeat) btns.push(`<button class="btn" data-sact="skip">Пропустить ${dLabel(i.day)}</button>`);
  if (isTask || (e.cal === 'main' && !e.tmp)) btns.push(`<button class="btn" data-sact="edit">Изменить</button>`);
  if (isTask && !t.repeat) btns.push(`<button class="btn danger" data-sact="del">Удалить</button>`);
  if (!isTask && e.cal === 'main' && !e.tmp) btns.push(`<button class="btn danger" data-sact="del">Удалить из календаря</button>`);
  if (!isTask && e.cal === 'health') h += `<div class="small">Календарь «Здоровье» — только для чтения.</div>`;
  h += `<div class="row">${btns.join('')}</div>`;
  openSheet(h, box => box.onclick = ev => {
    const b = ev.target.closest('[data-sact]'); if (!b) return;
    const a = b.dataset.sact;
    if (a === 'done') { toggleDone(i, !i.done); closeSheet(); }
    else if (a === 'fail') { toggleFail(i); closeSheet(); }
    else if (a === 'move') { moveTask(t.id, b.dataset.to); closeSheet(); }
    else if (a === 'skip') { act({ action: 'putTask', task: { id: t.id, skip: [...(Array.isArray(t.skip) ? t.skip : []), i.day] } }); closeSheet(); }
    else if (a === 'edit') isTask ? editTask(t) : editEvent(e);
    else if (a === 'split') splitTask(t);
    else if (a === 'del') {
      if (!confirm(isTask ? 'Удалить задачу «' + title + '»?' : 'Удалить событие «' + title + '» из календаря?')) return;
      act(isTask ? { action: 'delTask', id: t.id } : { action: 'evDelete', id: e.id, cal: 'main' }); closeSheet();
    }
  });
}

function whenFields(o) {
  return `<label>Дата</label><input type="date" name="date" value="${esc(o.date || '')}">
    <div class="two"><div><label>Начало</label><input type="time" name="start" value="${esc(o.start || '')}"></div><div><label>Конец</label><input type="time" name="end" value="${esc(o.end || '')}"></div></div>`;
}

function editTask(t) {
  const rep = !!t.repeat;
  let h = `<h2>Изменить</h2><label>Название</label><input name="title" value="${esc(t.title)}"><label>Заметка</label><textarea name="note">${esc(t.note || '')}</textarea>`;
  h += whenFields(t) + `<label>Часть дня (если без времени)</label>` + chips('block', [['', 'нет'], ['am', 'Утро'], ['pm', 'День'], ['ev', 'Вечер']], t.block || '');
  if (rep) h += `<label>Дни недели</label><div class="chips" data-multi="days">${WD_ORDER.map(x => `<button type="button" class="chip ${!Array.isArray(t.days) || !t.days.length || t.days.includes(x) ? 'on' : ''}" data-v="${x}">${WD_SHORT[x]}</button>`).join('')}</div>
    <label><input type="checkbox" name="track" style="width:auto" ${t.track !== false ? 'checked' : ''}> показывать во «Вчера», если не отмечено</label>`;
  else h += `<label>Срок · необязательно</label><input type="date" name="deadline" value="${esc(t.deadline || '')}">
    <label><input type="checkbox" name="hard" style="width:auto" ${t.hard === true || t.hard === 'да' ? 'checked' : ''}> Важное или трудное — 5 ✦</label>
    <label><input type="checkbox" name="work" style="width:auto" ${isWork(t) ? 'checked' : ''}> С Кларой</label>`;
  h += `<div class="row"><button class="btn pri" data-sact="save">Сохранить</button><button class="btn" data-sact="cancel">Отмена</button></div>`;
  openSheet(h, box => {
    box.onclick = ev => {
      const c = ev.target.closest('.chip'); if (c) { const p = c.parentElement; if (p.dataset.chips) p.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === c)); else c.classList.toggle('on'); return; }
      const b = ev.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'cancel') return closeSheet();
      const f = n => box.querySelector(`[name="${n}"]`);
      const title = f('title').value.trim(); if (!title) return toast('Нужно название');
      const upd = { id: t.id, title, note: f('note').value.trim(), date: f('date').value, start: f('start').value, end: f('end').value, block: chipVal(box, 'block') };
      if (rep) { upd.days = [...box.querySelectorAll('[data-multi="days"] .chip.on')].map(x => +x.dataset.v); if (upd.days.length === 7) upd.days = []; upd.track = f('track').checked; }
      else {
        upd.deadline = f('deadline').value; upd.hard = f('hard').checked; upd.work = f('work').checked;
        const today = todayStr();
        if (t.date && upd.date && upd.date > t.date && t.date <= today) upd.moves = (t.moves || 0) + 1;
        if (upd.deadline && upd.date && upd.date > upd.deadline) upd.deadline = upd.date;
      }
      act({ action: 'putTask', task: upd }); closeSheet(); warnLoad(upd.date, t.id);
    };
  });
}

function editEvent(e) {
  const o = { date: evDay(e), start: evTime(e), end: evEnd(e) };
  openSheet(`<h2>Изменить событие</h2><label>Название</label><input name="title" value="${esc(cleanTitle(e.title))}">${whenFields(o)}
    <div class="small">Пустое время — весь день.</div><div class="row"><button class="btn pri" data-sact="save">Сохранить</button><button class="btn" data-sact="cancel">Отмена</button></div>`, box => {
    box.onclick = ev => {
      const b = ev.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'cancel') return closeSheet();
      const f = n => box.querySelector(`[name="${n}"]`), title = f('title').value.trim(); if (!title) return toast('Нужно название');
      const op = { action: 'evUpdate', id: e.id, cal: 'main', title: (DONE_MARK.test(e.title) ? '✅ ' : '') + title };
      if (f('date').value) Object.assign(op, { date: f('date').value, start: f('start').value, end: f('end').value });
      act(op); closeSheet();
    };
  });
}

function splitTask(t) {
  openSheet(`<h2>Разбить на шаги</h2><div class="hint">«${esc(t.title)}». Каждый шаг — с новой строки, разложу по свободным дням.</div>
    <textarea name="steps" style="min-height:120px" placeholder="Первый шаг&#10;Второй шаг"></textarea><div class="row"><button class="btn pri" data-sact="ok">Разбить</button><button class="btn" data-sact="cancel">Отмена</button></div>`, box => {
    box.onclick = ev => {
      const b = ev.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'cancel') return closeSheet();
      const steps = box.querySelector('textarea').value.split('\n').map(s => s.trim()).filter(Boolean);
      if (steps.length < 2) return toast('Нужно хотя бы два шага');
      const taken = {}, ops = [];
      steps.forEach((s, k) => {
        const d = freeDay(t, todayStr(), taken, true) || addDays(todayStr(), k + 1); taken[d] = (taken[d] || 0) + 1;
        ops.push({ action: 'putTask', task: { id: uid(), title: `Шаг ${k + 1} из ${steps.length}: ${s}`, note: 'Из задачи «' + t.title + '»' + (t.note ? '\n' + t.note : ''), source: t.source || '', date: d, block: t.block || '', work: isWork(t), moves: 0, created: new Date().toISOString(), deadline: t.deadline || '' } });
      });
      ops.push({ action: 'delTask', id: t.id });
      act(...ops); closeSheet(); toast('Разбила на ' + steps.length + ' ' + plural(steps.length, 'шаг', 'шага', 'шагов'));
    };
  });
}

function warnLoad(d, exceptId) {
  if (!d) return;
  const n = loadList(d).filter(x => x.id !== exceptId).length + 1, L = limitFor(d);
  if (n > L) toast(`На ${dLabel(d)} уже ${n} задач при норме ${L}. Можно перенести что-то из «Утра».`);
}

function newItem() {
  const d = tab === 'day' ? viewDay : todayStr();
  let h = `<h2>Новое дело</h2><label>Что сделать</label><input name="title" placeholder="Название"><label>Заметка</label><textarea name="note"></textarea>
    <label>Куда</label>${chips('where', [['mine', 'Моя задача'], ['clara', 'С Кларой'], ['routine', 'Режим'], ['study', 'Учёба']], 'mine')}
    ${whenFields({ date: d })}<label>Часть дня (если без времени)</label>${chips('block', [['', 'нет'], ['am', 'Утро'], ['pm', 'День'], ['ev', 'Вечер']], '')}
    <label>Напомнить (если есть время — дело уйдёт в календарь)</label><select name="remind">${REMIND.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
    <label>Срок · необязательно</label><input type="date" name="deadline">
    <label><input type="checkbox" name="hard" style="width:auto"> Важное или трудное — 5 ✦</label>
    <div class="row"><button class="btn pri" data-sact="save">Добавить</button><button class="btn" data-sact="cancel">Отмена</button></div>`;
  openSheet(h, box => {
    box.querySelector('[name="title"]').focus();
    box.onclick = ev => {
      const c = ev.target.closest('.chip'); if (c) { c.parentElement.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x === c)); return; }
      const b = ev.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'cancel') return closeSheet();
      const f = n => box.querySelector(`[name="${n}"]`), title = f('title').value.trim(); if (!title) return toast('Нужно название');
      const where = chipVal(box, 'where'), date = f('date').value, start = f('start').value, end = f('end').value, block = chipVal(box, 'block'), note = f('note').value.trim();
      const work = where === 'clara';
      if (!work && where !== 'routine' && date && start) {
        act({ action: 'evCreate', tmp: 'tmp-' + uid(), title, date, start, end, study: where === 'study', note, remind: f('remind').value });
        toast('Добавила в календарь на ' + dLabel(date));
      } else {
        const task = { id: uid(), title, note, source: 'Вручную в приложении «Центр управления»', moves: 0, done: false, created: new Date().toISOString(), date, start, end, block: start ? '' : block };
        if (where === 'routine') { task.repeat = 'daily'; task.track = true; if (!date) task.date = todayStr(); }
        else { task.work = work; task.deadline = f('deadline').value; task.hard = f('hard').checked; if (where === 'study') task.study = true; }
        act({ action: 'putTask', task }); if (!task.repeat) warnLoad(date, task.id);
        toast(task.repeat ? 'Добавила в режим' : date ? 'Добавила на ' + dLabel(date) : 'Добавила без даты');
      }
      closeSheet();
    };
  });
}

function dayCard(d) {
  const r = S.days[d] || {};
  let h = `<h2>${d === todayStr() ? 'Как ты сегодня' : 'Как было вчера'}</h2>`;
  for (const [k, n, vals] of DAY_Q) h += `<label>${n}</label><div class="chips ${typeof vals[0] === 'number' ? 'scale' : ''}" data-chips="${k}">${vals.map(v => `<button type="button" class="chip ${String(r[k]) === String(v) ? 'on' : ''}" data-v="${v}">${v}</button>`).join('')}</div>`;
  h += `<label>Пара слов о дне</label><textarea name="note">${esc(r.note || '')}</textarea><div class="row"><button class="btn pri" data-sact="save">Сохранить</button><button class="btn" data-sact="cancel">Отмена</button></div>`;
  openSheet(h, box => {
    box.onclick = ev => {
      const c = ev.target.closest('.chip'); if (c) { const on = c.classList.contains('on'); c.parentElement.querySelectorAll('.chip').forEach(x => x.classList.remove('on')); if (!on) c.classList.add('on'); return; }
      const b = ev.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'cancel') return closeSheet();
      const answers = {}; DAY_Q.forEach(([k, , vals]) => { const v = chipVal(box, k); answers[k] = v === '' ? '' : typeof vals[0] === 'number' ? +v : v; });
      act({ action: 'day', date: d, answers, note: box.querySelector('[name="note"]').value.trim() }); closeSheet(); toast('Записала');
    };
  });
}

/* ---------- события интерфейса ---------- */
document.addEventListener('click', ev => {
  const nb = ev.target.closest('.nav button'); if (nb) { tab = nb.dataset.tab; if (tab === 'day' && !viewDay) viewDay = todayStr(); render(); scrollTo(0, 0); return; }
  if (ev.target.closest('.sheet-bg')) return closeSheet();
  const b = ev.target.closest('[data-act]'); if (!b || b.closest('.sheet-box')) return;
  const a = b.dataset.act, it = current[b.dataset.id];
  if (a === 'done' && it) toggleDone(it, !it.done);
  else if (a === 'fail' && it) toggleFail(it);
  else if (a === 'open' && it) openItem(it);
  else if (a === 'day') { viewDay = b.dataset.d; tab = 'day'; render(); scrollTo(0, 0); }
  else if (a === 'wk') { weekOff = +b.dataset.v === 0 ? 0 : weekOff + +b.dataset.v; render(); }
  else if (a === 'move') moveTask(b.dataset.tid, b.dataset.to);
  else if (a === 'hideMorning') { hidden = current.__morning; LS.set('cc.morningHidden', hidden); render(); }
  else if (a === 'jumpNeed') { const g = [...document.querySelectorAll('.grp')].find(x => x.textContent.startsWith('Выбери')); if (g) g.scrollIntoView({ behavior: 'smooth' }); }
  else if (a === 'norm') act({ action: 'setting', k: 'norm.base', v: String(b.dataset.v) }, { action: 'setting', k: 'norm.checkedAt', v: new Date().toISOString() });
  else if (a === 'conflict') act({ action: 'chooseConflict', id: b.dataset.cid, chosen: b.dataset.o });
  else if (a === 'dayCard') dayCard(b.dataset.d);
  else if (a === 'sync') sync();
  else if (a === 'flush') flush();
  else if (a === 'saveCfg') {
    cfg = { url: $('#cfgUrl').value.trim(), key: $('#cfgKey').value.trim() };
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(cfg.url)) return toast('Адрес должен быть вида https://script.google.com/macros/s/…/exec');
    LS.set('cc.cfg', cfg);
    call({ action: 'ping' }).then(() => { toast('Связь есть'); tab = 'day'; sync(); }).catch(e => toast('Не получилось: ' + e.message));
  }
});
$('#fab').onclick = newItem;
$('#syncBtn').onclick = () => sync();
window.addEventListener('online', () => flush());
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.loadedAt && Date.now() - new Date(S.loadedAt) > 5 * 60e3) sync(true); });
let lastDay = todayStr();
setInterval(() => { const t = todayStr(); if (t !== lastDay) { if (viewDay === lastDay) viewDay = t; lastDay = t; render(); } }, 60e3);

/* ---------- звёздное небо ---------- */
(function sky() {
  const c = $('#sky'), x = c.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W, H, stars = [], shoot = null;
  const resize = () => {
    const r = devicePixelRatio || 1; W = innerWidth; H = innerHeight; c.width = W * r; c.height = H * r; x.setTransform(r, 0, 0, r, 0, 0);
    stars = Array.from({ length: Math.round(W * H / 2600) }, () => {
      const band = Math.random() < .45; // часть звёзд — в полосе Млечного Пути
      const u = Math.random(), px = band ? u * W : Math.random() * W, py = band ? H * .85 - u * H * .7 + (Math.random() - .5) * 120 : Math.random() * H;
      return { x: px, y: py, r: Math.random() < .06 ? 1.4 + Math.random() : .3 + Math.random() * .8, a: .3 + Math.random() * .7, s: Math.random() * 6, hue: Math.random() < .2 ? 210 : Math.random() < .1 ? 30 : 0 };
    });
  };
  const draw = tm => {
    x.clearRect(0, 0, W, H);
    const t = tm / 1000;
    for (const s of stars) {
      const tw = still ? 1 : .65 + .35 * Math.sin(t * 1.3 + s.s * 3);
      x.globalAlpha = s.a * tw; x.fillStyle = s.hue ? `hsl(${s.hue},80%,85%)` : '#fff';
      x.beginPath(); x.arc((s.x + (still ? 0 : t * 1.2 * s.r)) % W, s.y, s.r, 0, 6.283); x.fill();
    }
    if (!still) {
      if (!shoot && Math.random() < .002) shoot = { x: Math.random() * W, y: Math.random() * H * .5, l: 0 };
      if (shoot) {
        shoot.l += 14; const g = x.createLinearGradient(shoot.x + shoot.l, shoot.y + shoot.l * .45, shoot.x + shoot.l - 90, shoot.y + shoot.l * .45 - 40);
        g.addColorStop(0, 'rgba(255,255,255,.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
        x.globalAlpha = 1; x.strokeStyle = g; x.lineWidth = 1.4; x.beginPath(); x.moveTo(shoot.x + shoot.l, shoot.y + shoot.l * .45); x.lineTo(shoot.x + shoot.l - 90, shoot.y + shoot.l * .45 - 40); x.stroke();
        if (shoot.l > 420) shoot = null;
      }
    }
    x.globalAlpha = 1;
    if (!still) requestAnimationFrame(draw);
  };
  addEventListener('resize', resize); resize(); requestAnimationFrame(draw);
})();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
render();
if (cfg.url && cfg.key) sync(!!S.loadedAt);
