/* OmniArchive · Проводник — панель сведений справа и блок «Кратко о файле» (окно просмотра — viewer.js). */
import { esc, html, formatBytes, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { typeLabel, category, GROUPS, canThumb, canPlay, isTextual } from './types.js';
import { fileIcon, fullDate } from './look.js';

const nf = new Intl.NumberFormat('ru-RU');
const SOURCES = { drop: 'перетаскиванием', ai: 'через ИИ-панель', picker: 'кнопкой «Добавить файлы»', folder: 'положен в папку хранилища вручную' };

/** Как показать файл: 'image' | 'video' | 'audio' | 'pdf' | 'text' | null. */
export function previewKind(e) {
  if (canThumb(e.name)) return 'image';
  const p = canPlay(e.name);
  if (p) return p;
  if (e.ext === 'pdf') return 'pdf';
  if (isTextual(e.name)) return 'text';
  return null;
}

/** Путь раздела: «Код › JavaScript». */
export function placePath(catId) {
  const c = category(catId);
  return c.group ? `${GROUPS[c.group].title} › ${c.title}` : c.title;
}

/** Разметка блока «Кратко о файле» по результату brief.analyze. */
export function briefHtml(b) {
  const block = (label, inner) => `<div class="ex-brief-block"><div class="ex-brief-label">${esc(label)}</div>${inner}</div>`;
  const parts = [`<p class="ex-brief-lead">${esc(b.lead)}</p>`];
  if (b.points && b.points.length) {
    const label = b.points.length === 1 && b.outline && b.outline.mono ? 'Описание в файле' : 'Главное';
    parts.push(block(label, `<ul class="ex-brief-points">${b.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`));
  }
  if (b.outline && b.outline.items && b.outline.items.length) {
    parts.push(block(b.outline.title, `<ol class="ex-brief-outline${b.outline.mono ? ' mono' : ''}">${b.outline.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`));
  }
  if (b.tags && b.tags.items && b.tags.items.length) {
    parts.push(block(b.tags.title, `<div class="ex-chips${b.tags.mono ? ' mono' : ''}">${b.tags.items.map((x) => `<span class="ex-chip">${esc(x)}</span>`).join('')}</div>`));
  }
  if (b.facts && b.facts.length) {
    parts.push(`<dl class="ex-facts">${b.facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`);
  }
  if (b.warn) parts.push(`<p class="ex-brief-warn">${icon('info')}<span>${esc(b.warn)}</span></p>`);
  return parts.join('');
}

export const BRIEF_HEAD =
  `<div class="ex-brief-head"><span class="ex-brief-title">${icon('spark')}Кратко о файле</span>` +
  '<span class="pill" data-tip="Разобрано без ИИ, прямо на этом компьютере — файл никуда не отправляется">Локально</span></div>';

function previewHtml(store, e, kind, big = false) {
  const url = kind ? store.url(e) : '';
  if (kind === 'image') return `<img src="${esc(url)}" alt="" draggable="false">`;
  if (kind === 'video') return `<video src="${esc(url)}" controls preload="metadata"></video>`;
  if (kind === 'audio') return `${fileIcon(e, 'lg')}<audio src="${esc(url)}" controls preload="metadata"></audio>`;
  if (kind === 'pdf' && big) return `<iframe src="${esc(url)}" title="${esc(e.name)}"></iframe>`;
  if (kind === 'text') return '<pre class="ex-code"><span class="ex-code-wait">Загружаем…</span></pre>';
  return fileIcon(e, 'lg');
}

async function fillText(store, e, pre, { limit = 16 << 10, lines = 80 } = {}) {
  try {
    const buf = new Uint8Array(await store.read(e, 0, Math.min(e.size, limit)));
    let t;
    try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true }); }
    catch (err) { t = new TextDecoder('windows-1251').decode(buf); }
    const all = t.replace(/\r\n?/g, '\n').split('\n');
    const shown = all.slice(0, lines);
    const more = all.length > lines || e.size > limit;
    if (!pre.isConnected) return;
    pre.innerHTML = shown.map((l) => `<span class="ex-line">${esc(l) || ' '}</span>`).join('') +
      (more ? `<span class="ex-code-more">…показано начало файла</span>` : '');
  } catch (err) {
    if (pre.isConnected) pre.innerHTML = '<span class="ex-code-wait">Не удалось прочитать файл</span>';
  }
}

