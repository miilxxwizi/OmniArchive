/* OmniArchive · Планы и задачи — вложения задач: файлы Проводника, заметки, материалы Архива и чаты.
 *
 * Разделы публикуют свои объекты через ctx.share (см. docs/DEVELOPMENT.md), задача хранит ссылку
 * { section, id, title, sub, icon, at }: название запоминается, чтобы его было видно, пока раздел
 * читает своё хранилище, и после удаления объекта. Открывается вложение в своём разделе в один клик.
 * Здесь же — выбор вложения по словам команды («файл стилей», «заметку про релиз», «последний чат»)
 * и окно «Прикрепить к задаче» (вкладки разделов, поиск, выбор нескольких объектов).
 */
import { esc, html } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog } from '../../shell/ui.js';
import { category } from '../explorer/types.js';
import { shortDate } from '../explorer/look.js';
import { norm, queryWords, matchWords } from './model.js';

export const SOURCES = [
  { id: 'explorer', title: 'Проводник', icon: 'folder', one: 'файл', empty: 'В Проводнике пока нет файлов — добавьте их кнопкой «С компьютера…»' },
  { id: 'notes', title: 'Заметки', icon: 'notes', one: 'заметка', empty: 'Заметок пока нет' },
  { id: 'archive', title: 'Архив', icon: 'archive', one: 'материал', empty: 'В Архиве пока пусто' },
  { id: 'chats', title: 'Чаты', icon: 'chat', one: 'чат', empty: 'Сохранённых чатов пока нет' },
];
export const source = (id) => SOURCES.find((s) => s.id === id) || null;
const keyOf = (section, id) => `${section}:${id}`;

// названия файлов чаще латиницей: «меню» ищем и как menu/nav
const HINTS = [
  ['меню', ['menu', 'nav']], ['навигац', ['nav', 'menu']], ['главн', ['main', 'index', 'home']], ['стил', ['style', 'css', 'theme']],
  ['шапк', ['header']], ['подвал', ['footer']], ['кнопк', ['button', 'btn']], ['форм', ['form']], ['страниц', ['page']],
  ['сайт', ['site', 'web']], ['лендинг', ['landing']], ['бэкенд', ['backend', 'server', 'api']], ['бекенд', ['backend', 'server', 'api']],
  ['сервер', ['server', 'api']], ['фронтенд', ['frontend', 'client']], ['отчет', ['report']], ['договор', ['contract']],
  ['презентац', ['presentation', 'slides', 'deck']], ['макет', ['layout', 'mockup', 'design']], ['дизайн', ['design']],
  ['логотип', ['logo']], ['иконк', ['icon']], ['баз', ['db', 'database', 'schema']], ['тест', ['test', 'spec']],
  ['настройк', ['config', 'settings']], ['конфиг', ['config']], ['скрипт', ['script']], ['резюме', ['resume', 'cv']],
  ['счет', ['invoice', 'bill']], ['бюджет', ['budget']], ['релиз', ['release', 'changelog']], ['документац', ['docs', 'readme']],
];
const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const translit = (w) => [...w].map((c) => (c in TR ? TR[c] : c)).join('');

/** Насколько имя файла подходит к задаче: слова названия, их латинские написания и подсказки. */
function nameScore(name, words) {
  const n = norm(name);
  let s = 0;
  for (const w of words) {
    if (w.length < 3) continue;
    if (n.includes(w)) s += 2;
    else if (/[а-я]/.test(w) && n.includes(translit(w))) s += 2;
    for (const [stem, en] of HINTS) if (w.startsWith(stem) && en.some((e) => n.includes(e))) { s += 1.5; break; }
  }
  return s;
}

