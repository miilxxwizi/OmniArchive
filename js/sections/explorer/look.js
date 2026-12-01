/* OmniArchive · Проводник — общие помощники отображения: значки файлов, даты, подсветка поиска. */
import { esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { category, GROUPS, badgeOf } from './types.js';

/** Иконка раздела, к которому относится файл (для подразделов кода — иконка группы). */
export function glyphOf(catId) {
  const c = category(catId);
  return c.group ? GROUPS[c.group].icon : c.icon || 'file';
}

/** Значок файла: лист с загнутым углом, знак типа и расширение. */
export function fileIcon(e, cls = '') {
  return `<span class="ex-ficon${cls ? ' ' + cls : ''}" data-cat="${esc(e.cat)}" aria-hidden="true">` +
    '<svg class="ex-page" viewBox="0 0 40 50" preserveAspectRatio="none"><path d="M6 1.5h20.5L38.5 13.5v31a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4v-39a4 4 0 0 1 4-4z"/>' +
    '<path class="ex-fold" d="M26.5 1.5v8a4 4 0 0 0 4 4h8"/></svg>' +
    `<span class="ex-glyph">${icon(glyphOf(e.cat))}</span><span class="ex-badge">${esc(badgeOf(e.name))}</span></span>`;
}

const tf = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
const dfy = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const full = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** «сегодня, 14:32», «вчера, 09:10», «12 нояб.», «3 мар. 2025 г.». */
export function shortDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms), t0 = dayStart();
  if (ms >= t0) return `сегодня, ${tf.format(d)}`;
  if (ms >= t0 - 864e5) return `вчера, ${tf.format(d)}`;
  return d.getFullYear() === new Date().getFullYear() ? df.format(d) : dfy.format(d);
}

export const fullDate = (ms) => (ms ? full.format(new Date(ms)) : '—');

/** Группа для «Недавних»: Сегодня, Вчера, На этой неделе, В этом месяце, Раньше. */
export function dayGroup(ms) {
  const now = new Date(), t0 = dayStart(now);
  if (ms >= t0) return 'Сегодня';
  if (ms >= t0 - 864e5) return 'Вчера';
  const week0 = t0 - ((now.getDay() + 6) % 7) * 864e5;
  if (ms >= week0) return 'На этой неделе';
  if (ms >= new Date(now.getFullYear(), now.getMonth(), 1).getTime()) return 'В этом месяце';
  return 'Раньше';
}

export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
export const queryTerms = (q) => norm(q).split(/\s+/).filter(Boolean);

/** Имя с подсвеченными частями запроса. */
export function highlight(name, terms) {
  if (!terms.length) return esc(name);
  const n = norm(name);
  const marks = new Array(name.length).fill(false);
  for (const t of terms) {
    for (let i = n.indexOf(t); i >= 0; i = n.indexOf(t, i + 1)) for (let k = i; k < i + t.length; k++) marks[k] = true;
  }
  let out = '', open = false;
  for (let i = 0; i < name.length; i++) {
    if (marks[i] && !open) { out += '<mark>'; open = true; }
    if (!marks[i] && open) { out += '</mark>'; open = false; }
    out += esc(name[i]);
  }
  return out + (open ? '</mark>' : '');
}
