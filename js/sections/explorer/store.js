/* OmniArchive · Проводник — хранилище файлов.
 *
 * В приложении файлы и их список ведёт нативная часть (src-tauri/src/explorer.rs): файлы
 * копируются в папку данных приложения этого пользователя. В браузерном превью — IndexedDB
 * этого браузера (те же операции, без системных функций «Открыть» и «Показать в папке»).
 * Запись файла: { id, name, size, added, modified, opened, favorite, source } + вычисляемые
 * ext, cat (раздел по типу) и used (последнее использование — для «Недавних»).
 */
import { createBus } from '../../core/util.js';
import { extOf, categoryOf } from './types.js';

const CHUNK = 4 << 20;          // в приложение файл передаётся кусками по 4 МБ
const READ_STEP = 16 << 20;     // и читается обратно кусками по 16 МБ
const MAX_NAME = 180;

// ───────── имена файлов (те же правила, что в explorer.rs) ─────────
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const splitExt = (name) => {
  const i = name.lastIndexOf('.');
  return i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ''];
};

/** Имя для хранилища: без пути и запрещённых в Windows символов. */
export function cleanName(raw) {
  let n = String(raw || '').split(/[\\/]/).pop().replace(FORBIDDEN, '_').replace(/^\s+/, '').replace(/[. ]+$/, '');
  if (!n) n = 'Без имени';
  if (RESERVED.test(n.split('.')[0].trim())) n = '_' + n;
  const chars = [...n];
  if (chars.length > MAX_NAME) {
    let [stem, ext] = splitExt(n);
    if ([...ext].length > 16) ext = '';
    n = [...stem].slice(0, MAX_NAME - [...ext].length).join('').replace(/[. ]+$/, '') + ext;
  }
  return n;
}

