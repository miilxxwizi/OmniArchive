/* OmniArchive · Чаты с ИИ — хранилище диалогов и документов раздела.
 *
 * Данные ведёт нативная часть (src-tauri/src/chats.rs) в папке данных этого пользователя.
 * Документы раздела — история запросов ИИ-панели ('history') и установленные плагины ('plugins'). Диалоги записываются с задержкой
 * (после паузы) и при уходе со страницы; временные чаты не записываются вовсе.
 */
import { createBus } from '../../core/util.js';

const WRITE_DELAY = 500;

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = nativeBackend(desktop);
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

    /** Открыть ссылку из ответа в браузере по умолчанию. */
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
