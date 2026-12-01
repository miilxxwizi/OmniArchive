/* OmniArchive · Статистика — хранилище: отрезки времени по месяцам, занятия и проекты, идущий таймер.
 *
 * В приложении данные ведёт нативная часть (src-tauri/src/stats.rs) в папке данных пользователя; в
 * браузерном превью — IndexedDB браузера. Отрезки лежат помесячно (файл месяца — массив отрезков,
 * начавшихся в этом месяце): так тысячи сессий читаются быстро. Документы раздела: 'board' — занятия
 * и проекты, 'timer' — идущий таймер (пишется сразу), 'settings'.
 * Изменения записываются с задержкой (после паузы в правках) и при уходе со страницы; поля,
 * начинающиеся с «_», — служебные и не сохраняются.
 */
import { createBus } from '../../core/util.js';
import { monthKey } from './model.js';

const WRITE_DELAY = 400;
const PROFILE = (new URLSearchParams(location.search).get('profile') || '').replace(/[^\w-]/g, '').slice(0, 24);

/** Копия без служебных полей «_…» — для записи. */
const clean = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k && k[0] === '_' ? undefined : x)));
const byStart = (a, b) => a.start - b.start || a.created - b.created;

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = desktop ? nativeBackend(desktop) : browserBackend(PROFILE);
  const bus = createBus();
  const entries = new Map();          // id → отрезок
  let sorted = null;                  // кэш: отрезки по времени начала
  let board = { activities: [], projects: [] };
  let timer = null;
  let settings = {};
  let loaded = false, dir = '';

  const timers = new Map();           // ключ записи → таймер
  const pending = new Map();          // ключ записи → функция записи
  function schedule(key, write, delay = WRITE_DELAY) {
    clearTimeout(timers.get(key));
    pending.set(key, write);
    timers.set(key, setTimeout(() => { timers.delete(key); run(key); }, delay));
  }
  function run(key) {
    const write = pending.get(key);
    pending.delete(key);
    if (!write) return Promise.resolve();
    return Promise.resolve().then(write).catch((e) => { console.error('статистика: запись', e); onError(e); });
  }
  const changed = (why, ids = []) => { sorted = null; bus.emit('change', { why, ids }); };

  /** Записать месяц целиком (все его отрезки). */
  function saveMonth(month) {
    schedule('m:' + month, () => backend.month(month, [...entries.values()].filter((e) => e._m === month).sort(byStart).map(clean)));
  }
  function track(e) {
    const m = monthKey(e.start);
    if (e._m && e._m !== m) saveMonth(e._m);
    e._m = m;
    saveMonth(m);
  }

  const store = {
    native: !!desktop,
    get dir() { return dir; },
    get loaded() { return loaded; },
    /** Подписка на изменения: fn({ why, ids }). why: 'load' | 'put' | 'remove' | 'restore' | 'board' | 'timer'. */
    on: (fn) => bus.on('change', fn),

    async load() {
      const r = await backend.load();
      dir = r.dir || '';
      entries.clear();
      for (const [month, list] of Object.entries(r.months || {})) {
        if (!Array.isArray(list)) continue;
        for (const e of list) {
          if (!e || typeof e !== 'object' || !e.id || !Number.isFinite(e.start) || !Number.isFinite(e.end)) continue;
          e._m = month;
          entries.set(e.id, e);
        }
      }
      const docs = r.docs || {};
      const b = docs.board && typeof docs.board === 'object' ? docs.board : {};
      board = {
        activities: Array.isArray(b.activities) ? b.activities.filter((a) => a && a.id && a.name) : [],
        projects: Array.isArray(b.projects) ? b.projects.filter((p) => p && p.id && p.name) : [],
      };
      timer = docs.timer && typeof docs.timer === 'object' && Number.isFinite(docs.timer.start) ? docs.timer : null;
      settings = docs.settings && typeof docs.settings === 'object' ? docs.settings : {};
      loaded = true;
      changed('load');
    },

    // ───────── отрезки ─────────
    /** Все отрезки по времени начала (без идущего таймера). */
    entries() {
      if (!sorted) sorted = [...entries.values()].sort(byStart);
      return sorted;
    },
    entry: (id) => entries.get(id) || null,
    /** Сохранить отрезок (запись — после паузы). quiet — без события изменения. */
    putEntry(e, { quiet = false } = {}) {
      entries.set(e.id, e);
      track(e);
      if (quiet) sorted = null; else changed('put', [e.id]);
      return e;
    },
    /** Удалить отрезки → удалённые (их можно вернуть restoreEntries). */
    removeEntries(ids) {
      const list = ids.map((id) => entries.get(id)).filter(Boolean);
      for (const e of list) { entries.delete(e.id); saveMonth(e._m); }
      if (list.length) changed('remove', list.map((e) => e.id));
      return list;
    },
    restoreEntries(list) {
      for (const e of list) { entries.set(e.id, e); track(e); }
      if (list.length) changed('restore', list.map((e) => e.id));
    },

    // ───────── занятия и проекты ─────────
    activities: () => board.activities,
    activity: (id) => board.activities.find((a) => a.id === id) || null,
    projects: () => board.projects,
    project: (id) => board.projects.find((p) => p.id === id) || null,
    setActivities(list) { board = { ...board, activities: list }; store.saveBoard(); },
    setProjects(list) { board = { ...board, projects: list }; store.saveBoard(); },
    saveBoard({ quiet = false } = {}) {
      schedule('d:board', () => backend.doc('board', clean(board)));
      if (!quiet) changed('board');
    },

    // ───────── идущий таймер ─────────
    timer: () => timer,
    /** Таймер { id, activity, project, note, start, source, limit? } или null; пишется сразу. */
    setTimer(t, { quiet = false } = {}) {
      timer = t;
      schedule('d:timer', () => backend.doc('timer', t ? clean(t) : null), 0);
      if (!quiet) changed('timer');
    },

    // ───────── настройки ─────────
    setting: (key, def) => (key in settings ? settings[key] : def),
    setSetting(key, value) {
      settings = { ...settings, [key]: value };
      schedule('d:settings', () => backend.doc('settings', settings));
    },

    /** Записать всё отложенное прямо сейчас. */
    flush() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      return Promise.all([...pending.keys()].map(run));
    },
  };

  const flushNow = () => { if (pending.size) store.flush(); };
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); });
  return store;
}

