/* OmniArchive · Планы и задачи — хранилище: задачи, доска (колонки и проекты) и настройки.
 *
 * Данные ведёт нативная часть (src-tauri/src/planner.rs) в папке данных этого пользователя.
 * Документы раздела: доска ('board' — колонки и проекты) и настройки ('settings').
 * Задачи записываются с задержкой (после паузы в правках) и при уходе со страницы; поля,
 * начинающиеся с «_», — служебное состояние интерфейса и не сохраняются.
 */
import { createBus } from '../../core/util.js';

const WRITE_DELAY = 350;

/** Копия без служебных полей «_…» — для записи. */
const clean = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k && k[0] === '_' ? undefined : x)));

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = nativeBackend(desktop);
  const bus = createBus();
  const tasks = new Map();
  let board = { columns: [], projects: [] };
  let settings = {};
  let loaded = false, dir = '';

  const timers = new Map();          // 't:<id>' | 'd:<key>' → таймер записи
  const pending = new Map();         // те же ключи → функция записи
  function schedule(key, write) {
    clearTimeout(timers.get(key));
    pending.set(key, write);
    timers.set(key, setTimeout(() => { timers.delete(key); run(key); }, WRITE_DELAY));
  }
  function run(key) {
    const write = pending.get(key);
    pending.delete(key);
    if (!write) return Promise.resolve();
    return Promise.resolve().then(write).catch((e) => { console.error('планы: запись', e); onError(e); });
  }
  function drop(key) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    pending.delete(key);
  }
  const changed = (why, ids = []) => bus.emit('change', { why, ids });

  const store = {
    get dir() { return dir; },
    get loaded() { return loaded; },
    /** Подписка на изменения: fn({ why, ids }). */
    on: (fn) => bus.on('change', fn),

    async load() {
      const r = await backend.load();
      dir = r.dir || '';
      tasks.clear();
      for (const t of r.tasks || []) if (t && t.id && typeof t === 'object') tasks.set(t.id, t);
      const docs = r.docs || {};
      const b = docs.board && typeof docs.board === 'object' ? docs.board : {};
      board = {
        columns: Array.isArray(b.columns) ? b.columns.filter((c) => c && c.id && c.name) : [],
        projects: Array.isArray(b.projects) ? b.projects.filter((p) => p && p.id && p.name) : [],
      };
      settings = docs.settings && typeof docs.settings === 'object' ? docs.settings : {};
      loaded = true;
      changed('load');
    },

    // ───────── задачи ─────────
    tasks: () => [...tasks.values()],
    task: (id) => tasks.get(id) || null,
    /** Сохранить задачу (запись — после паузы). quiet — без события изменения. */
    putTask(t, { quiet = false } = {}) {
      tasks.set(t.id, t);
      schedule('t:' + t.id, () => backend.put(t.id, clean(t)));
      if (!quiet) changed('put', [t.id]);
    },
    /** Только перерисовать (служебное состояние «_…» изменилось). */
    touch(id) { changed('touch', [id]); },

    /** Удалить задачи (вернуть можно до перезапуска). → удалённые. */
    async removeTasks(ids) {
      const list = ids.map((id) => tasks.get(id)).filter(Boolean);
      for (const t of list) {
        drop('t:' + t.id);
        // несохранённые правки сначала записываем, чтобы «Вернуть» вернуло их
        await backend.put(t.id, clean(t)).catch(() => {});
      }
      await backend.remove(list.map((t) => t.id));
      for (const t of list) tasks.delete(t.id);
      if (list.length) changed('remove', list.map((t) => t.id));
      return list;
    },
    async restoreTasks(ids) {
      const back = await backend.restore(ids);
      for (const t of back) tasks.set(t.id, t);
      if (back.length) changed('restore', back.map((t) => t.id));
      return back;
    },

    // ───────── доска: колонки и проекты ─────────
    columns: () => board.columns,
    column: (id) => board.columns.find((c) => c.id === id) || null,
    projects: () => board.projects,
    project: (id) => board.projects.find((p) => p.id === id) || null,
    setColumns(list) { board = { ...board, columns: list }; store.saveBoard(); },
    setProjects(list) { board = { ...board, projects: list }; store.saveBoard(); },
    /** Доска изменилась (названия колонок или проектов) — записать позже. */
    saveBoard({ quiet = false } = {}) {
      schedule('d:board', () => backend.doc('board', clean(board)));
      if (!quiet) changed('board');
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
    load: () => call('planner_load'),
    put: (id, task) => call('planner_put', { id, task }),
    remove: (ids) => call('planner_remove', { ids }),
    restore: (ids) => call('planner_restore', { ids }),
    doc: (key, value) => call('planner_doc_put', { key, value }),
  };
}
