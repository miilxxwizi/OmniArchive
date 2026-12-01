/* OmniArchive · Чаты с ИИ — хранилище диалогов и документов раздела.
 *
 * В приложении данные ведёт нативная часть (src-tauri/src/chats.rs) в папке данных этого
 * пользователя; в браузерном превью — IndexedDB браузера. Документы раздела — история запросов
 * ИИ-панели ('history') и установленные плагины ('plugins'). Диалоги записываются с задержкой
 * (после паузы) и при уходе со страницы; временные чаты не записываются вовсе.
 */
import { createBus } from '../../core/util.js';

const PROFILE = (new URLSearchParams(location.search).get('profile') || '').replace(/[^\w-]/g, '').slice(0, 24);
const WRITE_DELAY = 500;

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = desktop ? nativeBackend(desktop) : browserBackend(PROFILE);
  const bus = createBus();
  const chats = new Map();
  const docs = new Map();
  const timers = new Map();          // 'c:<id>' | 'd:<key>' → таймер записи
  const pending = new Map();         // те же ключи → функция записи
  let loaded = false;

  const changed = (why, ids = []) => bus.emit('change', { why, ids });

  function run(write) {
    return Promise.resolve().then(write).catch((e) => { console.error('чаты: запись', e); onError(e); });
  }
  function schedule(key, write) {
    clearTimeout(timers.get(key));
    pending.set(key, write);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      const w = pending.get(key);
      pending.delete(key);
      if (w) run(w);
    }, WRITE_DELAY));
  }
  function drop(key) {
    clearTimeout(timers.get(key));
    timers.delete(key);
    pending.delete(key);
  }

  const store = {
    native: !!desktop,
    get loaded() { return loaded; },
    on: (fn) => bus.on('change', fn),

    all: () => [...chats.values()],
    get: (id) => chats.get(id) || null,

    async load() {
      const r = await backend.load();
      chats.clear();
      for (const c of r.chats || []) if (c && c.id && Array.isArray(c.messages)) chats.set(c.id, c);
      docs.clear();
      for (const [k, v] of Object.entries(r.docs || {})) docs.set(k, v);
      loaded = true;
      changed('load');
    },

    /** Сохранить диалог (запись — после паузы). Временные чаты не сохраняются. */
    put(chat, { quiet = false } = {}) {
      if (!chat || chat.temp) return;
      const known = chats.has(chat.id);
      chats.set(chat.id, chat);
      schedule('c:' + chat.id, () => backend.put(chat.id, chat));
      if (!quiet) changed(known ? 'put' : 'add', [chat.id]);
    },

    /** Удалить диалоги (вернуть можно до перезапуска приложения). */
    async remove(ids) {
      const list = ids.map((id) => chats.get(id)).filter(Boolean);
      for (const c of list) {
        drop('c:' + c.id);
        // несохранённые правки сначала записываем, чтобы «Вернуть» вернуло их
        await backend.put(c.id, c).catch(() => {});
      }
      await backend.remove(list.map((c) => c.id));
      for (const c of list) chats.delete(c.id);
      if (list.length) changed('remove', list.map((c) => c.id));
      return list;
    },

    async restore(ids) {
      const back = await backend.restore(ids);
      for (const c of back) chats.set(c.id, c);
      if (back.length) changed('restore', back.map((c) => c.id));
      return back;
    },

    /** Документ раздела. */
    doc: (key, def = null) => (docs.has(key) ? docs.get(key) : def),
    setDoc(key, value) {
      if (value == null) docs.delete(key); else docs.set(key, value);
      schedule('d:' + key, () => backend.doc(key, value == null ? null : docs.get(key)));
    },

    /** Записать всё отложенное прямо сейчас. */
    flush() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      const list = [...pending.values()];
      pending.clear();
      return Promise.all(list.map(run));
    },

    /** Адрес для запуска приложения (HTML) в <iframe> песочницы. → { url, revoke } */
    appUrl: (htmlText) => backend.appUrl(htmlText),

    /** Открыть ссылку из ответа в браузере. */
    openUrl: (url) => backend.openUrl(url),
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
    load: () => call('chats_load'),
    put: (id, chat) => call('chats_put', { id, chat }),
    remove: (ids) => call('chats_remove', { ids }),
    restore: (ids) => call('chats_restore', { ids }),
    doc: (key, value) => call('chats_doc_put', { key, value }),
    async appUrl(htmlText) {
      const id = await call('chats_app_put', { html: htmlText });
      return { url: desktop.protocolUrl('omniapp', id), revoke: () => {} };
    },
    // ссылки открывает общая команда нативной части (notes.rs): только http, https и mailto
    openUrl: (url) => call('notes_open_url', { url }),
  };
}

// ───────── превью в браузере: IndexedDB ─────────
function browserBackend(profile) {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('omni-chats' + (profile ? '-' + profile : ''), 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('chats', { keyPath: 'id' });
      d.createObjectStore('trash', { keyPath: 'id' });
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
  // структурированное клонирование IndexedDB копирует объект — правки после записи не влияют
  const plain = (v) => JSON.parse(JSON.stringify(v));

  return {
    async load() {
      await run('trash', 'readwrite', (s) => s.clear());
      const chats = await run('chats', 'readonly', (s) => s.getAll());
      const list = await run('docs', 'readonly', (s) => s.getAll());
      const docs = {};
      for (const d of list) docs[d.key] = d.value;
      return { chats, docs };
    },
    put: (id, chat) => run('chats', 'readwrite', (s) => s.put(plain(chat))),
    async remove(ids) {
      for (const id of ids) {
        const c = await run('chats', 'readonly', (s) => s.get(id));
        if (!c) continue;
        await run('trash', 'readwrite', (s) => s.put(c));
        await run('chats', 'readwrite', (s) => s.delete(id));
      }
    },
    async restore(ids) {
      const back = [];
      for (const id of ids) {
        const c = await run('trash', 'readonly', (s) => s.get(id));
        if (!c) continue;
        await run('chats', 'readwrite', (s) => s.put(c));
        await run('trash', 'readwrite', (s) => s.delete(id));
        back.push(c);
      }
      return back;
    },
    doc: (key, value) => (value == null
      ? run('docs', 'readwrite', (s) => s.delete(key))
      : run('docs', 'readwrite', (s) => s.put({ key, value: plain(value) }))),
    async appUrl(htmlText) {
      const url = URL.createObjectURL(new Blob([htmlText], { type: 'text/html' }));
      return { url, revoke: () => URL.revokeObjectURL(url) };
    },
    async openUrl(url) { window.open(url, '_blank', 'noopener'); },
  };
}