/** Панель сведений. deps: { store, svc, ctx, menu(anchor, ids), viewer(id) }. */
export function createDetails(host, deps) {
  const { store, svc } = deps;
  let seq = 0, current = [];

  host.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-cmd]');
    if (b) {
      const ids = current;
      const cmd = b.dataset.cmd;
      if (cmd === 'open') svc.open(ids);
      else if (cmd === 'view') deps.viewer(ids[0], ids);
      else if (cmd === 'fav') svc.favorite(ids, !ids.every((id) => (store.get(id) || {}).favorite));
      else if (cmd === 'reveal') svc.reveal(ids[0]);
      else if (cmd === 'remove') svc.remove(ids);
      else if (cmd === 'more') deps.menu(b, ids);
      return;
    }
    const say = ev.target.closest('[data-say]');
    if (say) deps.ctx.composer.insertText(say.dataset.say);
  });

  function single(e) {
    const kind = previewKind(e);
    const c = category(e.cat);
    host.innerHTML = `<div class="ex-d-scroll">
      <div class="ex-d-preview" data-kind="${kind || 'icon'}">${previewHtml(store, e, kind)}</div>
      <div class="ex-d-head">
        <h3 class="ex-d-name" title="${esc(e.name)}">${esc(e.name)}</h3>
        <div class="ex-d-type">${esc(typeLabel(e.name))} · ${formatBytes(e.size)}</div>
      </div>
      <div class="ex-d-actions">
        <button type="button" class="btn btn-primary btn-sm" data-cmd="view" data-tip="Прямо в OmniArchive" data-kbd="Enter">${icon('eye')}Открыть</button>
        <button type="button" class="icon-btn" data-cmd="open" data-tip="${store.native ? 'Открыть в программе' : 'Открыть во вкладке'}" data-kbd="${store.native ? 'Shift+Enter' : ''}" aria-label="Открыть в программе">${icon('external')}</button>
        <button type="button" class="icon-btn${e.favorite ? ' on' : ''}" data-cmd="fav" aria-pressed="${e.favorite}"
          data-tip="${e.favorite ? 'Убрать из избранного' : 'В избранное'}" aria-label="${e.favorite ? 'Убрать из избранного' : 'В избранное'}">${icon(e.favorite ? 'starFill' : 'star')}</button>
        ${store.native ? `<button type="button" class="icon-btn" data-cmd="reveal" data-tip="Показать в папке" aria-label="Показать в папке">${icon('folder')}</button>` : ''}
        <button type="button" class="icon-btn" data-cmd="more" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>
      </div>
      <section class="ex-brief" data-state="loading">${BRIEF_HEAD}<div class="ex-brief-wait"><span class="spinner"></span>Разбираем содержимое…</div></section>
      <section class="ex-d-props">
        <h4 class="ex-d-label">Свойства</h4>
        <dl class="ex-facts">
          <dt>Тип</dt><dd>${esc(typeLabel(e.name))}</dd>
          <dt>Раздел</dt><dd>${esc(placePath(c.id))}</dd>
          <dt>Размер</dt><dd>${formatBytes(e.size)}${e.size >= 1024 ? ` <span class="ex-dim">(${nf.format(e.size)} байт)</span>` : ''}</dd>
          <dt>Добавлен</dt><dd>${fullDate(e.added)}</dd>
          <dt>Изменён</dt><dd>${fullDate(e.modified)}</dd>
          <dt>Открывали</dt><dd>${e.opened ? fullDate(e.opened) : 'ещё не открывали'}</dd>
          <dt>Как добавлен</dt><dd>${esc(SOURCES[e.source] || '—')}</dd>
          ${store.native && store.dir ? `<dt>Где лежит</dt><dd class="ex-path" title="${esc(store.dir)}">${esc(store.dir)}</dd>` : ''}
        </dl>
      </section>
    </div>`;
    const pre = host.querySelector('.ex-code');
    if (pre) fillText(store, e, pre);
    const my = ++seq;
    const sec = host.querySelector('.ex-brief');
    svc.brief(e).then((b) => {
      if (my !== seq || !sec.isConnected) return;
      sec.dataset.state = 'ready';
      sec.innerHTML = BRIEF_HEAD + briefHtml(b);
    }).catch(() => {
      if (my !== seq || !sec.isConnected) return;
      sec.dataset.state = 'error';
      sec.innerHTML = BRIEF_HEAD + '<p class="ex-brief-lead">Не удалось разобрать содержимое файла.</p>';
    });
  }

  function multi(list) {
    seq++;
    const total = list.reduce((a, e) => a + e.size, 0);
    const by = new Map();
    for (const e of list) by.set(placePath(e.cat), (by.get(placePath(e.cat)) || 0) + 1);
    const allFav = list.every((e) => e.favorite);
    host.innerHTML = `<div class="ex-d-scroll">
      <div class="ex-d-preview ex-d-stack" data-kind="stack">${list.slice(0, 3).map((e) => fileIcon(e, 'lg')).join('')}</div>
      <div class="ex-d-head">
        <h3 class="ex-d-name">Выбрано ${list.length} ${plural(list.length, 'файл', 'файла', 'файлов')}</h3>
        <div class="ex-d-type">Всего ${formatBytes(total)}</div>
      </div>
      <div class="ex-d-actions">
        <button type="button" class="btn btn-primary btn-sm" data-cmd="view" data-tip="По очереди, стрелками ← →">${icon('eye')}Открыть</button>
        <button type="button" class="icon-btn" data-cmd="open" data-tip="${store.native ? 'Открыть в программе' : 'Открыть во вкладках'}" aria-label="Открыть в программе">${icon('external')}</button>
        <button type="button" class="icon-btn${allFav ? ' on' : ''}" data-cmd="fav" data-tip="${allFav ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${icon(allFav ? 'starFill' : 'star')}</button>
        <button type="button" class="icon-btn" data-cmd="remove" data-tip="Удалить" data-kbd="Delete" aria-label="Удалить">${icon('trash')}</button>
        <button type="button" class="icon-btn" data-cmd="more" data-tip="Ещё" aria-label="Ещё" aria-haspopup="menu">${icon('more')}</button>
      </div>
      <section class="ex-d-props">
        <h4 class="ex-d-label">По разделам</h4>
        <dl class="ex-facts">${[...by].map(([k, n]) => `<dt>${esc(k)}</dt><dd>${n}</dd>`).join('')}</dl>
      </section>
      <section class="ex-d-props">
        <h4 class="ex-d-label">Файлы</h4>
        <ul class="ex-d-names">${list.slice(0, 14).map((e) => `<li title="${esc(e.name)}">${esc(e.name)}</li>`).join('')}${list.length > 14 ? `<li class="ex-dim">и ещё ${list.length - 14}</li>` : ''}</ul>
      </section>
    </div>`;
  }

  function none(info) {
    seq++;
    host.innerHTML = `<div class="ex-d-scroll ex-d-none">
      <div class="ex-d-placeicon">${icon(info.icon)}</div>
      <h3 class="ex-d-name">${esc(info.title)}</h3>
      <p class="ex-d-type">${esc(info.meta)}</p>
      <p class="ex-d-hint">Выберите файл, чтобы увидеть просмотр, свойства и краткое описание содержимого.</p>
      <div class="ex-d-label">Спросите в ИИ-панели</div>
      <div class="ex-says">
        <button type="button" class="ex-say" data-say="Найди мне последний файл с кодом">${icon('search')}<span>Найди мне последний файл с кодом</span></button>
        <button type="button" class="ex-say" data-say="Кратко объясни, что внутри этого файла">${icon('spark')}<span>Кратко объясни, что внутри этого файла</span></button>
        <button type="button" class="ex-say" data-say="Сохрани это в проводник">${icon('upload')}<span>Прикрепите файлы и напишите: «Сохрани это в проводник»</span></button>
      </div>
    </div>`;
  }

  return {
    /** ids — выделенные файлы; info — сведения о текущем разделе для пустого выделения. */
    render(ids, info) {
      const list = ids.map((id) => store.get(id)).filter(Boolean);
      const key = list.map((e) => `${e.id}:${e.name}:${e.size}:${e.modified}:${e.favorite}:${e.opened}`).join('|') || `none:${info.title}:${info.meta}`;
      if (key === host.dataset.key) return;
      host.dataset.key = key;
      current = list.map((e) => e.id);
      if (list.length === 1) single(list[0]);
      else if (list.length > 1) multi(list);
      else none(info);
    },
    /** Прокрутить к блоку «Кратко о файле» и подсветить его. */
    focusBrief() {
      const sec = host.querySelector('.ex-brief');
      if (!sec) return;
      sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      sec.classList.remove('flash');
      void sec.offsetWidth;
      sec.classList.add('flash');
    },
  };
}
