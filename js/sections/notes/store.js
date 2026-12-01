/* OmniArchive · Заметки — хранилище заметок, документов раздела и картинок.
 *
 * В приложении данные ведёт нативная часть (src-tauri/src/notes.rs) в папке данных этого
 * пользователя; в браузерном превью — IndexedDB браузера. Документы раздела — словарь терминов
 * ('terms'), командные пространства ('spaces'), чаты пространств ('chat-<id>').
 * Заметки записываются с задержкой (после паузы в правках) и при уходе из раздела.
 * В превью ?profile=<имя> в адресе даёт отдельного «пользователя» — так командную работу можно
 * проверить в двух вкладках одного браузера.
 */
import { createBus } from '../../core/util.js';

export const PROFILE = (new URLSearchParams(location.search).get('profile') || '').replace(/[^\w-]/g, '').slice(0, 24);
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
  const backend = desktop ? nativeBackend(desktop) : browserBackend(PROFILE);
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
    native: !!desktop,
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

    /** Открыть ссылку в браузере. */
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

// ───────── превью в браузере: IndexedDB ─────────
function browserBackend(profile) {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('omni-notes' + (profile ? '-' + profile : ''), 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('pages', { keyPath: 'id' });
      d.createObjectStore('trash', { keyPath: 'id' });
      d.createObjectStore('docs', { keyPath: 'key' });
      d.createObjectStore('media', { keyPath: 'id' });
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
  const urls = new Map();
  const blobs = new Map();
  let seq = 0;

  return {
    async load() {
      await run('trash', 'readwrite', (s) => s.clear());
      const pages = await run('pages', 'readonly', (s) => s.getAll());
      const list = await run('docs', 'readonly', (s) => s.getAll());
      const docs = {};
      for (const d of list) docs[d.key] = d.value;
      return { dir: '', pages, docs };
    },
    // структурированное клонирование IndexedDB копирует объект — правки после записи не влияют
    put: (id, page) => run('pages', 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(page)))),
    async remove(ids) {
      for (const id of ids) {
        const p = await run('pages', 'readonly', (s) => s.get(id));
        if (!p) continue;
        await run('trash', 'readwrite', (s) => s.put(p));
        await run('pages', 'readwrite', (s) => s.delete(id));
      }
    },
    async restore(ids) {
      const back = [];
      for (const id of ids) {
        const p = await run('trash', 'readonly', (s) => s.get(id));
        if (!p) continue;
        await run('pages', 'readwrite', (s) => s.put(p));
        await run('trash', 'readwrite', (s) => s.delete(id));
        back.push(p);
      }
      return back;
    },
    doc: (key, value) => (value == null
      ? run('docs', 'readwrite', (s) => s.delete(key))
      : run('docs', 'readwrite', (s) => s.put({ key, value: JSON.parse(JSON.stringify(value)) }))),
    async putMedia(bytes, ext, id) {
      const name = id || `m${Date.now().toString(16)}${(seq++ & 0xffff).toString(16).padStart(4, '0')}.${ext}`;
      if (!/^[\w-]{1,64}\.[a-z0-9]{2,5}$/.test(name)) throw new Error('неверное имя картинки');
      const exists = await run('media', 'readonly', (s) => s.getKey(name));
      if (!exists) await run('media', 'readwrite', (s) => s.put({ id: name, blob: new Blob([bytes], { type: EXT_MIME[ext] || '' }) }));
      return name;
    },
    mediaUrl(name) {
      if (urls.has(name)) return urls.get(name);
      // адрес появится, когда картинка прочитается из IndexedDB; до тех пор — пусто
      const url = '';
      run('media', 'readonly', (s) => s.get(name)).then((rec) => {
        if (!rec) return;
        const u = URL.createObjectURL(rec.blob);
        blobs.set(name, rec.blob);
        urls.set(name, u);
        for (const img of document.querySelectorAll(`img[data-media="${CSS.escape(name)}"]`)) img.src = u;
      }).catch(() => {});
      return url;
    },
    async mediaBytes(name) {
      const rec = blobs.has(name) ? { blob: blobs.get(name) } : await run('media', 'readonly', (s) => s.get(name));
      if (!rec) throw new Error('картинка не найдена');
      return new Uint8Array(await rec.blob.arrayBuffer());
    },
    async missingMedia(ids) {
      const out = [];
      for (const id of ids) if (!(await run('media', 'readonly', (s) => s.getKey(id)))) out.push(id);
      return out;
    },
    async openUrl(url) { window.open(url, '_blank', 'noopener'); },
  };
}
