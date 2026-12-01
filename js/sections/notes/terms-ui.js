/* OmniArchive · Заметки — вкладка «Термины»: весь словарь, поиск, правка и где термин встречается. */
import { esc, html, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { highlight, queryTerms } from '../explorer/look.js';
import { noteText, displayTitle } from './model.js';
import { termDialog } from './popups.js';

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

export function createTermsView(host, { terms, store, ai, toast, openNote, spaceName }) {
  host.innerHTML = `
    <div class="nt-terms">
      <header class="nt-head">
        <div class="nt-head-titles"><h2 class="nt-h">Термины</h2><span class="nt-sub"></span></div>
        <div class="nt-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-a="sort" aria-haspopup="menu">${icon('sortAsc')}<span class="nt-sort-label">По алфавиту</span></button>
          <button type="button" class="btn btn-primary btn-sm" data-a="new">${icon('plus')}Новый термин</button>
        </div>
      </header>
      <div class="nt-terms-body">
        <div class="nt-terms-list" role="listbox" aria-label="Термины"></div>
        <section class="nt-term-detail" aria-label="Термин"></section>
      </div>
    </div>`;
  const list = host.querySelector('.nt-terms-list');
  const detail = host.querySelector('.nt-term-detail');
  const sub = host.querySelector('.nt-sub');
  const sortLabel = host.querySelector('.nt-sort-label');
  const S = { query: '', id: null, sort: 'abc', usage: null, usageAt: -1 };
  let saveTimer = 0, storeTick = 0;
  store.on(() => { storeTick++; });

  /** Где встречаются термины: id термина → заметки. Считается один раз на изменение заметок. */
  function usage() {
    if (S.usage && S.usageAt === storeTick) return S.usage;
    const map = new Map();
    for (const n of store.all()) {
      const seen = new Set(terms.scan(noteText(n)).map((x) => x.id));
      for (const id of seen) { if (!map.has(id)) map.set(id, []); map.get(id).push(n); }
    }
    S.usage = map;
    S.usageAt = storeTick;
    return map;
  }

  function filtered() {
    const found = terms.search(S.query);
    if (S.query) return found;
    const by = S.sort === 'new' ? (a, b) => b.updated - a.updated : (a, b) => collator.compare(a.term, b.term);
    return [...found].sort(by);
  }

  function render() {
    const all = terms.all();
    const items = filtered();
    const use = usage();
    sub.textContent = S.query
      ? `${items.length} из ${all.length} по запросу «${S.query}»`
      : all.length ? `${all.length} ${plural(all.length, 'термин', 'термина', 'терминов')} в словаре` : 'Словарь пуст';
    sortLabel.textContent = S.sort === 'new' ? 'Недавние' : 'По алфавиту';
    if (!all.length) {
      list.innerHTML = `<div class="nt-empty-mini">${icon('book')}<b>Терминов пока нет</b><span>Выделите слово в заметке, нажмите правую кнопку мыши и выберите «Создать термин» — или добавьте его здесь. Термины подчёркиваются во всех заметках.</span></div>`;
      detail.innerHTML = '';
      return;
    }
    if (!items.length) {
      list.innerHTML = `<div class="nt-empty-mini">${icon('search')}<b>Ничего не нашлось</b><span>Поиск идёт по названиям, синонимам и значениям.</span></div>`;
    } else {
      const q = queryTerms(S.query);
      list.innerHTML = items.map((t) => {
        const n = (use.get(t.id) || []).length;
        return `<button type="button" class="nt-term-row${t.id === S.id ? ' on' : ''}" role="option" aria-selected="${t.id === S.id}" data-id="${esc(t.id)}">` +
          `<span class="nt-term-name">${highlight(t.term, q)}</span>` +
          `<span class="nt-term-meaning">${t.meaning ? highlight(t.meaning.slice(0, 160), q) : '<i>Значение не задано</i>'}</span>` +
          `<span class="nt-term-count">${n ? `${n} ${plural(n, 'заметка', 'заметки', 'заметок')}` : 'не встречается'}</span></button>`;
      }).join('');
    }
    // выбранный термин не попал в результаты поиска — показываем первый найденный
    if (!S.id || !terms.get(S.id) || (items.length && !items.some((t) => t.id === S.id))) S.id = items[0] ? items[0].id : null;
    if (!items.length && S.query) S.id = null;
    renderDetail();
    const on = list.querySelector('.on') || list.querySelector(`[data-id="${CSS.escape(S.id || '')}"]`);
    if (on) { on.classList.add('on'); on.setAttribute('aria-selected', 'true'); }
  }

  function renderDetail() {
    const t = S.id && terms.get(S.id);
    if (!t) { detail.innerHTML = ''; return; }
    if (detail.dataset.id === t.id && detail.contains(document.activeElement)) { renderUsage(t); return; }
    detail.dataset.id = t.id;
    detail.innerHTML = `
      <div class="nt-td">
        <label class="nb-field"><span>Термин</span><input class="nb-input nt-td-term" maxlength="120" spellcheck="false"></label>
        <label class="nb-field"><span>Значение</span><textarea class="nb-input nt-td-meaning" rows="5" maxlength="4000" placeholder="Что означает этот термин"></textarea></label>
        <label class="nb-field"><span>Другие формы и синонимы <em>через запятую</em></span><input class="nb-input nt-td-aliases" maxlength="400" spellcheck="false"></label>
        <div class="nt-td-actions">
          ${ai.ready ? `<button type="button" class="btn btn-quiet btn-sm" data-a="suggest">${icon('spark')}Предложить значение</button>` : ''}
          <span class="nb-foot-gap"></span>
          <button type="button" class="btn btn-quiet btn-sm" data-a="delete">${icon('trash')}Удалить</button>
        </div>
        <div class="nt-td-usage"></div>
      </div>`;
    detail.querySelector('.nt-td-term').value = t.term;
    detail.querySelector('.nt-td-meaning').value = t.meaning || '';
    detail.querySelector('.nt-td-aliases').value = (t.aliases || []).join(', ');
    renderUsage(t);
  }

  function renderUsage(t) {
    const box = detail.querySelector('.nt-td-usage');
    if (!box) return;
    const notes = (usage().get(t.id) || []).slice(0, 30);
    box.innerHTML = `<div class="nt-td-h">Встречается в заметках</div>` + (notes.length
      ? notes.map((n) => `<button type="button" class="nt-td-note" data-note="${esc(n.id)}">${icon('notes')}<span></span>${n.space ? `<em>${esc(spaceName(n.space))}</em>` : ''}</button>`).join('')
      : '<p class="nt-td-none">Пока нигде. Как только слово появится в тексте, оно подчеркнётся пунктиром.</p>');
    box.querySelectorAll('.nt-td-note span').forEach((s, i) => { s.textContent = displayTitle(notes[i]); });
  }

  function saveDetail() {
    const t = S.id && terms.get(S.id);
    if (!t) return;
    const term = detail.querySelector('.nt-td-term').value.trim();
    const meaning = detail.querySelector('.nt-td-meaning').value;
    const aliases = detail.querySelector('.nt-td-aliases').value;
    if (!term) return;
    const twin = terms.find(term);
    if (twin && twin.id !== t.id) { toast(`Термин «${twin.term}» уже есть в словаре`); return; }
    terms.update(t.id, { term, meaning, aliases });
  }

  detail.addEventListener('input', () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveDetail, 450); });
  detail.addEventListener('focusout', () => { clearTimeout(saveTimer); saveDetail(); });
  detail.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a], [data-note]');
    if (!b) return;
    const t = S.id && terms.get(S.id);
    if (b.dataset.note) { openNote(b.dataset.note); return; }
    if (!t) return;
    if (b.dataset.a === 'delete') {
      const gone = terms.remove(t.id);
      S.id = null;
      toast(`Термин «${gone.term}» удалён`, { action: 'Вернуть', timeout: 8000, onAction: () => { terms.restore(gone); S.id = gone.id; } });
    }
    if (b.dataset.a === 'suggest') {
      b.disabled = true;
      b.innerHTML = '<span class="spinner"></span>Модель думает…';
      const m = await ai.meaning(t.term);
      b.disabled = false;
      b.innerHTML = `${icon('spark')}Предложить значение`;
      if (m) { detail.querySelector('.nt-td-meaning').value = m; saveDetail(); }
      else toast('Модель не ответила — впишите значение сами');
    }
  });

  list.addEventListener('click', (e) => {
    const r = e.target.closest('[data-id]');
    if (!r) return;
    saveDetail();
    S.id = r.dataset.id;
    list.querySelectorAll('.nt-term-row').forEach((x) => { const on = x === r; x.classList.toggle('on', on); x.setAttribute('aria-selected', String(on)); });
    renderDetail();
  });
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = [...list.querySelectorAll('.nt-term-row')];
    const i = rows.indexOf(document.activeElement);
    const n = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { e.preventDefault(); n.focus(); n.click(); }
  });

  host.querySelector('[data-a="new"]').addEventListener('click', async () => {
    const t = await termDialog({ text: S.query, terms, ai });
    if (t) { S.id = t.id; S.query = ''; render(); toast(`Термин «${t.term}» добавлен в словарь`); }
  });
  host.querySelector('[data-a="sort"]').addEventListener('click', () => {
    S.sort = S.sort === 'abc' ? 'new' : 'abc';
    render();
  });

  terms.on(() => { if (host.isConnected) render(); });

  return {
    render,
    setQuery(q) { S.query = q; render(); },
    select(id) { S.id = id; render(); const r = list.querySelector('.on'); if (r) r.scrollIntoView({ block: 'nearest' }); },
    get count() { return filtered().length; },
  };
}
