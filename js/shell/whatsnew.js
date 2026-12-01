/* OmniArchive — окно «Что нового»: обновления программы по версиям (changelog.js).
 * После обновления (версия сменилась с прошлого запуска) — уведомление с кнопкой «Что нового».
 */
import { esc, html, prefs } from '../core/util.js';
import { openDialog, toast } from './ui.js';
import { RELEASES, VERSION } from './changelog.js';

const SEEN = 'app.version';
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function dateText(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : '';
}
/** Пункт списка: текст экранируется, **…** — жирным. */
const item = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');

export function openWhatsNew() {
  const body = html(`<div class="wn">${RELEASES.map((r, i) => `
    <section class="wn-release">
      <div class="wn-head">
        <span class="wn-version">Версия ${esc(r.version)}</span>
        ${i === 0 ? '<span class="pill">Установлена</span>' : ''}
        <span class="wn-date">${esc(r.title ? `${r.title} · ` : '')}${dateText(r.date)}</span>
      </div>
      ${r.groups.map((g) => `<h3 class="wn-group">${esc(g.name)}</h3><ul class="wn-list">${g.items.map((s) => `<li>${item(s)}</li>`).join('')}</ul>`).join('')}
    </section>`).join('')}</div>`);
  openDialog({ title: 'Что нового', subtitle: `OmniArchive ${VERSION}`, body, width: 720, className: 'modal-whatsnew' });
}

/** Запуск: версия сменилась — подсказать, что нового (при самом первом запуске — молча). */
export function noteVersion() {
  const seen = prefs.get(SEEN, null);
  prefs.set(SEEN, VERSION);
  if (seen && seen !== VERSION) {
    toast(`OmniArchive обновлён до версии ${VERSION}`, { action: 'Что нового', onAction: openWhatsNew, timeout: 12000 });
  }
}

