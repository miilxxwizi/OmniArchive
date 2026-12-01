/* OmniArchive · Планы и задачи — общие помощники отображения: приоритет, срок, подзадачи, вложения. */
import { esc } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { dueInfo } from './dates.js';
import { progress, prioLabel } from './model.js';
import { source } from './links.js';

/** Значок приоритета: три столбика, заполненные по уровню (0 — пустые). */
export function prioIcon(v, cls = '') {
  return `<svg class="i pl-prio${cls ? ' ' + cls : ''}" data-p="${Number(v) || 0}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">` +
    '<rect x="4.5" y="13.25" width="3.6" height="6.25" rx="1.1"/><rect x="10.2" y="9" width="3.6" height="10.5" rx="1.1"/>' +
    '<rect x="15.9" y="4.75" width="3.6" height="14.75" rx="1.1"/></svg>';
}
export const prioTip = (v) => `Приоритет: ${prioLabel(v).toLowerCase()}`;

/** Срок задачи: значок календаря и подпись; просроченный — цветом --late. */
export function dueChip(t, done, cls = 'pl-due') {
  const d = dueInfo(t.due, t.time, { done });
  if (!d) return '';
  return `<span class="${cls}" data-tone="${d.tone}" title="${esc(d.title)}">${icon('calendar')}<span>${esc(d.text)}</span></span>`;
}

/** Подзадачи: «2/5». */
export function subsChip(t) {
  const { n, d } = progress(t);
  if (!n) return '';
  return `<span class="pl-subs${d === n ? ' all' : ''}" title="Подзадачи: выполнено ${d} из ${n}">${icon('todo')}<span>${d}/${n}</span></span>`;
}

/** Вложения: значки (не больше max) — каждый открывает свой объект; остальные — «+N». */
export function linkChips(t, links, max = 4) {
  const list = t.links || [];
  if (!list.length) return '';
  const shown = list.slice(0, max).map((l, i) => {
    const r = links.resolve(l);
    const src = source(l.section);
    const tip = `${src ? src.title : ''}: ${r.title}${r.missing ? ' — удалено' : ''}`;
    return `<button type="button" class="pl-link${r.missing ? ' missing' : ''}" data-link="${i}" data-tip="${esc(tip)}" aria-label="Открыть: ${esc(r.title)}">${icon(r.icon || (src && src.icon) || 'file')}</button>`;
  }).join('');
  const more = list.length > max ? `<span class="pl-link-more" title="Ещё ${list.length - max}">+${list.length - max}</span>` : '';
  return `<span class="pl-links">${shown}${more}</span>`;
}
