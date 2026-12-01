/* OmniArchive · Архив — хранилище: группы ленты, элементы, офлайн-копии страниц и медиа.
 *
 * Данные ведёт нативная часть (src-tauri/src/archive.rs) в папке данных этого пользователя.
 * Документы раздела: группы ленты ('groups' — порядок, названия и выжимки) и настройки ('settings').
 * Элементы записываются с задержкой (после паузы в правках) и при уходе со страницы; поля,
 * начинающиеся с «_», — служебное состояние интерфейса и не сохраняются.
 * Страницы и картинки для офлайн-копий загружает тоже нативная часть (archive_fetch).
 */
import { createBus } from '../../core/util.js';

const WRITE_DELAY = 400;
export const MAX_MEDIA = 64 << 20;

const MIME_EXT = {
  'image/png': 'png', 'image/apng': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'application/pdf': 'pdf', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a',
};
const EXT_ALIAS = { jpeg: 'jpg', jfif: 'jpg', m4v: 'mp4', oga: 'ogg', opus: 'ogg' };
export const EXT_MIME = {
  png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  avif: 'image/avif', ico: 'image/x-icon', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
};
export const IMAGE_EXT = ['png', 'jpg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'];

/** Расширение файла для media по типу или имени ('' — архив такой файл не хранит). */
export function mediaExt(file) {
  const byType = MIME_EXT[String((file && file.type) || '').toLowerCase()];
  if (byType) return byType;
  const m = /\.([a-z0-9]{2,5})$/i.exec((file && file.name) || '');
  let e = m ? m[1].toLowerCase() : '';
  e = EXT_ALIAS[e] || e;
  return EXT_MIME[e] ? e : '';
}
export const mimeExt = (mime) => MIME_EXT[String(mime || '').split(';')[0].trim().toLowerCase()] || '';

/** Копия без служебных полей «_…» — для записи. */
const clean = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k && k[0] === '_' ? undefined : x)));

export function createStore(desktop, { onError = () => {} } = {}) {
  const backend = nativeBackend(desktop);
  const bus = createBus();
  const items = new Map();
  let groups = [];
  let settings = {};
  let loaded = false, dir = '';

  const timers = new Map();          // 'i:<id>' | 'd:<key>' → таймер записи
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
    return Promise.resolve().then(write).catch((e) => { console.error('архив: запись', e); onError(e); });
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
      items.clear();
      for (const it of r.items || []) if (it && it.id && it.group) items.set(it.id, it);
      const docs = r.docs || {};
      groups = Array.isArray(docs.groups && docs.groups.list) ? docs.groups.list.filter((g) => g && g.id && g.name) : [];
      settings = docs.settings && typeof docs.settings === 'object' ? docs.settings : {};
      loaded = true;
      changed('load');
    },

    // ───────── группы ─────────
    /** Группы в порядке ленты. */
    groups: () => groups,
    group: (id) => groups.find((g) => g.id === id) || null,
    /** Новый порядок или состав групп. */
    setGroups(list) {
      groups = list;
      store.saveGroups();
    },
    /** Группы изменились (название, выжимка) — записать позже. */
    saveGroups({ quiet = false } = {}) {
      schedule('d:groups', () => backend.doc('groups', { list: clean(groups) }));
      if (!quiet) changed('groups');
    },

    // ───────── элементы ─────────
    items: () => [...items.values()],
    item: (id) => items.get(id) || null,
    inGroup: (gid) => [...items.values()].filter((i) => i.group === gid),
    /** Сохранить элемент (запись — после паузы). quiet — без события изменения. */
    putItem(item, { quiet = false } = {}) {
      items.set(item.id, item);
      schedule('i:' + item.id, () => backend.put(item.id, clean(item)));
      if (!quiet) changed('put', [item.id]);
    },
    /** Только перерисовать (служебное состояние «_…» изменилось). */
    touch(id) { changed('touch', [id]); },

    /** Удалить элементы (вернуть можно до перезапуска). → удалённые. */
    async removeItems(ids) {
      const list = ids.map((id) => items.get(id)).filter(Boolean);
      for (const it of list) {
        clearTimeout(timers.get('i:' + it.id));
        timers.delete('i:' + it.id);
        pending.delete('i:' + it.id);
        // несохранённые правки сначала записываем, чтобы «Вернуть» вернуло их
        await backend.put(it.id, clean(it)).catch(() => {});
      }
      await backend.remove(list.map((it) => it.id));
      for (const it of list) items.delete(it.id);
      if (list.length) changed('remove', list.map((it) => it.id));
      return list;
    },
    async restoreItems(ids) {
      const back = await backend.restore(ids);
      for (const it of back) items.set(it.id, it);
      if (back.length) changed('restore', back.map((it) => it.id));
      return back;
    },

    // ───────── настройки ─────────
    setting: (key, def) => (key in settings ? settings[key] : def),
    setSetting(key, value) {
      settings = { ...settings, [key]: value };
      schedule('d:settings', () => backend.doc('settings', settings));
    },

    // ───────── офлайн-копии и медиа ─────────
    putPage: (id, html) => backend.putPage(id, html),
    getPage: (id) => backend.getPage(id),
    /** Сохранить файл (File, Blob или байты) в media → имя. */
    async putMedia(data, ext) {
      const e = EXT_ALIAS[ext] || ext || mediaExt(data);
      if (!EXT_MIME[e]) throw new Error('такой формат файла архив не хранит');
      const size = data.byteLength != null ? data.byteLength : data.size;
      if (size > MAX_MEDIA) throw new Error('файл больше 64 МБ — такие лучше хранить в Проводнике');
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
      return backend.putMedia(bytes, e);
    },
    /** Адрес файла media для <img>/<video>/<iframe> (протокол omniarc). */
    mediaUrl: (name) => (name ? backend.mediaUrl(name) : ''),
    mimeOf: (name) => EXT_MIME[String(name || '').split('.').pop()] || 'application/octet-stream',

    /** Страница по ссылке → { url, status, mime, charset, size, media, bytes }. */
    fetchPage: (url) => backend.fetchPage(url),
    /** Картинка статьи → { name, mime, size }. */
    fetchMedia: (url, referer) => backend.fetchMedia(url, referer),
    openUrl: (url) => backend.openUrl(url),
    /** Открыть папку архива в системном проводнике. */
    reveal: () => backend.reveal(),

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
  const call = (cmd, args, options) => desktop.invoke(cmd, args, options);
  const toBuffer = (r) => (r instanceof ArrayBuffer ? r : new Uint8Array(r).buffer);
  return {
    load: () => call('archive_load'),
    put: (id, item) => call('archive_put', { id, item }),
    remove: (ids) => call('archive_remove', { ids }),
    restore: (ids) => call('archive_restore', { ids }),
    doc: (key, value) => call('archive_doc_put', { key, value }),
    putPage: (id, html) => call('archive_page_put', { id, html }),
    getPage: (id) => call('archive_page_get', { id }),
    putMedia: (bytes, ext) => call('archive_media_put', bytes, { headers: { 'x-ext': ext } }),
    mediaUrl: (name) => desktop.protocolUrl('omniarc', name),
    async fetchPage(url) {
      const buf = toBuffer(await call('archive_fetch', { url }));
      const u8 = new Uint8Array(buf);
      const n = new DataView(buf).getUint32(0, true);
      const meta = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + n)));
      meta.bytes = u8.subarray(4 + n);
      return meta;
    },
    fetchMedia: (url, referer) => call('archive_fetch_media', { url, referer: referer || null }),
    openUrl: (url) => call('archive_open_url', { url }),
    reveal: () => call('archive_reveal'),
  };
}
