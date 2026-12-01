/* OmniArchive · Статистика (раздел 6) — тайм-трекер занятий (как в Toggl Track) и аналитика.
 *
 * Свои занятия («Программирование», «Учёба», «Дизайн»…) и проекты; таймер запускается кнопкой или
 * из ИИ-панели в любом разделе: «Я начал программировать», «Включи таймер для работы над OmniArchive»,
 * «Я закончил, сохрани сессию», «Сколько времени я сегодня потратил на учёбу?» (ответ — карточкой над
 * ИИ-панелью), «Добавь сессию программирования вчера с 14 до 16». Разбор — правилами (intents.js),
 * без модели. Идущий таймер виден в верхней строке всех разделов (ctx.indicator) и переживает
 * перезапуск приложения. Дашборд показывает время по занятиям за день, неделю, месяц и всё время,
 * таймлайн дня (отрезки двигаются и растягиваются мышью) и журнал всех сессий, а ещё — активность в
 * самом приложении: заметки, файлы, материалы архива, чаты и задачи (их публикуют разделы через
 * ctx.share). Приём команд и таймер работают с запуска приложения — их включает init.
 */
import { createBus, prefs, html, esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { confirmDialog } from '../../shell/ui.js';
import { createStore } from './store.js';
import { createCard } from './card.js';
import { pickActivity } from './dialogs.js';
import { parseCommand, PERSONAL } from './intents.js';
import { atTime, dayPhrase } from './when.js';
import {
  uid, norm, cap, cleanName, cleanNote, newActivity, newProject, newEntry, freeColor, DEFAULT_ACTIVITIES, bestMatch,
  fmtDur, fmtClock, hhmm, startOfDay, addDays, sum, totalsBy, bucketize, periodRange, overlap, sessionsWord,
  MIN, HOUR, DAY, MAX_ENTRY, dayKey, sameDay, colorVar,
} from './model.js';

let svc = null;

export default {
  styles: ['css/sections/stats.css'],

  init(ctx) {
    svc = createService(ctx);
    // команды из ИИ-панели в любом разделе (в открытой Статистике их получает onSubmit)
    ctx.on('submit', (p) => {
      if (!p.handled && p.section !== 'stats' && svc.command(p, false)) p.handled = true;
    });
    return svc.load();
  },

  // окно раздела — отдельным модулем: при запуске работают только службы (init),
  // а ui.js каркас подгружает в простое (preload) или при первом открытии
  preload: () => import('./ui.js'),

  async mount(root, ctx) {
    const { createView } = await import('./ui.js');
    const view = createView(root, ctx, svc);
    svc.bindView(view);
    return {
      show() { svc.card.hide(); view.show(); },
      hide() { view.hide(); },
      onSubmit: (p) => svc.command(p, true),
    };
  },
};

const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка').replace(/^Error:\s*/, '');
const q = (s) => `«${s}»`;
const ACCEPT = 0.75;                      // уверенное совпадение занятия по словам команды

// активность в самом приложении: объекты, которые публикуют разделы (ctx.share)
export const SOURCES = [
  { id: 'notes', title: 'Заметки', icon: 'notes', what: 'заметок создано', forms: ['заметка', 'заметки', 'заметок'] },
  { id: 'explorer', title: 'Проводник', icon: 'folder', what: 'файлов сохранено', forms: ['файл', 'файла', 'файлов'] },
  { id: 'archive', title: 'Архив', icon: 'archive', what: 'материалов в архиве', forms: ['материал', 'материала', 'материалов'] },
  { id: 'chats', title: 'Чаты с ИИ', icon: 'chat', what: 'чатов начато', forms: ['чат', 'чата', 'чатов'] },
  { id: 'planner', title: 'Планы', icon: 'tasks', what: 'задач выполнено', forms: ['задача', 'задачи', 'задач'], done: true },
];

function createService(ctx) {
  const store = createStore(ctx.desktop, { onError: (e) => ctx.toast(`Статистика: не удалось сохранить — ${errText(e)}`) });
  const bus = createBus();
  const card = createCard(ctx, { onOpen: (o) => reveal(o) });
  let view = null, pending = [];
  let ask = null;                       // ждём уточнения занятия: { pick(id), create(), until, options, proposal }

  /** Показать в разделе (до первого открытия — запомнить). */
  function reveal(opts = {}) {
    ctx.navigate('stats');
    if (view) view.reveal(opts); else pending.push(opts);
  }
  const inSection = () => !!view && ctx.isActive();

  // ───────── доступ ─────────
  const timer = () => store.timer();
  const activity = (id) => store.activity(id);
  const project = (id) => (id ? store.project(id) : null);
  const actName = (id) => (activity(id) || {}).name || 'Без занятия';
  const projName = (id) => (project(id) || {}).name || '';
  const actColor = (id) => (activity(id) || {}).color || 0;
  /** «Программирование · OmniArchive». */
  const label = (x) => `${actName(x.activity)}${projName(x.project) ? ` · ${projName(x.project)}` : ''}`;

  /** Отрезки вместе с идущим таймером (у него end = 0). */
  function entriesLive() {
    const t = timer();
    const list = store.entries();
    return t ? [...list, { ...t, end: 0, running: true }] : list;
  }
  /** Начало истории (первый отрезок или таймер). */
  function firstStart() {
    const list = store.entries();
    const t = timer();
    const a = list.length ? list[0].start : Infinity;
    const b = t ? t.start : Infinity;
    return Math.min(a, b) === Infinity ? null : Math.min(a, b);
  }
  /** Последний законченный отрезок. */
  function lastEntry() {
    let best = null;
    for (const e of store.entries()) if (!best || e.end > best.end) best = e;
    return best;
  }

  // ───────── занятия ─────────
  const findActivity = (name) => { const n = norm(cleanName(name)); return n ? store.activities().find((a) => norm(a.name) === n) || null : null; };
  function addActivity(name, { color = 0 } = {}) {
    const nm = cap(cleanName(name));
    if (!nm) return null;
    const had = findActivity(nm);
    if (had) { if (had.hidden) updateActivity(had.id, { hidden: false }); return had; }
    const a = newActivity(nm, color || freeColor(store.activities()));
    store.setActivities([...store.activities(), a]);
    return a;
  }
  function updateActivity(id, patch) {
    const a = activity(id);
    if (!a) return null;
    const next = { ...a, ...patch };
    if (patch.name !== undefined) next.name = cap(cleanName(patch.name)) || a.name;
    store.setActivities(store.activities().map((x) => (x.id === id ? next : x)));
    return next;
  }
  /** Перенести сессии занятия from в into и удалить from. */
  function mergeActivities(from, into) {
    if (from === into || !activity(from) || !activity(into)) return;
    for (const e of store.entries().filter((x) => x.activity === from)) { e.activity = into; e.updated = Date.now(); store.putEntry(e, { quiet: true }); }
    const t = timer();
    if (t && t.activity === from) store.setTimer({ ...t, activity: into }, { quiet: true });
    store.setActivities(store.activities().filter((x) => x.id !== from));
  }
  async function removeActivity(id) {
    const a = activity(id);
    if (!a) return false;
    const inside = store.entries().filter((e) => e.activity === id);
    const t = timer();
    const total = inside.reduce((s, e) => s + (e.end - e.start), 0);
    const live = t && t.activity === id;
    if ((inside.length || live) && !(await confirmDialog({
      title: `Удалить занятие «${a.name}»?`,
      text: inside.length ? `Вместе с ним удалятся ${sessionsWord(inside.length)} (${fmtDur(total)})${live ? ', а идущий таймер сбросится' : ''}. Вернуть можно кнопкой в уведомлении — до перезапуска приложения.` : 'По нему сейчас идёт таймер — он сбросится.',
      ok: 'Удалить',
    }))) return false;
    const index = store.activities().indexOf(a);
    if (live) store.setTimer(null);
    const removed = store.removeEntries(inside.map((e) => e.id));
    store.setActivities(store.activities().filter((x) => x.id !== id));
    ctx.toast(`Занятие «${a.name}» удалено`, {
      action: 'Вернуть', timeout: 9000,
      onAction: () => {
        const list = [...store.activities()];
        list.splice(Math.min(index, list.length), 0, a);
        store.setActivities(list);
        store.restoreEntries(removed);
        if (live && !timer()) store.setTimer(t);
      },
    });
    return true;
  }

  // ───────── проекты ─────────
  const findProject = (name) => {
    const n = norm(cleanName(name));
    if (!n) return null;
    const list = store.projects();
    const exact = list.find((p) => norm(p.name) === n);
    if (exact) return exact;
    const m = bestMatch(list, name);
    return m && m.score >= ACCEPT && !m.close ? m.item : null;
  };
  function addProject(name) {
    const nm = cap(cleanName(name));
    if (!nm) return null;
    const had = findProject(nm);
    if (had) return had;
    const p = newProject(nm, freeColor(store.projects()));
    store.setProjects([...store.projects(), p]);
    return p;
  }
  function renameProject(id, name) {
    const nm = cap(cleanName(name));
    if (!nm) return;
    store.setProjects(store.projects().map((p) => (p.id === id ? { ...p, name: nm } : p)));
  }
  async function removeProject(id) {
    const p = project(id);
    if (!p) return;
    const inside = store.entries().filter((e) => e.project === id);
    if (inside.length && !(await confirmDialog({
      title: `Удалить проект «${p.name}»?`,
      text: `${cap(sessionsWord(inside.length))} останутся в статистике — без проекта.`,
      ok: 'Удалить',
    }))) return;
    const index = store.projects().indexOf(p);
    for (const e of inside) { e.project = ''; e.updated = Date.now(); store.putEntry(e, { quiet: true }); }
    const t = timer();
    if (t && t.project === id) store.setTimer({ ...t, project: '' }, { quiet: true });
    store.setProjects(store.projects().filter((x) => x.id !== id));
    ctx.toast(`Проект «${p.name}» удалён`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => {
        const list = [...store.projects()];
        list.splice(Math.min(index, list.length), 0, p);
        store.setProjects(list);
        for (const e of inside) { const cur = store.entry(e.id); if (cur && !cur.project) { cur.project = id; store.putEntry(cur, { quiet: true }); } }
        store.saveBoard();
      },
    });
  }

  // ───────── таймер ─────────
  /** Запустить таймер; идущий останавливается там, где начинается новый. → { timer, prev } */
  function startTimer({ activity: aid, project: pid = '', note = '', at = Date.now(), source = 'timer', limit = 0 } = {}) {
    let start = Math.min(at, Date.now());
    const cur = timer();
    let prev = null;
    if (cur) {
      start = Math.max(start, cur.start + 1000);
      prev = stopTimer({ at: start });
    }
    const t = { id: uid('e'), activity: aid, project: pid || '', note: cleanNote(note), start, source, limit: limit > 0 ? limit : 0 };
    store.setTimer(t);
    if (aid) store.setSetting('lastActivity', aid);
    paint();
    return { timer: t, prev };
  }
  /** Остановить: отрезок сохраняется (короче секунды — нет). → { entry, timer, short } | null */
  function stopTimer({ at = Date.now(), note } = {}) {
    const t = timer();
    if (!t) return null;
    const end = Math.max(t.start, Math.min(at, Date.now(), t.start + MAX_ENTRY));
    store.setTimer(null);
    paint();
    if (end - t.start < 1000) return { entry: null, timer: t, short: true };
    const e = newEntry({
      id: t.id, activity: t.activity, project: t.project || '', note: note != null ? cleanNote(note) : t.note || '',
      start: t.start, end, source: t.source || 'timer',
    });
    store.putEntry(e);
    return { entry: e, timer: t };
  }
  function discardTimer() {
    const t = timer();
    if (t) { store.setTimer(null); paint(); }
    return t;
  }
  function updateTimer(patch) {
    const t = timer();
    if (!t) return null;
    const next = { ...t, ...patch };
    if (next.start > Date.now()) next.start = Date.now();
    if (patch.note !== undefined) next.note = cleanNote(patch.note);
    store.setTimer(next);
    paint();
    return next;
  }
  /** Вернуть остановленный таймер (отмена остановки): отрезок удаляется, таймер идёт дальше. */
  function undoStop(r) {
    if (!r || !r.timer) return;
    if (r.entry) store.removeEntries([r.entry.id]);
    if (timer()) stopTimer();
    store.setTimer(r.timer);
    paint();
  }
  /** Продолжить: то же занятие, проект и описание, что у последней сессии. */
  function resume(entry = lastEntry()) {
    if (!entry) return null;
    return startTimer({ activity: entry.activity, project: entry.project, note: entry.note });
  }

  // ───────── сессии ─────────
  function addEntry(fields) {
    const e = newEntry({ ...fields, note: cleanNote(fields.note) });
    store.putEntry(e);
    return e;
  }
  function updateEntry(id, patch) {
    const e = store.entry(id);
    if (!e) return null;
    Object.assign(e, patch, { updated: Date.now() });
    if (patch.note !== undefined) e.note = cleanNote(patch.note);
    store.putEntry(e);
    return e;
  }
  function removeEntries(ids, { quiet = false } = {}) {
    const list = store.removeEntries(ids);
    if (!quiet && list.length) {
      ctx.toast(list.length === 1 ? `Сессия ${q(label(list[0]))} (${fmtDur(list[0].end - list[0].start)}) удалена` : `Удалено: ${sessionsWord(list.length)}`, {
        action: 'Вернуть', timeout: 8000, onAction: () => store.restoreEntries(list),
      });
    }
    return list;
  }
  function duplicateEntry(id) {
    const e = store.entry(id);
    if (!e) return null;
    const len = e.end - e.start;
    return addEntry({ activity: e.activity, project: e.project, note: e.note, start: e.end, end: e.end + len, source: 'manual' });
  }

  // ───────── индикатор в верхней строке ─────────
  const ind = html(`<div class="st-ind">
    <button type="button" class="st-ind-main" data-tip="Открыть статистику"><span class="st-dot"></span><span class="st-ind-name"></span><span class="st-ind-time"></span></button>
    <button type="button" class="st-ind-stop" data-tip="Остановить таймер" aria-label="Остановить таймер">${icon('stop')}</button>
  </div>`);
  ind.querySelector('.st-ind-main').addEventListener('click', () => ctx.navigate('stats'));
  ind.querySelector('.st-ind-stop').addEventListener('click', () => stopAnnounced());
  function paint() {
    const t = timer();
    if (!t) { ctx.indicator(null); bus.emit('timer'); return; }
    ind.querySelector('.st-ind-name').textContent = label(t);
    ind.style.setProperty('--c', colorVar(actColor(t.activity)));
    ind.querySelector('.st-ind-main').dataset.tip = `${label(t)} — с ${hhmm(t.start)}${t.limit ? `, на ${fmtDur(t.limit)}` : ''} · открыть статистику`;
    tickInd();
    ctx.indicator(ind);
    bus.emit('timer');
  }
  function tickInd() {
    const t = timer();
    if (!t) return;
    const left = t.limit ? t.start + t.limit - Date.now() : 0;
    ind.querySelector('.st-ind-time').textContent = t.limit ? `−${fmtClock(Math.max(0, left)).replace(/^0:/, '')}` : fmtClock(Date.now() - t.start);
  }

  // раз в секунду: время в индикаторе и окне, конец таймера с длительностью, отметка «приложение открыто»
  let beat = 0;
  setInterval(() => {
    const t = timer();
    if (t) {
      tickInd();
      if (t.limit && Date.now() >= t.start + t.limit) limitReached(t);
    }
    bus.emit('tick');
    if (++beat % 30 === 0) prefs.set('stats.alive', Date.now());
  }, 1000);

  function limitReached(t) {
    const r = stopTimer({ at: t.start + t.limit });
    if (!r || !r.entry) return;
    ctx.toast(`Время вышло: ${q(label(r.entry))} — ${fmtDur(r.entry.end - r.entry.start)} сохранено`, {
      action: 'Ещё 5 минут', timeout: 15000,
      onAction: () => { const back = { ...r.timer, limit: r.timer.limit + 5 * MIN }; store.removeEntries([r.entry.id]); store.setTimer(back); paint(); },
    });
  }

  // ───────── ответы на действия (кнопки и команды) ─────────
  function todayOf(aid) {
    const d = startOfDay();
    return sum(entriesLive().filter((e) => e.activity === aid), +d, +addDays(d, 1));
  }
  /** Остановить с уведомлением и отменой. */
  function stopAnnounced({ at, note } = {}) {
    const r = stopTimer({ at, note });
    if (!r) { ctx.toast('Таймер не запущен'); return null; }
    if (r.short) { ctx.toast('Таймер остановлен — прошло меньше секунды, сессия не сохранена'); return r; }
    const e = r.entry;
    const today = todayOf(e.activity);
    ctx.toast(`Сессия сохранена: ${q(label(e))} — ${fmtDur(e.end - e.start)} (${hhmm(e.start)}–${hhmm(e.end)})${today > e.end - e.start + MIN ? `, сегодня всего ${fmtDur(today)}` : ''}`, {
      action: 'Отменить', timeout: 8000, onAction: () => undoStop(r),
    });
    return r;
  }

  function announceStart(res, { created = [], fromCommand = true } = {}) {
    const t = res.timer;
    const parts = [`Таймер: ${q(actName(t.activity))}`];
    if (projName(t.project)) parts.push(`проект ${q(projName(t.project))}`);
    if (Date.now() - t.start > 90e3) parts.push(`с ${hhmm(t.start)}`);
    if (t.limit) parts.push(`на ${fmtDur(t.limit)}`);
    let text = parts.join(' · ');
    if (created.length) text += ` (${created.join(', ')})`;
    if (res.prev && res.prev.entry) text += `. ${q(actName(res.prev.entry.activity))} — ${fmtDur(res.prev.entry.end - res.prev.entry.start)} сохранено`;
    ctx.toast(text, {
      action: 'Изменить', timeout: 8000,
      onAction: () => changeTimerActivity(),
    });
    if (!fromCommand) return;
  }

  /** Выбрать другое занятие для идущего таймера (из уведомления или окна). */
  async function changeTimerActivity() {
    const t = timer();
    if (!t) return;
    const id = await pickActivity({ svc: api, title: 'Занятие таймера', current: t.activity });
    if (id && timer() && timer().id === t.id) updateTimer({ activity: id });
  }

  // ───────── какое занятие названо ─────────
  /**
   * cmd: { name, query, dict, needMatch } → { activity, created: ['новое занятие'] } | { ask: { options, proposal } } | null.
   * Сначала — совпадение со своими занятиями (по сказанным словам и по выведенному названию), затем —
   * новое занятие. Если похожих несколько — уточняем.
   */
  function resolveActivity(cmd) {
    const acts = store.activities();
    const cands = [];
    for (const src of [cmd.query, cmd.name]) {
      if (!src) continue;
      const m = bestMatch(acts, src);
      if (m) cands.push({ ...m, src });
    }
    // больше совпавших слов — точнее («Работа над OmniArchive» лучше «Работы»)
    cands.sort((a, b) => b.score - a.score || b.hit - a.hit);
    const best = cands[0] || null;
    if (best && best.score >= ACCEPT && !best.close) {
      if (best.item.hidden) updateActivity(best.item.id, { hidden: false });
      return { activity: best.item, created: [], exact: best.src === cmd.query && best.score === 1, specific: best.src === cmd.query && best.hit > 1 };
    }
    if (cmd.needMatch) return null;
    const proposal = cap(cleanName(cmd.name || cmd.query));
    // похожие, но не точно: «Дизайн» при «Дизайн интерфейсов» и «Дизайн логотипа» — спросить
    const similar = acts.filter((a) => !a.hidden && bestMatch([a], cmd.query || cmd.name)).slice(0, 5);
    if (similar.length && !(cmd.dict && !similar.some((a) => norm(a.name).startsWith(norm(proposal))))) {
      return { ask: { options: similar, proposal } };
    }
    if (!proposal) return { ask: { options: [], proposal: '' } };
    const a = addActivity(proposal);
    return { activity: a, created: ['новое занятие'] };
  }
  /** Проект из команды (создаётся, если назван явно). */
  function resolveProject(name, { create = true } = {}) {
    if (!name) return null;
    return findProject(name) || (create ? addProject(name) : null);
  }

  // ───────── уточнение занятия карточкой над ИИ-панелью ─────────
  /** Спросить занятие; pick(activityId) выполняет отложенное действие. */
  function askActivity({ title, text = '', proposal = '', options = null, pick }) {
    const recent = recentActivities(6);
    const opts = (options && options.length ? options : recent).slice(0, 6);
    const done = (id) => { ask = null; card.hide(); pick(id); };
    ask = {
      until: Date.now() + 3 * 60e3, options: opts, proposal,
      pick: done,
      create: () => { const a = addActivity(proposal); if (a) done(a.id); },
    };
    card.ask({
      title, text,
      options: opts.map((a) => ({ label: a.name, color: colorVar(a.color), onPick: () => done(a.id) })),
      proposal: proposal ? { label: `Новое: ${proposal}`, onPick: () => ask && ask.create() } : null,
      more: { label: 'Другое…', onPick: async () => { const id = await pickActivity({ svc: api, title: title || 'Занятие' }); if (id) done(id); } },
      onClose: () => { ask = null; },
    });
    ctx.toast(`${title}${proposal ? ` Можно создать ${q(proposal)}.` : ''}`, { silent: true });
  }
  /** Ответ голосом или текстом на уточнение: «Учёба», «да», «создай», «отмена». */
  function answerAsk(text) {
    const t = norm(text).replace(/[.!?]+$/, '').trim();
    if (/^(?:отмена|отмени|не надо|нет|никакое|забудь)$/.test(t)) { ask = null; card.hide(); ctx.toast('Хорошо, таймер не запускаю'); return true; }
    if (ask.proposal && /^(?:да|давай|создай|создать|новое|ок|окей|угу)(?:\s|$)/.test(t)) { ask.create(); return true; }
    if (t.split(/\s+/).length > 5) return false;
    const m = bestMatch(store.activities(), text);
    if (m && m.score >= ACCEPT && !m.close) { ask.pick(m.item.id); return true; }
    return false;
  }

  /** Недавние занятия: по последнему использованию. */
  function recentActivities(n = 6) {
    const seen = new Map();
    const t = timer();
    if (t && activity(t.activity)) seen.set(t.activity, t.start);
    const list = store.entries();
    for (let i = list.length - 1; i >= 0 && seen.size < 40; i--) if (!seen.has(list[i].activity) && activity(list[i].activity)) seen.set(list[i].activity, list[i].end);
    const out = [...seen.keys()].map((id) => activity(id)).filter((a) => a && !a.hidden);
    for (const a of store.activities()) if (!a.hidden && !out.includes(a)) out.push(a);
    return out.slice(0, n);
  }
  /** Недавние сочетания «занятие + проект + описание» — для кнопок быстрого старта. */
  function recentCombos(n = 5) {
    const out = [];
    const keys = new Set();
    const list = store.entries();
    for (let i = list.length - 1; i >= 0 && out.length < n; i--) {
      const e = list[i];
      if (!activity(e.activity)) continue;
      const k = `${e.activity}|${e.project}|${norm(e.note)}`;
      if (keys.has(k)) continue;
      keys.add(k);
      out.push({ activity: e.activity, project: e.project, note: e.note });
    }
    return out;
  }

  // ───────── команды ИИ-панели ─────────
  /** Сообщение ИИ-панели. true — принято (поле очистится). */
  function command(p, inStats) {
    const text = String(p.text || '').trim();
    if (!text || !store.loaded) return false;
    if (ask && Date.now() < ask.until && answerAsk(text)) return true;
    const cmd = parseCommand(text, { inStats });
    if (!cmd) return false;
    try {
      switch (cmd.kind) {
        case 'start': return cmdStart(cmd);
        case 'stop': cmdStop(cmd); return true;
        case 'discard': cmdDiscard(); return true;
        case 'delete-last': {
          const e = lastEntry();
          if (!e) { ctx.toast('Сессий пока нет'); return true; }
          removeEntries([e.id]);
          return true;
        }
        case 'resume': {
          const e = lastEntry();
          if (!e) { ctx.toast('Продолжать пока нечего — запустите таймер: «Я начал программировать»'); return true; }
          if (timer() && timer().activity === e.activity) { ctx.toast(`Таймер ${q(label(timer()))} и так идёт — ${fmtDur(Date.now() - timer().start)}`); return true; }
          const res = resume(e);
          announceStart(res);
          return true;
        }
        case 'status': cmdStatus(); return true;
        case 'report': return cmdReport(cmd, inStats, text);
        case 'log': cmdLog(cmd); return true;
        case 'create-activity': {
          const had = findActivity(cmd.name);
          const a = had || addActivity(cmd.name);
          ctx.toast(had ? `Занятие ${q(a.name)} уже есть` : `Занятие ${q(a.name)} создано`, {
            action: 'Запустить', timeout: 7000, onAction: () => announceStart(startTimer({ activity: a.id, source: 'voice' })),
          });
          if (inSection()) view.reveal({ flash: a.id });
          return true;
        }
        case 'create-project': {
          const had = findProject(cmd.name);
          const pr = had || addProject(cmd.name);
          ctx.toast(had ? `Проект ${q(pr.name)} уже есть` : `Проект ${q(pr.name)} создан — укажите его у таймера или скажите «…по проекту ${pr.name}»`);
          return true;
        }
        case 'open': {
          const o = { view: cmd.view };
          if (cmd.period) Object.assign(o, periodView(cmd.period));
          reveal(o);
          return true;
        }
        default: return false;
      }
    } catch (e) {
      console.error('статистика: команда', e);
      ctx.toast(`Статистика: не удалось выполнить — ${errText(e)}`);
      return true;
    }
  }

  function startAt(cmd) {
    if (!cmd.at) return Date.now();
    if (cmd.at.ago != null) return Date.now() - cmd.at.ago;
    return atTime(cmd.at, new Date());
  }

  function cmdStart(cmd) {
    const at = startAt(cmd);
    const run = (aid, created = []) => {
      const a = activity(aid);
      const pr = resolveProject(cmd.project);
      const res = startTimer({ activity: aid, project: pr ? pr.id : '', note: cmd.note, at, source: 'voice', limit: cmd.limit });
      announceStart(res, { created });
      if (inSection()) view.reveal({ flash: a ? a.id : '' });
    };
    if (cmd.ask) {
      askActivity({ title: cmd.limit ? `Таймер на ${fmtDur(cmd.limit)} — для какого занятия?` : 'Для какого занятия запустить таймер?', pick: (id) => run(id) });
      return true;
    }
    const r = resolveActivity(cmd);
    if (!r) return false;
    if (r.ask) {
      askActivity({ title: `Какое занятие запустить — ${q(r.ask.proposal || cmd.query)}?`, proposal: r.ask.proposal, options: r.ask.options, pick: (id) => run(id) });
      return true;
    }
    // «Работа над OmniArchive»: занятие нашлось целиком — новый проект не заводим
    if (r.specific && cmd.project && !findProject(cmd.project)) cmd = { ...cmd, project: '' };
    run(r.activity.id, r.created);
    return true;
  }

  function cmdStop(cmd) {
    const t = timer();
    if (!t) {
      const last = lastEntry();
      const recent = last && Date.now() - last.end < 15 * MIN;
      ctx.toast(recent ? `Таймер уже остановлен: ${q(label(last))} — ${fmtDur(last.end - last.start)} сохранено` : 'Таймер не запущен',
        recent ? {} : { action: 'Запустить', onAction: () => { const e = lastEntry(); if (e) announceStart(resume(e)); else changeTimerActivityNew(); } });
      return;
    }
    let at = Date.now();
    if (cmd.at) at = cmd.at.ago != null ? Date.now() - cmd.at.ago : atTime(cmd.at, new Date());
    if (at <= t.start) at = Date.now();
    stopAnnounced({ at, note: cmd.note || undefined });
  }
  async function changeTimerActivityNew() {
    const id = await pickActivity({ svc: api, title: 'Запустить таймер' });
    if (id) announceStart(startTimer({ activity: id }));
  }

  function cmdDiscard() {
    const t = discardTimer();
    if (!t) { ctx.toast('Таймер не запущен — сбрасывать нечего'); return; }
    ctx.toast(`Таймер ${q(label(t))} сброшен — ${fmtDur(Date.now() - t.start)} не сохранено`, {
      action: 'Вернуть', timeout: 9000, onAction: () => { if (!timer()) { store.setTimer(t); paint(); } },
    });
  }

  function cmdStatus() {
    const t = timer();
    const d = startOfDay();
    const today = sum(entriesLive(), +d, +addDays(d, 1));
    if (!t) {
      ctx.toast(`Таймер не запущен${today ? `. Сегодня записано ${fmtDur(today)}` : ''}`, { action: 'Запустить', onAction: () => { const e = lastEntry(); if (e) announceStart(resume(e)); else changeTimerActivityNew(); } });
      return;
    }
    const left = t.limit ? t.start + t.limit - Date.now() : 0;
    ctx.toast(`Идёт ${q(label(t))} — ${fmtDur(Date.now() - t.start)} (с ${hhmm(t.start)})${t.limit ? `, осталось ${fmtDur(Math.max(0, left))}` : ''}. Сегодня всего ${fmtDur(today)}`, {
      action: 'Остановить', timeout: 8000, onAction: () => stopAnnounced(),
    });
  }

  // ───────── забытая сессия ─────────
  function cmdLog(cmd) {
    const today = startOfDay();
    const day = cmd.date ? startOfDay(cmd.date) : today;
    let start, end;
    if (cmd.range) {
      start = +new Date(day.getFullYear(), day.getMonth(), day.getDate(), cmd.range.from.h, cmd.range.from.m);
      end = +new Date(day.getFullYear(), day.getMonth(), day.getDate(), cmd.range.to.h, cmd.range.to.m);
      if (end <= start) end += DAY;
    } else if (cmd.at && cmd.dur) {
      start = +new Date(day.getFullYear(), day.getMonth(), day.getDate(), cmd.at.h, cmd.at.m);
      end = start + cmd.dur;
    } else {
      const dur = cmd.dur;
      if (sameDay(day, today)) {
        const t = timer();
        end = t ? Math.min(Date.now(), t.start) : Date.now();
        // не поверх уже записанного: заканчиваем перед последней сегодняшней сессией, если она в конце
        start = end - dur;
      } else {
        const dayEnd = +addDays(day, 1);
        const lastEnd = store.entries().filter((e) => e.start >= +day && e.start < dayEnd).reduce((m, e) => Math.max(m, e.end), 0);
        start = Math.max(+new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9), lastEnd);
        end = start + dur;
        if (end > dayEnd) { end = dayEnd; start = end - dur; }
      }
    }
    if (!(end > start)) { ctx.toast('Не понял время сессии — скажите, например: «Добавь сессию программирования вчера с 14 до 16»'); return; }
    if (end - start > MAX_ENTRY) { ctx.toast('Сессия получилась длиннее недели — проверьте время'); return; }
    if (start > Date.now()) { ctx.toast('Это время ещё не наступило — забытую сессию можно добавить только в прошлом'); return; }
    if (end > Date.now()) end = Date.now();
    const make = (aid, created = []) => {
      const pr = resolveProject(cmd.project);
      const e = addEntry({ activity: aid, project: pr ? pr.id : '', note: cmd.note, start, end, source: 'voice' });
      ctx.toast(`Добавлено: ${q(label(e))} — ${dayPhrase(new Date(start))} ${hhmm(start)}–${hhmm(end)} (${fmtDur(end - start)})${created.length ? ` (${created.join(', ')})` : ''}`, {
        action: 'Изменить', timeout: 8000, onAction: () => reveal({ view: 'timeline', day: startOfDay(new Date(start)), edit: e.id }),
      });
      if (inSection()) view.reveal({ day: startOfDay(new Date(start)), flash: e.id });
    };
    if (!cmd.name && !cmd.query) {
      askActivity({ title: `Сессия ${dayPhrase(new Date(start))} ${hhmm(start)}–${hhmm(end)} — какое это было занятие?`, pick: (id) => make(id) });
      return;
    }
    const r = resolveActivity(cmd);
    if (r && r.ask) {
      askActivity({ title: `Какое занятие записать — ${q(r.ask.proposal || cmd.query)}?`, proposal: r.ask.proposal, options: r.ask.options, pick: (id) => make(id) });
      return;
    }
    make(r.activity.id, r.created);
  }

  // ───────── отчёты ─────────
  /** Период вопроса → настройки вида: { period: 'day' | 'week' | 'month' | 'all', anchor }. */
  function periodView(p) {
    if (!p) return {};
    if (p.kind === 'range') return { period: p.to - p.from <= 8 * DAY ? 'week' : p.to - p.from <= 32 * DAY ? 'month' : 'all', anchor: new Date(p.from) };
    return { period: p.kind, anchor: new Date(p.anchor || p.from) };
  }

  /** Данные отчёта за [from, to): общее время, по занятиям и проектам, по дням. */
  function reportData({ from, to }, filter = () => true) {
    const list = entriesLive().filter(filter);
    const now = Date.now();
    const total = sum(list, from, to, now);
    const byAct = [...totalsBy(list, from, to, (e) => e.activity, now)].sort((a, b) => b[1] - a[1]);
    const byProj = [...totalsBy(list, from, to, (e) => e.project || '', now)].filter(([k]) => k).sort((a, b) => b[1] - a[1]);
    const sessions = list.filter((e) => overlap(e, from, to, now) > 0).length;
    return { total, byAct, byProj, sessions };
  }

  function cmdReport(cmd, inStats, text = '') {
    const now = new Date();
    let period = cmd.period;
    if (!period) {
      const d = startOfDay(now);
      period = { kind: 'day', anchor: d, from: +d, to: +addDays(d, 1), label: 'сегодня', implicit: true };
    }
    if (period.kind === 'all') period = { ...period, from: firstStart() || +startOfDay(now) };
    // о чём отчёт: занятие, проект или всё
    let act = null, proj = null, missing = '';
    if (cmd.project) { proj = findProject(cmd.project); if (!proj) missing = `проекта ${q(cmd.project)}`; }
    if (cmd.target && !missing) {
      if (cmd.target.project) proj = findProject(cmd.target.project);
      if (cmd.target.name || (cmd.target.query && !cmd.target.project)) {
        const r = resolveActivity({ ...cmd.target, needMatch: true });
        if (r && r.activity) act = r.activity;
        // «Сколько я работал вчера?» без занятия «Работа» — всё время за день
        else if (!(cmd.target.name === 'Работа' && /^(?:работал|поработал|наработал)/iu.test(cmd.target.query || ''))) missing = `занятия ${q(cmd.target.name || cmd.target.query)}`;
      }
      if (cmd.target.project && !proj && !act) missing = `проекта ${q(cmd.target.project)}`;
      if (proj && act && cmd.target.project) act = null;   // «работа над OmniArchive» — отчёт по проекту
    }
    if (missing) {
      // «Покажи статистику продаж Apple за 2025 год» — не о времени пользователя: такой вопрос
      // (вне Статистики и без «я», «мой», «трекер») отдаём модели
      if (!inStats && !PERSONAL.test(text)) return false;
      const names = store.activities().filter((a) => !a.hidden).slice(0, 6).map((a) => a.name);
      ctx.toast(`Нет ${missing} в статистике${names.length ? `. Есть: ${names.join(', ')}` : ''}`, { action: 'Открыть', onAction: () => reveal({ view: 'overview', ...periodView(cmd.period) }) });
      return true;
    }
    if (inStats && !act && !proj && !cmd.top && view) {
      // в открытой Статистике «Покажи статистику за месяц» — переключить дашборд
      view.reveal({ view: 'overview', ...periodView(period) });
    }
    const filter = act ? (e) => e.activity === act.id : proj ? (e) => e.project === proj.id : () => true;
    const r = reportData(period, filter);
    const what = act ? act.name : proj ? `Проект «${proj.name}»` : '';
    const when = period.label || (period.kind === 'day' ? dayPhrase(new Date(period.from), now) : '');
    // сравнение: для занятия — неделя, месяц и всё время; для периода — разбивка по занятиям
    const extra = [];
    if (act || proj) {
      const d = startOfDay(now);
      const wk = periodRange('week', now), mo = periodRange('month', now);
      const add = (lbl, from, to) => { if (!(from === period.from && to === period.to)) extra.push({ label: lbl, ms: sum(entriesLive().filter(filter), from, to) }); };
      add('сегодня', +d, +addDays(d, 1));
      add('за неделю', wk.from, wk.to);
      add('за месяц', mo.from, mo.to);
      add('всего', firstStart() || 0, +addDays(d, 1));
    }
    // столбики по дням (неделя, месяц, последние N дней) или по месяцам (всё время)
    let bars = null;
    if (period.kind !== 'day') {
      const kind = period.kind === 'all' ? 'all' : (period.to - period.from) <= 8 * DAY ? 'week' : 'month';
      const range = period.kind === 'range' && kind !== 'all'
        ? { buckets: Array.from({ length: Math.round((period.to - period.from) / DAY) }, (_, i) => { const a = addDays(new Date(period.from), i); return { from: +a, to: +addDays(a, 1), label: String(a.getDate()), title: dayPhrase(a, now) }; }) }
        : periodRange(kind, new Date(period.anchor || period.from), { first: firstStart(), now });
      bars = bucketize(entriesLive().filter(filter), range.buckets.slice(-31), () => 'x').map((b) => ({ label: b.bucket.label, title: b.bucket.title, ms: b.total, today: b.bucket.from <= Date.now() && Date.now() < b.bucket.to }));
    }
    const days = Math.max(1, Math.round((Math.min(period.to, +addDays(startOfDay(now), 1)) - period.from) / DAY));
    const rows = act ? [] : r.byAct.slice(0, 6).map(([id, ms]) => ({ name: actName(id), color: colorVar(actColor(id)), ms, share: r.total ? ms / r.total : 0 }));
    let headline = r.total, title = `${what ? `${what} · ` : ''}${cap(when)}`;
    let sub = r.total ? `${sessionsWord(r.sessions)}${period.kind !== 'day' && days > 1 ? ` · в среднем ${fmtDur(r.total / days)} в день` : ''}` : 'Времени не записано';
    if (cmd.top && r.byAct.length) {
      const [id, ms] = r.byAct[0];
      title = `Больше всего ${when}`;
      headline = ms;
      sub = `${actName(id)} — ${Math.round((ms / r.total) * 100)}% из ${fmtDur(r.total)}`;
    }
    const t = timer();
    const live = t && filter({ ...t }) && overlap({ ...t, end: 0 }, period.from, period.to) > 0;
    card.report({
      title, headline: fmtDur(headline), sub, rows, extra, bars, live: live ? label(t) : '',
      open: { view: 'overview', ...periodView(period), activity: act ? act.id : '', project: proj ? proj.id : '' },
    });
    // текст ответа — в «Историю» Чатов
    const textAns = cmd.top && r.byAct.length
      ? `${cap(when)} больше всего — ${actName(r.byAct[0][0])}: ${fmtDur(r.byAct[0][1])} из ${fmtDur(r.total)}`
      : `${what ? `${what} ` : ''}${when}: ${r.total ? fmtDur(r.total) : 'времени не записано'}${extra.length ? ` (${extra.map((x) => `${x.label} — ${fmtDur(x.ms)}`).join(', ')})` : rows.length ? ` — ${rows.slice(0, 4).map((x) => `${x.name} ${fmtDur(x.ms)}`).join(', ')}` : ''}`;
    ctx.toast(cap(textAns), { silent: true });
    return true;
  }

  // ───────── активность в приложении (другие разделы) ─────────
  const watched = new Set();
  function watch(id) {
    const s = ctx.shared(id);
    if (!s || watched.has(id) || typeof s.on !== 'function') return;
    watched.add(id);
    let t = 0;
    s.on(() => { clearTimeout(t); t = setTimeout(() => bus.emit('app'), 400); });
  }
  ctx.on('shared', (id) => { if (SOURCES.some((s) => s.id === id)) { watch(id); bus.emit('app'); } });
  /** Сколько объектов разделы создали за [from, to): [{ ...источник, available, count, total, days }]. */
  function appActivity(from, to, buckets = []) {
    return SOURCES.map((src) => {
      const s = ctx.shared(src.id);
      if (!s) return { ...src, available: false, count: 0, total: 0, days: [] };
      watch(src.id);
      let items = [];
      try { items = s.items() || []; } catch (e) { items = []; }
      const when = (it) => (src.done ? it.done || 0 : it.created || it.at || 0);
      const stamps = items.map(when).filter((x) => x > 0);
      const count = stamps.filter((x) => x >= from && x < to).length;
      const days = buckets.map((b) => stamps.filter((x) => x >= b.from && x < b.to).length);
      return { ...src, available: true, loaded: s.loaded !== false, count, total: src.done ? stamps.length : items.length, days, created: src.done ? items.length : 0 };
    });
  }

  // ───────── экспорт ─────────
  async function exportCsv() {
    const cell = (v) => { const s = String(v == null ? '' : v); return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [['Дата', 'Начало', 'Конец', 'Минут', 'Занятие', 'Проект', 'Описание']];
    for (const e of store.entries()) {
      const d = new Date(e.start);
      rows.push([dayKey(d), hhmm(e.start), hhmm(e.end), Math.round((e.end - e.start) / MIN), actName(e.activity), projName(e.project), e.note || '']);
    }
    const csv = '﻿' + rows.map((r) => r.map(cell).join(';')).join('\r\n');
    const file = new File([csv], `Статистика ${dayKey(new Date())}.csv`, { type: 'text/csv' });
    const ex = ctx.shared('explorer');
    if (ex && typeof ex.save === 'function') {
      try {
        const r = await ex.save([file]);
        const it = r.items && r.items[0];
        if (it) { ctx.toast(`Журнал (${sessionsWord(rows.length - 1)}) сохранён в Проводник: ${q(it.title)}`, { action: 'Показать', onAction: () => ex.open(it.id) }); return; }
        if (r.failed && r.failed.length) throw new Error(r.failed[0].error);
      } catch (e) { ctx.toast(`Не удалось сохранить в Проводник: ${errText(e)}`); return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ───────── загрузка ─────────
  async function load() {
    try {
      await store.load();
    } catch (e) {
      console.error('статистика', e);
      ctx.toast(`Статистика: не удалось прочитать хранилище — ${errText(e)}`);
    }
    if (!store.setting('seeded', false)) {
      if (!store.activities().length) store.setActivities(DEFAULT_ACTIVITIES());
      store.setSetting('seeded', true);
    }
    // таймер шёл, пока приложение было закрыто — предложить остановить на времени закрытия
    const t = timer();
    const alive = prefs.get('stats.alive', 0);
    if (t && alive && alive > t.start && Date.now() - alive > 10 * MIN) {
      setTimeout(() => ctx.toast(`Таймер ${q(label(t))} шёл, пока приложение было закрыто (с ${hhmm(alive)}${sameDay(new Date(alive), new Date()) ? '' : `, ${dayPhrase(new Date(alive))}`})`, {
        action: `Остановить в ${hhmm(alive)}`, timeout: 30000,
        onAction: () => { if (timer() && timer().id === t.id) stopAnnounced({ at: alive }); },
      }), 1200);
    }
    prefs.set('stats.alive', Date.now());
    for (const s of SOURCES) watch(s.id);
    paint();
  }

  const api = {
    store, card,
    on: bus.on,
    load,
    bindView(v) {
      view = v;
      const list = pending;
      pending = [];
      for (const o of list) v.reveal(o);
    },
    command,
    // доступ
    timer, activity, project, actName, projName, actColor, label, entriesLive, firstStart, lastEntry,
    recentActivities, recentCombos,
    // занятия и проекты
    findActivity, addActivity, updateActivity, mergeActivities, removeActivity,
    findProject, addProject, renameProject, removeProject,
    // таймер
    startTimer, stopTimer, stopAnnounced, discardTimer, updateTimer, resume, undoStop, changeTimerActivity, announceStart,
    // сессии
    addEntry, updateEntry, removeEntries, duplicateEntry,
    // отчёты
    reportData, appActivity, exportCsv,
  };
  return api;
}