// ───────── нативная часть (Tauri) ─────────
function nativeBackend(desktop) {
  const call = (cmd, args) => desktop.invoke(cmd, args);
  return {
    load: () => call('stats_load'),
    month: (month, list) => call('stats_month_put', { month, entries: list }),
    doc: (key, value) => call('stats_doc_put', { key, value }),
  };
}

// ───────── превью в браузере: IndexedDB ─────────
function browserBackend(profile) {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(profile ? `omni-stats-${profile}` : 'omni-stats', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('months', { keyPath: 'key' });
      d.createObjectStore('docs', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
  async function run(name, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(name, mode);
      const req = fn(t.objectStore(name));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('операция с хранилищем браузера прервана'));
    });
  }
  return {
    async load() {
      const months = {};
      for (const m of await run('months', 'readonly', (s) => s.getAll())) months[m.key] = m.entries;
      const docs = {};
      for (const d of await run('docs', 'readonly', (s) => s.getAll())) docs[d.key] = d.value;
      return { dir: '', months, docs };
    },
    month: (month, list) => (list.length
      ? run('months', 'readwrite', (s) => s.put({ key: month, entries: list }))
      : run('months', 'readwrite', (s) => s.delete(month))),
    doc: (key, value) => (value == null
      ? run('docs', 'readwrite', (s) => s.delete(key))
      : run('docs', 'readwrite', (s) => s.put({ key, value: clean(value) }))),
  };
}
