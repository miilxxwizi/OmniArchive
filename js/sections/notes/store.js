/* OmniArchive · Заметки — хранилище заметок, документов раздела и картинок.
 *
 * Данные ведёт нативная часть (src-tauri/src/notes.rs) в папке данных этого пользователя.
 * Документы раздела — словарь терминов ('terms'), командные пространства ('spaces'), чаты
 * пространств ('chat-<id>'). Заметки записываются с задержкой (после паузы в правках) и при
 * уходе из раздела.
 */
import { createBus } from '../../core/util.js';

const WRITE_DELAY = 450;

const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico' };
const EXT_MIME = Object.fromEntries(Object.entries(MIME_EXT).map(([m, e]) => [e, m]));
EXT_MIME.jpg = 'image/jpeg';

/** Расширение картинки по типу или имени файла ('' — не картинка, которую можно сохранить). */
export function imageExt(file) {
  const byType = MIME_EXT[(file && file.type) || ''];
  if (byType) return byType;
  const m = /\.([a-z0-9]{2,5})$/i.exec((file && file.name) || '');
  const e = m ? m[1].toLowerCase() : '';
  if (e === 'jpeg' || e === 'jfif') return 'jpg';
  return EXT_MIME[e] ? e : '';
}

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = nativeBackend(desktop);
  const bus = createBus();
  const notes = new Map();
  const docs = new Map();
  const timers = new Map();          // 'n:<id>' | 'd:<key>' → таймер записи
  let loaded = false, dir = '';

  const changed = (why, ids = []) => bus.emit('change', { why, ids });

  function schedule(key, write) {
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); run(write); }, WRITE_DELAY));
    pendingWrites.set(key, write);
  }
  const pendingWrites = new Map();
  function run(write) {
    for (const [k, w] of pendingWrites) if (w === write) pendingWrites.delete(k);
    return Promise.resolve().then(write).catch((e) => { console.error('заметки: запись', e); onError(e); });
  }

  const store = {
    get dir() { return dir; },
    get loaded() { return loaded; },
    on: (fn) => bus.on('change', fn),

    all: () => [...notes.values()],
    get: (id) => notes.get(id) || null,

    async load() {
      const r = await backend.load();
      dir = r.dir || '';
      notes.clear();
      for (const p of r.pages || []) if (p && p.id && Array.isArray(p.blocks)) notes.set(p.id, p);
      docs.clear();
      for (const [k, v] of Object.entries(r.docs || {})) docs.set(k, v);
      loaded = true;
      changed('load');
    },

    /** Сохранить заметку (запись — после паузы). quiet — без события изменения. */
    put(note, { quiet = false } = {}) {
      notes.set(note.id, note);
      schedule('n:' + note.id, () => backend.put(note.id, note));
      if (!quiet) changed('put', [note.id]);
    },

    /** Удалить заметки (вернуть можно до перезапуска). */
    async remove(ids) {
      const list = ids.map((id) => notes.get(id)).filter(Boolean);
      for (const n of list) {
        clearTimeout(timers.get('n:' + n.id));
        timers.delete('n:' + n.id);
        pendingWrites.delete('n:' + n.id);
        // несохранённые правки сначала записываем, чтобы «Вернуть» вернуло их
        await backend.put(n.id, n).catch(() => {});
      }
      await backend.remove(list.map((n) => n.id));
      for (const n of list) notes.delete(n.id);
      if (list.length) changed('remove', list.map((n) => n.id));
      return list;
    },

    async restore(ids) {
      const back = await backend.restore(ids);
      for (const p of back) notes.set(p.id, p);
      if (back.length) changed('restore', back.map((p) => p.id));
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
      const list = [...pendingWrites.values()];
      pendingWrites.clear();
      return Promise.all(list.map(run));
    },

    // ───────── картинки ─────────
    /** Сохранить картинку (File, Blob или байты). id — своё имя (картинки из командного пространства). */
    async putMedia(data, { ext, id } = {}) {
      const e = ext || imageExt(data);
      if (!e) throw new Error('такой формат картинки не поддерживается');
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
      return backend.putMedia(bytes, e, id || null);
    },
    mediaUrl: (name) => (name ? backend.mediaUrl(name) : ''),
    mediaBytes: (name) => backend.mediaBytes(name),
    missingMedia: (names) => backend.missingMedia(names),
    mimeOf: (name) => EXT_MIME[String(name).split('.').pop()] || 'application/octet-stream',

    /** Открыть ссылку в браузере по умолчанию. */
    openUrl: (url) => backend.openUrl(url),
  };

  const flushNow = () => { if (pendingWrites.size) store.flush(); };
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushNow(); });
  return store;
}

// ───────── нативная часть (Tauri) ─────────
function nativeBackend(desktop) {
  const call = (cmd, args, options) => desktop.invoke(cmd, args, options);
  return {
    load: () => call('notes_load'),
    put: (id, page) => call('notes_put', { id, page }),
    remove: (ids) => call('notes_remove', { ids }),
    restore: (ids) => call('notes_restore', { ids }),
    doc: (key, value) => call('notes_doc_put', { key, value }),
    putMedia: (bytes, ext, id) => call('notes_media_put', bytes, { headers: id ? { 'x-ext': ext, 'x-id': id } : { 'x-ext': ext } }),
    mediaUrl: (name) => desktop.protocolUrl('omninote', name),
    async mediaBytes(name) {
      const r = await call('notes_media_read', { id: name });
      return r instanceof ArrayBuffer ? new Uint8Array(r) : new Uint8Array(r);
    },
    missingMedia: (ids) => (ids.length ? call('notes_media_missing', { ids }) : Promise.resolve([])),
    openUrl: (url) => call('notes_open_url', { url }),
  };
}