export function createLinks(ctx) {
  const provider = (sec) => (ctx.shared ? ctx.shared(sec) : null);
  const listeners = new Set();
  const hooked = new Set();
  const emit = (sec) => { for (const fn of [...listeners]) { try { fn(sec); } catch (e) { console.error(e); } } };
  function hook(sec) {
    const p = provider(sec);
    if (!p || hooked.has(sec) || typeof p.on !== 'function') return;
    hooked.add(sec);
    p.on(() => emit(sec));
  }
  for (const s of SOURCES) hook(s.id);
  ctx.on('shared', (sec) => { if (source(sec)) { hook(sec); emit(sec); } });

  const api = {
    sources: SOURCES,
    provider,
    /** Подписка на изменения объектов разделов (названия, удаление): fn(id раздела). */
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Ссылка на объект раздела для задачи. */
    ref(section, obj) {
      return { section, id: obj.id, title: obj.title || 'Без названия', sub: obj.sub || '', icon: obj.icon || (source(section) || {}).icon || 'file', at: Date.now() };
    },

    /** Состояние ссылки: живой объект (название могло измениться), «ещё загружается» или удалён. */
    resolve(link) {
      const p = provider(link.section);
      if (!p) return { ...link, pending: true };
      const live = p.get(link.id);
      if (live) return { ...link, title: live.title, sub: live.sub || link.sub, icon: live.icon || link.icon, live };
      if (!p.loaded) return { ...link, pending: true };
      return { ...link, missing: true };
    },

    /** Открыть вложение в его разделе. → false, если объекта больше нет. */
    open(link) {
      const r = api.resolve(link);
      const src = source(link.section);
      if (r.missing) {
        ctx.toast(`${src ? cap(src.one) : 'Объект'} «${link.title}» удалён из раздела «${src ? src.title : link.section}»`);
        return false;
      }
      const p = provider(link.section);
      if (!p) { ctx.toast(`Раздел «${src ? src.title : link.section}» ещё запускается — попробуйте через секунду`); return false; }
      p.open(link.id);
      return true;
    },
    /** Файл можно открыть программой по умолчанию. */
    canRun: (link) => link.section === 'explorer' && !!(provider('explorer') || {}).run,
    run(link) {
      const p = provider('explorer');
      if (p && p.run && p.get(link.id)) p.run(link.id);
      else api.open(link);
    },

    /** Сохранить файлы в Проводник → { refs, failed: [{ name, error }] }. */
    async save(files) {
      const p = provider('explorer');
      if (!p || !p.save) return { refs: [], failed: files.map((f) => ({ name: f.name, error: 'Проводник недоступен' })) };
      const r = await p.save(files, { source: 'planner' });
      return { refs: r.items.map((it) => api.ref('explorer', it)), failed: r.failed || [] };
    },

    /**
     * Объект по пункту команды (intents.parseAttach): { section, phrase, query, latest, cats, terms, kind }.
     * title — название задачи (по нему выбирается подходящий файл). → { item } | { ask: true } | { reason }.
     */
    find(spec, { title = '' } = {}) {
      const p = provider(spec.section);
      const src = source(spec.section);
      if (!p) return { reason: `раздел «${src ? src.title : spec.section}» ещё запускается` };
      let items = p.items();
      if (!items.length) return { reason: src.empty.replace(/ — .*$/, '').toLowerCase() };
      if (spec.section === 'explorer') {
        const cats = spec.cats || [], terms = spec.terms || [];
        // часть имени — как написана или латиницей («отчет» → otchet-noyabr.txt)
        const has = (name, t) => norm(name).includes(t) || (/[а-я]/.test(t) && norm(name).includes(translit(t)));
        let list = items.filter((it) => (!cats.length || cats.includes(it.kind)) && terms.every((t) => has(it.title, t)));
        if (!list.length) {
          const what = cats.length === 1 ? category(cats[0]).gen : terms.length ? `файлов с «${terms.join(' ')}» в названии` : 'таких файлов';
          return { reason: `в Проводнике нет ${what}` };
        }
        if (spec.latest || list.length === 1) return { item: list[0] };
        if (!cats.length && !terms.length) return { ask: true };
        const words = queryWords(title);
        list = list.map((it, i) => ({ it, s: nameScore(it.title, words), i })).sort((a, b) => b.s - a.s || a.i - b.i);
        return { item: list[0].it };
      }
      if (spec.kind) {
        const k = items.filter((it) => it.kind === spec.kind);
        if (k.length) items = k;
      }
      const words = queryWords(spec.query || '');
      if (words.length) {
        const hits = items.map((it, i) => {
          const t = norm(it.title);
          const inTitle = words.filter((w) => t.includes(w)).length;
          return { it, inTitle, all: matchWords(`${it.title}\n${it.text || ''}`, words), i };
        }).filter((x) => x.all || x.inTitle).sort((a, b) => (b.all - a.all) || (b.inTitle - a.inTitle) || (a.i - b.i));
        if (!hits.length) return { reason: `${src.title === 'Чаты' ? 'в Чатах' : `в разделе «${src.title}»`} не нашлось «${spec.query}»` };
        return { item: hits[0].it };
      }
      if (spec.latest || items.length === 1) return { item: items[0] };
      return { ask: true };
    },

    /** Окно «Прикрепить к задаче» → Promise<ссылки> (пустой список — передумали). */
    pick: (opts) => pickDialog(api, opts),
  };
  return api;
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ───────── окно выбора ─────────
function pickDialog(links, { title = '', tab = '', have = [] } = {}) {
  return new Promise((resolve) => {
    const taken = new Set(have.map((l) => keyOf(l.section, l.id)));
    const chosen = new Map();             // ключ → ссылка
    const cache = new Map();              // раздел → объекты
    const avail = SOURCES.filter((s) => links.provider(s.id));
    let cur = (avail.find((s) => s.id === tab) || avail[0] || SOURCES[0]).id;
    let result = [];

    const body = html(`<div class="pk">
      <div class="pk-tabs" role="tablist">${SOURCES.map((s) => `<button type="button" class="pk-tab" role="tab" data-tab="${s.id}">${icon(s.icon)}<span>${esc(s.title)}</span><i class="pk-n"></i></button>`).join('')}</div>
      <label class="pk-search">${icon('search')}<input type="search" placeholder="Поиск" spellcheck="false" aria-label="Поиск"></label>
      <div class="pk-list" role="listbox" aria-multiselectable="true"></div>
    </div>`);
    const foot = html(`<div>
      <button type="button" class="btn btn-quiet pk-pc" data-a="pc">${icon('upload')}С компьютера…</button>
      <span class="pk-sp"></span>
      <button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button>
      <button type="button" class="btn btn-primary" data-a="ok" disabled>Прикрепить</button></div>`);
    const pickInput = html('<input type="file" multiple hidden>');
    foot.appendChild(pickInput);
    const off = [];                       // отписки от изменений в разделах
    const dlg = openDialog({
      title: 'Прикрепить к задаче', subtitle: title ? `«${title}» — файлы, заметки, материалы и чаты откроются из задачи в один клик` : '',
      body, footer: foot, width: 660, className: 'planner-dlg',
      onClose: () => { off.forEach((f) => { try { f(); } catch (e) { /* уже отписаны */ } }); resolve(result); },
    });
    const list = body.querySelector('.pk-list');
    const search = body.querySelector('.pk-search input');
    const okBtn = foot.querySelector('[data-a="ok"]');

    const itemsOf = (sec) => {
      if (!cache.has(sec)) { const p = links.provider(sec); cache.set(sec, p ? p.items() : null); }
      return cache.get(sec);
    };
    function renderTabs() {
      for (const b of body.querySelectorAll('.pk-tab')) {
        const s = b.dataset.tab;
        const on = s === cur;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
        const n = [...chosen.values()].filter((l) => l.section === s).length;
        b.querySelector('.pk-n').textContent = n ? String(n) : '';
        b.disabled = !links.provider(s);
      }
    }
    function render() {
      renderTabs();
      const src = source(cur);
      const all = itemsOf(cur);
      if (!all) { list.innerHTML = `<p class="pk-empty">Раздел «${esc(src.title)}» ещё запускается…</p>`; return; }
      const words = queryWords(search.value);
      const shown = all.filter((it) => matchWords(`${it.title}\n${it.sub || ''}\n${it.text || ''}`, words)).slice(0, 300);
      if (!all.length) { list.innerHTML = `<p class="pk-empty">${esc(src.empty)}</p>`; return; }
      if (!shown.length) { list.innerHTML = `<p class="pk-empty">Ничего не нашлось по «${esc(search.value.trim())}»</p>`; return; }
      list.innerHTML = shown.map((it) => {
        const k = keyOf(cur, it.id);
        const was = taken.has(k), on = chosen.has(k);
        return `<button type="button" class="pk-row${on ? ' on' : ''}" role="option" aria-selected="${on || was}" data-id="${esc(it.id)}"${was ? ' disabled' : ''}>` +
          `<span class="pk-box">${icon('check')}</span><span class="pk-icon">${icon(it.icon || src.icon)}</span>` +
          `<span class="pk-text"><b>${esc(it.title)}</b><span>${esc(it.sub || '')}</span></span>` +
          `<span class="pk-date">${was ? 'уже прикреплено' : esc(it.at ? shortDate(it.at) : '')}</span></button>`;
      }).join('');
    }
    function update() {
      okBtn.disabled = !chosen.size;
      okBtn.textContent = chosen.size > 1 ? `Прикрепить (${chosen.size})` : 'Прикрепить';
      renderTabs();
    }
    function finish(extra = []) {
      result = [...chosen.values(), ...extra];
      dlg.close();
    }

    body.querySelector('.pk-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b || b.disabled) return;
      cur = b.dataset.tab;
      render();
      search.focus();
    });
    search.addEventListener('input', render);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); const f = list.querySelector('.pk-row:not(:disabled)'); if (f) f.focus(); }
      if (e.key === 'Enter') { e.preventDefault(); const f = list.querySelector('.pk-row:not(:disabled)'); if (f) { f.click(); if (e.ctrlKey || chosen.size === 1) finish(); } }
    });
    list.addEventListener('click', (e) => {
      const row = e.target.closest('.pk-row');
      if (!row || row.disabled) return;
      const it = (itemsOf(cur) || []).find((x) => String(x.id) === row.dataset.id);
      if (!it) return;
      const k = keyOf(cur, it.id);
      if (chosen.has(k)) chosen.delete(k); else chosen.set(k, links.ref(cur, it));
      row.classList.toggle('on', chosen.has(k));
      row.setAttribute('aria-selected', String(chosen.has(k)));
      update();
    });
    list.addEventListener('dblclick', (e) => { if (e.target.closest('.pk-row:not(:disabled)') && chosen.size) finish(); });
    list.addEventListener('keydown', (e) => {
      const rows = [...list.querySelectorAll('.pk-row:not(:disabled)')];
      const i = rows.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = rows[e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : i - 1];
        if (n) n.focus(); else search.focus();
      } else if (e.key === 'Enter' && e.ctrlKey && chosen.size) { e.preventDefault(); finish(); }
    });
    foot.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'ok') finish();
      else if (a.dataset.a === 'cancel') dlg.close();
      else if (a.dataset.a === 'pc') pickInput.click();
    });
    pickInput.addEventListener('change', async () => {
      const files = [...pickInput.files];
      pickInput.value = '';
      if (!files.length) return;
      const btn = foot.querySelector('[data-a="pc"]');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>Сохраняю в Проводник…';
      const r = await links.save(files);
      if (r.failed.length) ctxToast(r.failed);
      finish(r.refs.filter((l) => !taken.has(keyOf(l.section, l.id))));
    });
    function ctxToast(failed) {
      list.insertAdjacentHTML('afterbegin', `<p class="pk-empty">Не удалось сохранить «${esc(failed[0].name)}»: ${esc(failed[0].error)}</p>`);
    }

    // объекты раздела изменились (например, он дочитал хранилище) — перерисуем
    for (const s of SOURCES) {
      const p = links.provider(s.id);
      if (p && typeof p.on === 'function') off.push(p.on(() => { cache.delete(s.id); if (s.id === cur && body.isConnected) render(); }));
    }

    render();
    update();
    setTimeout(() => search.focus(), 30);
  });
}
