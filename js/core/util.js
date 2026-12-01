/* OmniArchive — мелкие общие утилиты каркаса и разделов. */

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

/** Элемент из HTML-строки (возвращает первый корневой узел). */
export function html(str) {
  const t = document.createElement('template');
  t.innerHTML = String(str).trim();
  return t.content.firstElementChild;
}

/** Фокус в поле ввода — горячие клавиши разделов в этот момент не срабатывают. */
export const isEditable = (el) =>
  !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** Настройки интерфейса. localStorage может быть недоступен — тогда просто не запоминаем. */
const PREFIX = 'omni.';
export const prefs = {
  get(key, def) {
    try {
      const v = localStorage.getItem(PREFIX + key);
      return v == null ? def : JSON.parse(v);
    } catch (e) {
      return def;
    }
  },
  set(key, val) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(val)); } catch (e) { /* недоступно */ }
  },
};

/** Простейшая шина событий: on(type, fn) → функция отписки; emit(type, data). */
export function createBus() {
  const map = new Map();
  return {
    on(type, fn) {
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
      return () => map.get(type).delete(fn);
    },
    emit(type, data) {
      for (const fn of [...(map.get(type) || [])]) {
        try { fn(data); } catch (e) { console.error(e); }
      }
    },
  };
}

const nf = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
/** 2740937888 → «2,6 ГБ». */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${nf.format(n)} ${units[i]}`;
}

/** Русское склонение: plural(3, 'файл', 'файла', 'файлов') → «файла». */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (b === 1 && a !== 11) return one;
  if (b >= 2 && b <= 4 && (a < 12 || a > 14)) return few;
  return many;
}