/** Причина, по которой имя нельзя дать файлу, или '' — имя подходит. */
export function nameError(name) {
  if (!name.trim()) return 'Введите имя файла';
  if (/[<>:"/\\|?*]/.test(name)) return 'Имя файла не должно содержать символы \\ / : * ? " < > |';
  if (/[. ]$/.test(name)) return 'Имя не должно заканчиваться точкой или пробелом';
  if (RESERVED.test(name.split('.')[0].trim())) return 'Это имя зарезервировано Windows';
  if ([...name].length > MAX_NAME) return `Имя длиннее ${MAX_NAME} символов`;
  if (cleanName(name) !== name) return 'Недопустимое имя файла';
  return '';
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

function uniqueName(name, taken) {
  if (!taken(name)) return name;
  const [stem, ext] = splitExt(name);
  for (let n = 2; ; n++) {
    const c = `${stem} (${n})${ext}`;
    if (!taken(c)) return c;
  }
}

const abortError = () => new DOMException('Сохранение отменено', 'AbortError');

// ───────── хранилище ─────────
export function createStore(desktop) {
  const backend = desktop ? nativeBackend(desktop) : browserBackend();
  const bus = createBus();
  const byId = new Map();
  let files = [];
  let loaded = false;

  function decorate(e) {
    e.ext = extOf(e.name);
    e.cat = categoryOf(e.name);
    e.used = Math.max(e.added || 0, e.opened || 0);
    return e;
  }
  function upsert(raw) {
    const old = byId.get(raw.id);
    if (old) return decorate(Object.assign(old, raw));
    const e = decorate({ ...raw });
    files.push(e);
    byId.set(e.id, e);
    return e;
  }
  function forget(ids) {
    const s = new Set(ids);
    files = files.filter((f) => !s.has(f.id));
    for (const id of s) byId.delete(id);
  }
  const changed = (why, ids = []) => bus.emit('change', { why, ids });

  const store = {
    /** true — настольное приложение (файлы на диске), false — превью в браузере. */
    native: backend.native,
    /** Папка хранилища на диске ('' в превью). */
    get dir() { return backend.dir; },
    get files() { return files; },
    get loaded() { return loaded; },
    get: (id) => byId.get(id) || null,
    /** Подписка на изменения: fn({ why, ids }). */
    on: (fn) => bus.on('change', fn),

    /** Перечитать список (в приложении — сверить с папкой: файлы могли положить или удалить вручную). */
    async load() {
      const list = await backend.list();
      const keep = new Map(files.map((f) => [f.id, f]));
      files = [];
      byId.clear();
      for (const raw of list) {
        const e = keep.has(raw.id) ? Object.assign(keep.get(raw.id), raw) : { ...raw };
        decorate(e);
        files.push(e);
        byId.set(e.id, e);
      }
      loaded = true;
      changed('load');
      return files;
    },

    /** Сохранить один файл. → { entry, duplicate } (duplicate — такой файл уже был). */
    async importFile(file, { source = 'drop', onProgress, signal } = {}) {
      const r = await backend.upload(file, { source, onProgress, signal });
      const entry = upsert(r.entry);
      if (!r.duplicate) changed('add', [entry.id]);
      return { entry, duplicate: !!r.duplicate };
    },

    async rename(id, name) {
      const e = upsert(await backend.rename(id, name));
      changed('rename', [id]);
      return e;
    },

    /** Удалить (до перезапуска приложения можно вернуть). → { removed, failed: [{ entry, error }] } */
    async remove(ids) {
      const entries = ids.map((id) => byId.get(id)).filter(Boolean);
      const failures = await backend.remove(entries.map((e) => e.id));
      const bad = new Map((failures || []).map((f) => [f.id, f.error]));
      const removed = entries.filter((e) => !bad.has(e.id));
      forget(removed.map((e) => e.id));
      if (removed.length) changed('remove', removed.map((e) => e.id));
      return { removed, failed: entries.filter((e) => bad.has(e.id)).map((entry) => ({ entry, error: bad.get(entry.id) })) };
    },

    async restore(ids) {
      const back = (await backend.restore(ids)).map(upsert);
      if (back.length) changed('restore', back.map((e) => e.id));
      return back;
    },

    async setFavorite(ids, value) {
      await backend.favorite(ids, value);
      for (const id of ids) { const e = byId.get(id); if (e) e.favorite = value; }
      changed('favorite', ids);
    },

    /** Отметить использование файла (раздел «Недавние»). */
    async touch(id) {
      const e = byId.get(id);
      if (!e) return;
      try { e.opened = await backend.touch(id); } catch (err) { return; }
      decorate(e);
      changed('touch', [id]);
    },

    /** Открыть программой по умолчанию (в превью — в новой вкладке). */
    async open(id) {
      const e = byId.get(id);
      if (!e) return;
      const at = await backend.open(e);
      if (at) { e.opened = at; decorate(e); changed('touch', [id]); }
    },

    /** Показать в системном проводнике; без id — открыть папку хранилища. */
    reveal: (id) => backend.reveal(id || null),

    /** Адрес для <img>/<video>/<iframe>. */
    url: (e) => backend.url(e),
    /** Часть содержимого: ArrayBuffer длиной не больше length. */
    read: (e, offset = 0, length = e.size) => backend.read(e, offset, Math.max(0, length)),
  };
  return store;
}

// ───────── нативная часть (Tauri) ─────────
function nativeBackend(desktop) {
  const call = (cmd, args, options) => desktop.invoke(cmd, args, options);
  let dir = '';
  return {
    native: true,
    get dir() { return dir; },

    async list() {
      const r = await call('explorer_list');
      dir = r.dir || '';
      return r.files || [];
    },

    async upload(file, { source, onProgress, signal }) {
      // папка или недоступный файл дадут ошибку уже на первом чтении — до начала передачи
      await file.slice(0, 1).arrayBuffer();
      const token = await call('explorer_upload_begin', {
        name: file.name, size: file.size, modified: file.lastModified || 0, source,
      });
      try {
        for (let pos = 0; pos < file.size; pos += CHUNK) {
          if (signal && signal.aborted) throw abortError();
          const end = Math.min(file.size, pos + CHUNK);
          const bytes = new Uint8Array(await file.slice(pos, end).arrayBuffer());
          await call('explorer_upload_chunk', bytes, { headers: { 'x-upload': token } });
          if (onProgress) onProgress(end);
        }
        if (signal && signal.aborted) throw abortError();
        return await call('explorer_upload_finish', { token });
      } catch (err) {
        call('explorer_upload_abort', { token }).catch(() => {});
        throw err;
      }
    },

    rename: (id, name) => call('explorer_rename', { id, name }),
    remove: (ids) => call('explorer_remove', { ids }),
    restore: (ids) => call('explorer_restore', { ids }),
    favorite: (ids, value) => call('explorer_favorite', { ids, value }),
    touch: (id) => call('explorer_touch', { id }),
    open: (e) => call('explorer_open', { id: e.id }),
    reveal: (id) => call('explorer_reveal', { id }),
    url: (e) => `${desktop.protocolUrl('omnifile', e.id)}?v=${e.size}.${e.modified}`,
    /** Нативная часть отдаёт не больше 32 МБ за раз — длинное чтение идёт кусками. */
    async read(e, offset, length) {
      const end = Math.min(e.size, offset + length);
      const parts = [];
      for (let pos = offset; pos < end; pos += READ_STEP) {
        const r = await call('explorer_read', { id: e.id, offset: pos, length: Math.min(READ_STEP, end - pos) });
        const buf = r instanceof ArrayBuffer ? r : new Uint8Array(r).buffer;
        parts.push(buf);
        if (buf.byteLength < Math.min(READ_STEP, end - pos)) break;      // файл короче, чем думали
      }
      if (parts.length === 1) return parts[0];
      return new Blob(parts).arrayBuffer();
    },
  };
}

// ───────── превью в браузере: IndexedDB ─────────
function browserBackend() {
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('omni-explorer', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('files', { keyPath: 'id' });
      r.result.createObjectStore('trash', { keyPath: 'id' });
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
  const get = (name, id) => run(name, 'readonly', (s) => s.get(id));
  const put = (name, rec) => run(name, 'readwrite', (s) => s.put(rec));
  const del = (name, id) => run(name, 'readwrite', (s) => s.delete(id));

  let seq = 0;
  const newId = () => Date.now().toString(16) + (seq++ & 0xfff).toString(16).padStart(3, '0');
  const meta = ({ blob, ...m }) => m;
  const blobs = new Map();          // id → Blob из IndexedDB
  const urls = new Map();           // id → blob: адрес
  let metas = [];

  function dropUrl(id) {
    const u = urls.get(id);
    if (u) { URL.revokeObjectURL(u); urls.delete(id); }
  }
  async function sameBlob(a, b) {
    if (!a || a.size !== b.size) return false;
    for (let pos = 0; pos < a.size; pos += CHUNK) {
      const [x, y] = await Promise.all([a.slice(pos, pos + CHUNK).arrayBuffer(), b.slice(pos, pos + CHUNK).arrayBuffer()]);
      const ux = new Uint8Array(x), uy = new Uint8Array(y);
      for (let i = 0; i < ux.length; i++) if (ux[i] !== uy[i]) return false;
    }
    return true;
  }
  async function patch(id, fn) {
    const rec = await get('files', id);
    if (!rec) throw new Error('файл не найден в проводнике');
    fn(rec);
    await put('files', rec);
    const i = metas.findIndex((m) => m.id === id);
    if (i >= 0) metas[i] = meta(rec);
    return rec;
  }
  const taken = (name, except) => metas.some((m) => m.id !== except && sameName(m.name, name));

  return {
    native: false,
    dir: '',

    async list() {
      await run('trash', 'readwrite', (s) => s.clear());   // корзина живёт до перезапуска, как в приложении
      const all = await run('files', 'readonly', (s) => s.getAll());
      blobs.clear();
      for (const r of all) blobs.set(r.id, r.blob);
      metas = all.map(meta);
      return metas.map((m) => ({ ...m }));
    },

    async upload(file, { source }) {
      await file.slice(0, 1).arrayBuffer();
      const name = cleanName(file.name);
      for (const m of metas.filter((x) => x.size === file.size && sameName(x.name, name))) {
        if (await sameBlob(blobs.get(m.id), file)) return { entry: { ...m }, duplicate: true };
      }
      const now = Date.now();
      const entry = {
        id: newId(), name: uniqueName(name, (n) => taken(n)), size: file.size, added: now,
        modified: file.lastModified || now, opened: 0, favorite: false, source,
      };
      await put('files', { ...entry, blob: file });
      const rec = await get('files', entry.id);     // браузер хранит свою копию содержимого
      blobs.set(entry.id, rec ? rec.blob : file);
      metas.push(entry);
      return { entry: { ...entry }, duplicate: false };
    },

    async rename(id, name) {
      if (taken(name, id)) throw new Error(`файл «${name}» уже есть в проводнике`);
      return meta(await patch(id, (r) => { r.name = name; }));
    },

    async remove(ids) {
      for (const id of ids) {
        const rec = await get('files', id);
        if (!rec) continue;
        await put('trash', rec);
        await del('files', id);
        metas = metas.filter((m) => m.id !== id);
        blobs.delete(id);
        dropUrl(id);
      }
      return [];
    },

    async restore(ids) {
      const back = [];
      for (const id of ids) {
        const rec = await get('trash', id);
        if (!rec) continue;
        rec.name = uniqueName(rec.name, (n) => taken(n));
        await put('files', rec);
        await del('trash', id);
        blobs.set(id, rec.blob);
        metas.push(meta(rec));
        back.push(meta(rec));
      }
      return back;
    },

    async favorite(ids, value) {
      for (const id of ids) await patch(id, (r) => { r.favorite = value; });
    },

    async touch(id) {
      const now = Date.now();
      await patch(id, (r) => { r.opened = now; });
      return now;
    },

    async open(e) {
      window.open(this.url(e), '_blank', 'noopener');
      return this.touch(e.id);
    },

    async reveal() {
      throw new Error('«Показать в папке» работает в настольном приложении');
    },

    url(e) {
      if (!urls.has(e.id) && blobs.has(e.id)) urls.set(e.id, URL.createObjectURL(blobs.get(e.id)));
      return urls.get(e.id) || '';
    },

    async read(e, offset, length) {
      const b = blobs.get(e.id);
      if (!b) throw new Error('файл не найден в проводнике');
      return b.slice(offset, offset + length).arrayBuffer();
    },
  };
}
