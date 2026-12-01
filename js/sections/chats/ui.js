/* OmniArchive · Чаты с ИИ — окно раздела.
 *
 * Главная область — выбранный чат (или запись «Истории», или каталог плагинов). Справа — «Новый
 * чат», вкладки «Плагины» и «История» и список сохранённых чатов; «История» открывается отдельной
 * панелью поверх списка. В верхней строке — временный чат, меню текущего чата (закрепить,
 * переименовать, удалить) и кнопка списка. Сообщения пишутся в ИИ-панели внизу.
 */
import { esc, html, prefs, formatBytes } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openMenu, openDialog, confirmDialog, hasOverlay } from '../../shell/ui.js';
import { SECTIONS } from '../../shell/sections.js';
import { renderMarkdown } from './markdown.js';
import { PLUGINS, KINDS, matches } from './plugins.js';
import { newChat, chatTitle, groupChats, splitThink, answerOf, timeLabel, isHtmlCode, fileName, htmlTitle } from './model.js';

const SUGGEST = [
  { icon: 'book', title: 'Объясни простыми словами', sub: 'как работает что угодно', text: 'Объясни простыми словами, как работает ' },
  { icon: 'tasks', title: 'Составь план', sub: 'по шагам, с приоритетами', text: 'Составь пошаговый план: ' },
  { icon: 'pencil', title: 'Помоги с текстом', sub: 'письмо, пост, объявление', text: 'Помоги написать короткое письмо: ' },
  { icon: 'code', title: 'Напиши код', sub: 'функцию, скрипт, запрос', text: 'Напиши функцию на JavaScript, которая ' },
];

const FILTERS = [
  { id: 'all', label: 'Все' }, { id: 'tool', label: 'Инструменты' }, { id: 'mode', label: 'Режимы' },
  { id: 'model', label: 'Модели' }, { id: 'installed', label: 'Установленные' },
];

const PHASE = {
  waiting: 'Думает…',
  generating: 'Думает…',
  writing: 'Пишет…',
  loading: 'Загружаем модель в память — первый ответ займёт чуть больше времени…',
  acting: 'Выполняем в приложении…',
};

const MIME = { html: 'text/html', md: 'text/markdown', json: 'application/json', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };

// в песочнице без своего origin localStorage недоступен — подменяем памятью, чтобы приложения не падали
const STORAGE_SHIM = '<script>try{localStorage.getItem("x")}catch(e){var m=new Map(),s={getItem:function(k){return m.has(k)?m.get(k):null},' +
  'setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()},' +
  'key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}};' +
  'Object.defineProperty(window,"localStorage",{value:s});Object.defineProperty(window,"sessionStorage",{value:s})}</script>';

const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка');
const pct = (p) => (p && p.total ? Math.min(100, (p.received / p.total) * 100) : 0).toFixed(1);
const progressText = (p) => (p.stage === 'extract' ? 'Распаковываем…'
  : p.total ? `${Math.floor((p.received / p.total) * 100)} % · ${formatBytes(p.received)} из ${formatBytes(p.total)}`
  : p.received ? formatBytes(p.received) : 'Подключаемся…');
const stripMd = (s) => String(s || '').replace(/```[\s\S]*?(```|$)/g, ' [код] ').replace(/[#>*_`~|]/g, '').replace(/\s+/g, ' ').trim();
const actBtn = (act, ic, tip) => `<button type="button" class="ch-act" data-act="${act}" data-tip="${tip}" aria-label="${tip}">${icon(ic)}</button>`;
const sectionOf = (id) => SECTIONS.find((s) => s.id === id) || null;

export function createView(root, ctx, svc) {
  const { store, plugins, history } = svc;

  root.classList.add('chats');
  root.innerHTML = `
    <div class="ch-main">
      <div class="ch-head"><span class="ch-head-title"></span></div>
      <div class="ch-scroll"><div class="ch-page"></div></div>
      <div class="ch-float">
        <button type="button" class="ch-down" data-act="down" aria-label="К последнему сообщению" hidden>${icon('arrowDown')}</button>
        <button type="button" class="ch-stop" data-act="stop" hidden>${icon('stop')}<span>Остановить</span><kbd>Esc</kbd></button>
      </div>
    </div>
    <div class="ch-scrim" data-act="scrim"></div>
    <aside class="ch-side" aria-label="Чаты">
      <div class="ch-side-top">
        <button type="button" class="ch-new" data-act="new">${icon('newChat')}<span>Новый чат</span></button>
        <button type="button" class="ch-tab" data-act="plugins" data-tip="Плагины" aria-label="Плагины" aria-pressed="false">${icon('puzzle')}</button>
        <button type="button" class="ch-tab" data-act="history" data-tip="История" aria-label="История" aria-pressed="false">${icon('history')}</button>
      </div>
      <label class="ch-search">${icon('search')}<input type="search" placeholder="Поиск по чатам" aria-label="Поиск по чатам" spellcheck="false"></label>
      <div class="ch-list"></div>
      <div class="ch-side-foot">
        <button type="button" class="ch-model" data-act="models"><span class="ch-dot"></span><span class="ch-model-text"><span class="ch-model-name"></span><span class="ch-model-sub"></span></span>${icon('cpu')}</button>
      </div>
      <section class="ch-hist" aria-label="История запросов" inert>
        <div class="ch-hist-top">
          <button type="button" class="icon-btn" data-act="hist-close" data-tip="Назад к чатам" aria-label="Назад к чатам">${icon('back')}</button>
          <div class="ch-hist-titles"><b>История</b><span>Последние 10 вопросов из ИИ-панели во всех разделах</span></div>
        </div>
        <div class="ch-hist-list"></div>
        <div class="ch-hist-foot"><button type="button" class="btn btn-quiet btn-sm" data-act="hist-clear">${icon('trash')}Очистить историю</button></div>
      </section>
    </aside>`;

  ctx.actions.innerHTML =
    `<button type="button" class="icon-btn ch-tb" data-tb="temp" aria-pressed="false">${icon('tempChat')}</button>` +
    `<button type="button" class="icon-btn ch-tb" data-tb="menu" aria-haspopup="menu" data-tip="Настройки чата" aria-label="Настройки чата">${icon('more')}</button>` +
    `<button type="button" class="icon-btn ch-tb" data-tb="side" aria-pressed="true">${icon('panelRight')}</button>`;

  const $ = (s) => root.querySelector(s);
  const scroll = $('.ch-scroll');
  const page = $('.ch-page');
  const headTitle = $('.ch-head-title');
  const listEl = $('.ch-list');
  const side = $('.ch-side');
  const histPanel = $('.ch-hist');
  const histList = $('.ch-hist-list');
  const stopBtn = $('.ch-stop');
  const downBtn = $('.ch-down');
  const searchInput = $('.ch-search input');
  const tb = (n) => ctx.actions.querySelector(`[data-tb="${n}"]`);

  const vs = {
    page: 'chat',                       // 'chat' | 'history' | 'plugins'
    chat: newChat({ think: prefs.get('chats.think', false) }),
    histId: null,
    histOpen: false,
    side: prefs.get('chats.side', true),   // широкая область: список виден
    over: false,                        // узкая область: список поверх чата
    narrow: false,
    query: '',
    plFilter: 'all',
    plQuery: '',
    think: new Map(),                   // id сообщения → раскрыты ли размышления (выбор пользователя)
  };
  let visible = false;

  // ───────── главная область ─────────
  function codeActions(lang, code, open) {
    if (open) return [];
    const a = [];
    if (plugins.has('run-html') && isHtmlCode(lang, code)) a.push({ id: 'run', icon: 'play', label: 'Запустить' });
    if (plugins.has('save-explorer')) a.push({ id: 'save', icon: 'folder', label: 'В Проводник' });
    return a;
  }

  function fileChip(f) {
    return `<span class="ch-file" title="${esc(f.name)}">${icon(f.kind === 'image' ? 'image' : 'file')}<span class="ch-file-name">${esc(f.name)}</span>` +
      `${f.size ? `<em>${formatBytes(f.size)}</em>` : ''}</span>`;
  }

  function userHtml(m) {
    const files = m.files || [];
    return `<article class="ch-msg user" data-id="${m.id}">` +
      (files.length ? `<div class="ch-files">${files.map(fileChip).join('')}</div>` : '') +
      (m.text ? `<div class="ch-bubble">${esc(m.text)}</div>` : '') +
      (m.reading ? '<div class="ch-reading"><span class="spinner"></span>Читаю вложения…</div>' : '') +
      `<div class="ch-acts">${m.text ? actBtn('copy', 'copy', 'Копировать') : ''}</div></article>`;
  }

  function aiActs(m, chat) {
    const last = chat.messages[chat.messages.length - 1] === m;
    const has = !!answerOf(m);
    let s = '';
    if (has) s += actBtn('copy', 'copy', 'Копировать');
    if (last && chat.messages.length > 1 && !svc.busy(chat.id)) s += actBtn('regen', 'refresh', 'Ответить заново');
    if (has && plugins.has('save-note')) s += actBtn('note', 'notes', 'Сохранить в Заметки');
    if (has && plugins.has('save-explorer')) s += actBtn('file', 'folder', 'Сохранить в Проводник');
    const meta = [m.model, m.stats && m.stats.tps ? `${String(m.stats.tps).replace('.', ',')} ток/с` : ''].filter(Boolean).join(' · ');
    return `<div class="ch-acts">${s}${meta ? `<span class="ch-meta">${esc(meta)}</span>` : ''}</div>`;
  }

  function aiHtml(m, chat) {
    const streaming = m.status === 'streaming';
    const split = splitThink(m.text);
    const answer = split.answer;
    const reasoning = [m.reasoning, split.reasoning].filter(Boolean).join('\n').trim();
    const thinkingNow = streaming && !!reasoning && !answer.trim();
    const chosen = vs.think.get(m.id);
    const open = chosen != null ? chosen : thinkingNow;
    let h = '';
    if (reasoning) {
      h += `<details class="ch-think" data-think="${m.id}"${open ? ' open' : ''}><summary>${icon('bulb')}<span>${thinkingNow ? 'Размышляет…' : 'Ход размышлений'}</span>${icon('chevron', 'i ch-chev')}</summary>` +
        `<div class="ch-think-body">${esc(reasoning)}</div></details>`;
    }
    if (answer.trim()) h += `<div class="ch-md md">${renderMarkdown(answer, { streaming, codeActions })}</div>`;
    else if (streaming && !thinkingNow) {
      const what = m.phase === 'prompt' && m.pct != null ? `Читаю запрос… ${m.pct} %` : PHASE[m.phase] || PHASE.waiting;
      h += `<div class="ch-wait"><span class="chats-dots"><i></i><i></i><i></i></span><span>${what}</span></div>`;
    }
    if (m.status === 'error') {
      h += `<div class="ch-error">${icon('info')}<div class="ch-error-text"><b>Модель не ответила</b><span>${esc(m.error || '')}</span></div>` +
        `<button type="button" class="btn btn-ghost btn-sm" data-act="retry">${icon('refresh')}Повторить</button></div>`;
    }
    if (m.status === 'stopped') h += `<div class="ch-note">${icon('stop')}Ответ остановлен</div>`;
    if (m.cut) h += '<div class="ch-note">Ответ упёрся в предел длины — напишите «продолжи»</div>';
    if (!streaming) h += aiActs(m, chat);
    return `<article class="ch-msg ai${streaming ? ' streaming' : ''}" data-id="${m.id}">${h}</article>`;
  }

  const msgHtml = (m, chat) => (m.role === 'user' ? userHtml(m) : aiHtml(m, chat));

  function setupHtml() {
    if (ctx.ai.ready) return '';
    const m = ctx.models;
    const llms = m.installed.filter((x) => x.kind === 'llm' && !x.missing);
    let title, text, btns;
    if (!m.canManage && !m.demo) {
      title = 'Это превью интерфейса в браузере';
      text = 'Локальные модели работают в настольном приложении. Чтобы посмотреть, как отвечает чат, откройте превью с демо-моделью.';
      btns = `<a class="btn btn-primary" href="?demo${esc(location.hash || '#/chats')}">${icon('spark')}Открыть с демо-моделью</a>`;
    } else if (!llms.length) {
      title = 'Скачайте модель';
      text = 'Модель — это «мозг» чата, она работает прямо на этом компьютере. Для начала подойдёт Qwen3.5 4B: быстрая и хорошо понимает русский.';
      btns = `<button type="button" class="btn btn-primary" data-act="models">${icon('download')}Выбрать модель</button>`;
    } else if (!ctx.ai.available) {
      title = 'Выберите модель';
      text = `Установлено: ${llms.map((x) => x.name).join(', ')}. Выберите, какая будет отвечать.`;
      btns = `<button type="button" class="btn btn-primary" data-act="models">${icon('cpu')}Выбрать модель</button>`;
    } else {
      const e = m.engine;
      title = 'Установите движок запуска';
      text = `Модель «${ctx.ai.model.name}» выбрана. Чтобы она отвечала, нужен движок llama.cpp — он скачивается один раз с GitHub (≈ 25–40 МБ).`;
      btns = e
        ? `<div class="ch-setup-progress" data-engine><span class="ch-bar"><i style="width:${e.stage === 'extract' ? 100 : pct(e)}%"></i></span><span class="ch-setup-ptext">${esc(progressText(e))}</span></div>`
        : `<button type="button" class="btn btn-primary" data-act="engine" data-variant="cpu">${icon('download')}Установить</button>` +
          `<button type="button" class="btn btn-ghost" data-act="engine" data-variant="vulkan" data-tip="Быстрее, если есть видеокарта с поддержкой Vulkan">Для видеокарты</button>`;
    }
    return `<div class="ch-setup"><div class="ch-setup-icon">${icon('cpu')}</div><div class="ch-setup-main"><b>${esc(title)}</b><span>${esc(text)}</span>` +
      `<div class="ch-setup-btns">${btns}</div></div></div>`;
  }

  function modeChip(p, chat) {
    const on = (chat.mode || null) === (p ? p.id : null);
    return `<button type="button" class="ch-chip${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-act="mode" data-mode="${p ? p.id : ''}">` +
      `${icon(p ? p.mode.icon : 'chat')}<span>${esc(p ? p.mode.label : 'Обычный')}</span></button>`;
  }

  function helloHtml(chat) {
    const modes = plugins.modes();
    const mode = chat.mode && plugins.get(chat.mode);
    const setup = setupHtml();
    const m = ctx.ai.model;
    const sub = chat.temp ? 'Этот чат не сохранится и не появится в списке — он исчезнет, как только вы его закроете.'
      : ctx.ai.ready ? `Модель «${m.name}» работает на этом компьютере, без интернета. Пишите в ИИ-панели внизу — ответ появится здесь.`
      : 'Чат с локальной моделью: всё остаётся на этом компьютере.';
    return `<div class="ch-hello">
      <div class="ch-hello-mark">${icon(chat.temp ? 'tempChat' : 'logo')}</div>
      <h1 class="ch-hello-title">${chat.temp ? 'Временный чат' : 'Чем помочь?'}</h1>
      <p class="ch-hello-sub">${esc(sub)}</p>
      ${setup}
      ${modes.length ? `<div class="ch-modes" role="radiogroup" aria-label="Режим чата">${modeChip(null, chat)}${modes.map((p) => modeChip(p, chat)).join('')}</div>` : ''}
      ${mode ? `<p class="ch-mode-hint">${esc(mode.mode.hint || '')}</p>` : ''}
      ${!setup && !mode ? `<div class="ch-suggest">${SUGGEST.map((s, i) => `<button type="button" class="ch-sug" data-act="suggest" data-i="${i}">${icon(s.icon)}<span class="ch-sug-title">${esc(s.title)}</span><span class="ch-sug-sub">${esc(s.sub)}</span></button>`).join('')}</div>` : ''}
    </div>`;
  }

  function threadHtml(chat) {
    const mode = chat.mode && plugins.get(chat.mode);
    return '<div class="ch-thread">' +
      (chat.temp ? `<div class="ch-banner">${icon('tempChat')}<span>Временный чат — не сохраняется и не попадает в список</span></div>` : '') +
      (mode && mode.mode ? `<div class="ch-banner">${icon(mode.mode.icon)}<span>Режим «${esc(mode.mode.label)}»</span></div>` : '') +
      chat.messages.map((m) => msgHtml(m, chat)).join('') + '</div>';
  }

  function historyPageHtml() {
    const e = history.get(vs.histId);
    if (!e) {
      return `<div class="ch-hello"><div class="ch-hello-mark">${icon('history')}</div><h1 class="ch-hello-title">Запись удалена</h1>` +
        '<p class="ch-hello-sub">Её больше нет в истории — выберите другую или начните новый чат.</p></div>';
    }
    const sec = sectionOf(e.section);
    const by = sectionOf(e.by);
    let answer;
    if (e.pending) answer = `<div class="ch-wait"><span class="chats-dots"><i></i><i></i><i></i></span><span>Модель ещё отвечает…</span></div>`;
    else if (e.kind === 'command') {
      answer = `<div class="ch-cmd">${icon(by ? by.icon : 'check')}<div class="ch-cmd-text"><b>Выполнил раздел «${esc(by ? by.title : 'раздел')}»</b>` +
        `<span>${esc(e.a || 'Команда выполнена')}</span></div>${by ? `<button type="button" class="btn btn-ghost btn-sm" data-route="${by.id}">Открыть раздел</button>` : ''}</div>`;
    } else if (e.kind === 'error') answer = `<div class="ch-error">${icon('info')}<div class="ch-error-text"><b>Модель не ответила</b><span>${esc(e.a || '')}</span></div></div>`;
    else answer = `<div class="ch-md md">${renderMarkdown(e.a || '', { codeActions })}</div>`;
    const files = (e.files || []).map((name) => ({ name }));
    const meta = [e.model, timeLabel(e.at)].filter(Boolean).join(' · ');
    return `<div class="ch-thread">
      <div class="ch-banner">${icon(sec ? sec.icon : 'home')}<span>Из истории · спросили в разделе «${esc(sec ? sec.title : 'Главная')}» · ${esc(timeLabel(e.at))}</span></div>
      <article class="ch-msg user">${files.length ? `<div class="ch-files">${files.map(fileChip).join('')}</div>` : ''}${e.q ? `<div class="ch-bubble">${esc(e.q)}</div>` : ''}<div class="ch-acts">${e.q ? actBtn('hist-copy-q', 'copy', 'Копировать') : ''}</div></article>
      <article class="ch-msg ai">${answer}<div class="ch-acts">${e.a && !e.pending ? actBtn('hist-copy-a', 'copy', 'Копировать') : ''}${meta ? `<span class="ch-meta">${esc(meta)}</span>` : ''}</div></article>
      <div class="ch-hist-actions">
        ${e.kind === 'ai' && !e.pending ? `<button type="button" class="btn btn-primary btn-sm" data-act="hist-continue">${icon('chat')}Продолжить в новом чате</button>` : ''}
        <button type="button" class="btn btn-quiet btn-sm" data-act="hist-delete">${icon('trash')}Удалить из истории</button>
      </div>
    </div>`;
  }

  function pluginsPageHtml() {
    return `<div class="ch-plugins">
      <div class="ch-pl-head">
        <h1>Плагины</h1>
        <p>Дополнительные локальные модели и инструменты: сборка приложений, связь с Проводником и Заметками, режимы работы. Всё работает на этом компьютере.</p>
      </div>
      <div class="ch-pl-bar">
        <label class="ch-pl-search">${icon('search')}<input type="search" placeholder="Поиск плагинов" aria-label="Поиск плагинов" spellcheck="false" value="${esc(vs.plQuery)}"></label>
        <div class="ch-pl-filters">${FILTERS.map((f) => `<button type="button" class="ch-chip${vs.plFilter === f.id ? ' on' : ''}" data-act="pl-filter" data-filter="${f.id}">${f.label}</button>`).join('')}</div>
      </div>
      <div class="ch-pl-grid"></div>
    </div>`;
  }

  function cardHtml(p) {
    const inst = plugins.installed(p.id);
    const prog = p.kind === 'model' ? plugins.progress(p.id) : null;
    let foot;
    if (prog) {
      foot = `<div class="ch-pl-prog" data-prog="${p.id}"><span class="ch-bar"><i style="width:${pct(prog)}%"></i></span><span class="ch-pl-ptext">${esc(progressText(prog))}</span></div>` +
        `<button type="button" class="btn btn-quiet btn-sm" data-act="pl-cancel" data-id="${p.id}">Отмена</button>`;
    } else if (inst) {
      foot = `<span class="ch-pl-state">${icon('check')}${p.kind === 'model' ? 'Скачана' : 'Установлен'}</span>` +
        (p.mode ? `<button type="button" class="btn btn-ghost btn-sm" data-act="pl-use" data-id="${p.id}">${icon('newChat')}Новый чат</button>` : '') +
        `<button type="button" class="icon-btn" data-act="pl-remove" data-id="${p.id}" data-tip="${p.kind === 'model' ? 'Удалить модель с диска' : 'Удалить плагин'}" aria-label="Удалить">${icon('trash')}</button>`;
    } else if (!plugins.canInstall(p)) {
      foot = `<button type="button" class="btn btn-ghost btn-sm" disabled>${icon('download')}Загрузить</button><span class="ch-pl-hint">в настольном приложении</span>`;
    } else {
      foot = `<button type="button" class="btn btn-primary btn-sm" data-act="pl-install" data-id="${p.id}">${icon('download')}${p.kind === 'model' ? `Загрузить · ${formatBytes(p.size)}` : 'Загрузить в проект'}</button>`;
    }
    const meta = p.kind === 'model' ? `GGUF · Q4_K_M · от ${p.ram} ГБ оперативной памяти` : p.note || '';
    return `<article class="ch-pl${inst ? ' on' : ''}" data-id="${p.id}">
      <div class="ch-pl-top"><span class="ch-pl-icon">${icon(p.icon)}</span><span class="pill">${KINDS[p.kind]}</span>${p.tag ? `<span class="pill">${esc(p.tag)}</span>` : ''}</div>
      <h3 class="ch-pl-name">${esc(p.name)}</h3>
      <p class="ch-pl-desc">${esc(p.desc)}</p>
      ${meta ? `<div class="ch-pl-meta">${esc(meta)}</div>` : ''}
      <div class="ch-pl-foot">${foot}</div>
    </article>`;
  }

  function renderPluginGrid() {
    const grid = page.querySelector('.ch-pl-grid');
    if (!grid) return;
    const list = PLUGINS.filter((p) => (vs.plFilter === 'all' || (vs.plFilter === 'installed' ? plugins.installed(p.id) : p.kind === vs.plFilter)) && matches(p, vs.plQuery));
    grid.innerHTML = list.length ? list.map(cardHtml).join('')
      : `<div class="ch-pl-empty">${icon('search')}<span>Ничего не нашлось${vs.plQuery ? ` по запросу «${esc(vs.plQuery)}»` : ''}</span></div>`;
    page.querySelectorAll('[data-act="pl-filter"]').forEach((b) => b.classList.toggle('on', b.dataset.filter === vs.plFilter));
  }

  function renderHead() {
    const c = vs.chat;
    let t = '';
    if (vs.page === 'plugins') t = 'Плагины';
    else if (vs.page === 'history') t = 'История';
    else if (c.messages.length) t = chatTitle(c);
    headTitle.textContent = t;
    headTitle.parentElement.classList.toggle('empty', !t);
  }

  function renderPage({ keepScroll = false } = {}) {
    const top = scroll.scrollTop;
    const near = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
    root.dataset.page = vs.page;
    if (vs.page === 'plugins') {
      page.innerHTML = pluginsPageHtml();
      renderPluginGrid();
    } else if (vs.page === 'history') {
      page.innerHTML = historyPageHtml();
    } else {
      page.innerHTML = vs.chat.messages.length ? threadHtml(vs.chat) : helloHtml(vs.chat);
    }
    renderHead();
    renderTop();
    renderStop();
    if (keepScroll && !(near && vs.page === 'chat')) scroll.scrollTop = top;
    else if (vs.page === 'chat' && vs.chat.messages.length) scroll.scrollTop = scroll.scrollHeight;
    else scroll.scrollTop = 0;
    updateDown();
  }

  // ответ печатается — обновляем только его сообщение, не чаще кадра; таймер — на случай, когда окно
  // перекрыто и кадры не рисуются (иначе текст догнал бы только в конце)
  const dirty = new Set();
  let raf = 0, timer = 0;
  function flushDirty() {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = 0;
    timer = 0;
    if (vs.page !== 'chat') { dirty.clear(); return; }
    const near = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 140;
    for (const m of dirty) {
      const el = page.querySelector(`.ch-msg[data-id="${m.id}"]`);
      if (!el) { renderPage({ keepScroll: true }); break; }
      el.outerHTML = msgHtml(m, vs.chat);
    }
    dirty.clear();
    if (near) scroll.scrollTop = scroll.scrollHeight;
    updateDown();
  }
  function updateMsg(m, now = false) {
    dirty.add(m);
    if (now) flushDirty();
    else if (!raf) { raf = requestAnimationFrame(flushDirty); timer = setTimeout(flushDirty, 120); }
  }

  function renderStop() {
    stopBtn.hidden = !(vs.page === 'chat' && svc.busy(vs.chat.id));
  }

  function updateDown() {
    const far = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 240;
    downBtn.hidden = !(vs.page === 'chat' && vs.chat.messages.length && far);
  }

  // ───────── правая панель ─────────
  function itemHtml(c) {
    const on = vs.page === 'chat' && vs.chat.id === c.id;
    return `<div class="ch-item${on ? ' on' : ''}" data-chat="${c.id}">` +
      `<button type="button" class="ch-item-main" data-act="open" data-id="${c.id}" title="${esc(chatTitle(c))}">` +
      `${c.pinned ? icon('pin', 'i ch-item-pin') : ''}<span class="ch-item-title">${esc(chatTitle(c))}</span>` +
      `${svc.busy(c.id) ? '<span class="spinner ch-item-busy"></span>' : ''}</button>` +
      `<button type="button" class="ch-item-more" data-act="more" data-id="${c.id}" aria-label="Действия с чатом" aria-haspopup="menu">${icon('more')}</button></div>`;
  }

  function renderList() {
    const list = svc.search(vs.query).filter((c) => !c.temp && c.messages.length);
    const groups = groupChats(list);
    if (!groups.length) {
      listEl.innerHTML = vs.query
        ? `<div class="ch-list-empty">Нет чатов по запросу «${esc(vs.query)}»</div>`
        : `<div class="ch-list-empty">${icon('chat')}<span>Здесь будут ваши чаты. Начните разговор в ИИ-панели внизу.</span></div>`;
    } else {
      listEl.innerHTML = groups.map((g) => `<div class="ch-group"><div class="ch-group-h">${esc(g.title)}</div>${g.items.map(itemHtml).join('')}</div>`).join('');
    }
    side.querySelector('[data-act="plugins"]').setAttribute('aria-pressed', String(vs.page === 'plugins'));
    side.querySelector('[data-act="history"]').setAttribute('aria-pressed', String(vs.histOpen));
  }

  function renderHist() {
    const list = history.all();
    histList.innerHTML = list.length ? list.map((e) => {
      const sec = sectionOf(e.section);
      const a = e.pending ? 'Отвечает…' : e.a || (e.kind === 'command' ? 'Команда выполнена' : '—');
      return `<button type="button" class="ch-h${vs.page === 'history' && vs.histId === e.id ? ' on' : ''}" data-act="hist-open" data-id="${e.id}">` +
        `<span class="ch-h-q">${esc(e.q || (e.files || []).join(', ') || 'Вложения')}</span>` +
        `<span class="ch-h-a">${esc(stripMd(a))}</span>` +
        `<span class="ch-h-meta">${icon(sec ? sec.icon : 'home')}<span>${esc(sec ? sec.title : 'Главная')}</span><span>·</span><span>${esc(timeLabel(e.at))}</span>` +
        `${e.kind === 'command' ? '<span class="ch-h-tag">команда</span>' : ''}</span></button>`;
    }).join('') : `<div class="ch-h-empty">${icon('history')}<b>Пока пусто</b><span>Здесь появятся вопросы, которые вы задаёте в ИИ-панели из других разделов, — вместе с ответами.</span></div>`;
    $('[data-act="hist-clear"]').disabled = !list.length;
  }

  function renderFoot() {
    const m = ctx.ai.model;
    const btn = $('.ch-model');
    btn.classList.toggle('on', ctx.ai.ready);
    $('.ch-model-name').textContent = m ? m.name : 'Модель не выбрана';
    $('.ch-model-sub').textContent = !m ? 'выбрать модель' : !ctx.ai.ready ? 'нужен движок запуска' : ctx.ai.engine.loaded === m.id ? 'загружена в память' : 'работает локально';
    btn.dataset.tip = 'Локальные модели';
  }

  function renderTop() {
    const temp = tb('temp');
    const on = !!vs.chat.temp && vs.page === 'chat';
    temp.setAttribute('aria-pressed', String(on));
    temp.dataset.tip = on ? 'Выйти из временного чата' : 'Временный чат — не сохраняется';
    temp.setAttribute('aria-label', temp.dataset.tip);
    tb('menu').disabled = vs.page !== 'chat' || (!vs.chat.messages.length && !vs.chat.temp);
    const sideBtn = tb('side');
    const shown = vs.narrow ? vs.over : vs.side;
    sideBtn.setAttribute('aria-pressed', String(shown));
    sideBtn.dataset.tip = shown ? 'Скрыть список чатов' : 'Показать список чатов';
    sideBtn.setAttribute('aria-label', sideBtn.dataset.tip);
  }

  function applySide() {
    root.classList.toggle('narrow', vs.narrow);
    root.classList.toggle('side-hidden', !vs.narrow && !vs.side);
    root.classList.toggle('side-over', vs.narrow && vs.over);
    renderTop();
  }

  function setOver(v) {
    vs.over = v;
    if (!v) closeHist();
    applySide();
  }

  // ───────── переходы ─────────
  function leaveTemp(next) {
    if (vs.chat.temp && vs.chat !== next) svc.stop(vs.chat.id);
  }

  function openChat(chat) {
    leaveTemp(chat);
    vs.chat = chat;
    vs.page = 'chat';
    if (vs.narrow) setOver(false);
    renderPage();
    renderList();
    renderHist();
  }

  function newDraft({ temp = false, mode = null } = {}) {
    const c = vs.chat;
    if (vs.page === 'chat' && !c.messages.length && !!c.temp === temp && (mode === null || c.mode === mode)) {
      if (mode !== null) c.mode = mode;
      renderPage();
    } else {
      openChat(newChat({ temp, mode, think: prefs.get('chats.think', false) }));
    }
    ctx.composer.focus();
  }

  function openHistory(id) {
    vs.page = 'history';
    vs.histId = id;
    if (vs.narrow) vs.over = true;
    renderPage();
    renderList();
    renderHist();
  }

  function openHistPanel() {
    vs.histOpen = true;
    histPanel.inert = false;
    side.classList.add('hist-open');
    if (vs.narrow && !vs.over) setOver(true);
    renderHist();
    renderList();
  }

  function closeHist() {
    if (!vs.histOpen) return;
    vs.histOpen = false;
    histPanel.inert = true;
    side.classList.remove('hist-open');
    renderList();
  }

  function togglePlugins() {
    if (vs.page === 'plugins') { vs.page = 'chat'; } else { vs.page = 'plugins'; closeHist(); }
    if (vs.narrow) setOver(false);
    renderPage();
    renderList();
    if (vs.page === 'plugins') {
      const input = page.querySelector('.ch-pl-search input');
      if (input) input.focus({ preventScroll: true });
    }
  }

  // ───────── действия ─────────
  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        const prev = btn.innerHTML;
        btn.innerHTML = btn.classList.contains('md-code-btn') ? `${icon('check')}<span>Скопировано</span>` : icon('check');
        btn.classList.add('done');
        setTimeout(() => { btn.innerHTML = prev; btn.classList.remove('done'); }, 1300);
      }
    } catch (e) {
      ctx.toast('Не удалось скопировать в буфер обмена');
    }
  }

  function renameDialog(chat) {
    const body = html('<div class="chats-rename"><input class="chats-input" type="text" maxlength="120" aria-label="Название чата" spellcheck="false"></div>');
    const input = body.querySelector('input');
    input.value = chatTitle(chat);
    const foot = html('<div><button type="button" class="btn btn-quiet" data-a="no">Отмена</button><button type="button" class="btn btn-primary" data-a="yes">Сохранить</button></div>');
    const dlg = openDialog({ title: 'Переименовать чат', body, footer: foot, width: 440, className: 'chats-dlg' });
    const save = () => { if (input.value.trim()) svc.rename(chat, input.value); dlg.close(); };
    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (b) { if (b.dataset.a === 'yes') save(); else dlg.close(); }
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    setTimeout(() => { input.focus(); input.select(); }, 0);
  }

  function chatMenu(anchor, chat) {
    const saved = !!store.get(chat.id);
    openMenu(anchor, [
      { icon: chat.pinned ? 'unpin' : 'pin', label: chat.pinned ? 'Открепить' : 'Закрепить', disabled: !saved, sub: chat.temp ? 'Временный чат не сохраняется' : '', onSelect: () => svc.pin(chat, !chat.pinned) },
      { icon: 'pencil', label: 'Переименовать', disabled: !saved, onSelect: () => renameDialog(chat) },
      '-',
      {
        icon: 'bulb', label: 'Размышлять перед ответом', sub: 'Дольше, но точнее — если модель это умеет', checked: !!chat.think,
        onSelect: () => { chat.think = !chat.think; prefs.set('chats.think', chat.think); if (saved) store.put(chat, { quiet: true }); },
      },
      '-',
      { icon: 'trash', label: chat.temp ? 'Закрыть временный чат' : 'Удалить', disabled: !saved && !chat.temp, onSelect: () => svc.remove(chat) },
    ], { placement: 'bottom', align: 'end' });
  }

  async function runApp(code, chat) {
    let app;
    try {
      const src = /<head[^>]*>/i.test(code) ? code.replace(/<head[^>]*>/i, (h) => h + STORAGE_SHIM) : STORAGE_SHIM + code;
      app = await store.appUrl(src);
    } catch (e) {
      ctx.toast(`Не удалось запустить приложение: ${errText(e)}`);
      return;
    }
    const title = htmlTitle(code) || 'Приложение';
    const body = html(`<div class="chats-app"><iframe title="${esc(title)}" sandbox="allow-scripts allow-forms allow-modals allow-pointer-lock" referrerpolicy="no-referrer"></iframe></div>`);
    body.querySelector('iframe').src = app.url;
    const foot = html(`<div><span class="chats-app-note">${icon('info')}<span>Запущено в песочнице: приложение не видит ваши файлы и данные OmniArchive</span></span>` +
      `<button type="button" class="btn btn-ghost" data-a="save">${icon('folder')}Сохранить в Проводник</button>` +
      '<button type="button" class="btn btn-primary" data-a="close">Закрыть</button></div>');
    const dlg = openDialog({ title, subtitle: 'Приложение из ответа модели', body, footer: foot, width: 1040, className: 'chats-dlg chats-app-dlg', onClose: app.revoke });
    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'save') svc.toExplorer(code, svc.codeFileName('html', code, chat), 'text/html');
      dlg.close();
    });
  }

  function codeAction(btn) {
    const box = btn.closest('.md-code');
    if (!box) return;
    const code = box.querySelector('pre code').textContent;
    const lang = box.dataset.lang || '';
    const act = btn.dataset.code;
    const chat = vs.page === 'chat' ? vs.chat : null;
    if (act === 'copy') copy(code, btn);
    else if (act === 'run') runApp(code, chat);
    else if (act === 'save') {
      const name = svc.codeFileName(lang, code, chat);
      svc.toExplorer(code, name, MIME[name.split('.').pop()] || 'text/plain');
    }
  }

  function findMsg(id) {
    return vs.chat.messages.find((m) => m.id === id) || null;
  }

  // ───────── события ─────────
  page.addEventListener('click', (e) => {
    const code = e.target.closest('[data-code]');
    if (code) { codeAction(code); return; }
    const link = e.target.closest('a[data-link]');
    if (link) {
      e.preventDefault();
      store.openUrl(link.getAttribute('href')).catch(() => ctx.toast('Ссылку не удалось открыть'));
      return;
    }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const el = a.closest('.ch-msg');
    const m = el && el.dataset.id ? findMsg(el.dataset.id) : null;
    const chat = vs.chat;
    switch (a.dataset.act) {
      case 'copy': if (m) copy(m.role === 'user' ? m.text : answerOf(m), a); break;
      case 'regen': case 'retry': svc.regenerate(chat); break;
      case 'note': if (m) svc.toNotes(answerOf(m), chatTitle(chat)); break;
      case 'file': if (m) svc.toExplorer(answerOf(m), fileName(chatTitle(chat), 'md'), 'text/markdown'); break;
      case 'suggest': {
        const s = SUGGEST[Number(a.dataset.i)];
        if (s) ctx.composer.insertText(s.text);
        break;
      }
      case 'mode': chat.mode = a.dataset.mode || null; renderPage(); ctx.composer.focus(); break;
      case 'models': ctx.ai.manage(); break;
      case 'engine': ctx.models.installEngine(a.dataset.variant || 'cpu'); break;
      case 'hist-copy-q': { const h = history.get(vs.histId); if (h) copy(h.q, a); break; }
      case 'hist-copy-a': { const h = history.get(vs.histId); if (h) copy(h.a, a); break; }
      case 'hist-continue': {
        const h = history.get(vs.histId);
        if (h) svc.chatFromPairs([{ q: h.q, a: h.a, files: h.files, model: h.model }]);
        break;
      }
      case 'hist-delete': history.remove(vs.histId); vs.page = 'chat'; renderPage(); break;
      case 'pl-filter': vs.plFilter = a.dataset.filter; renderPluginGrid(); break;
      case 'pl-install': {
        const p = plugins.get(a.dataset.id);
        plugins.install(a.dataset.id);
        if (p && p.kind !== 'model') ctx.toast(`Плагин «${p.name}» загружен${p.note ? ` — ${p.note[0].toLowerCase()}${p.note.slice(1)}` : ''}`);
        break;
      }
      case 'pl-cancel': plugins.cancel(a.dataset.id); break;
      case 'pl-remove': removePlugin(a.dataset.id); break;
      case 'pl-use': newDraft({ mode: a.dataset.id }); break;
      default: break;
    }
  });

  async function removePlugin(id) {
    const p = plugins.get(id);
    if (!p) return;
    if (p.kind === 'model') {
      const ok = await confirmDialog({ title: 'Удалить модель?', text: `Файл модели «${p.name}» (${formatBytes(p.size)}) будет удалён с диска. Её можно будет скачать заново.`, ok: 'Удалить' });
      if (!ok) return;
    }
    plugins.uninstall(id);
  }

  // раскрытие размышлений пользователем запоминаем, чтобы печать ответа его не сбрасывала
  // (событие toggle не подходит: оно приходит и при перерисовке)
  page.addEventListener('click', (e) => {
    const sum = e.target.closest('details[data-think] > summary');
    if (sum) vs.think.set(sum.parentElement.dataset.think, !sum.parentElement.open);
  }, true);

  page.addEventListener('input', (e) => {
    if (e.target.matches('.ch-pl-search input')) { vs.plQuery = e.target.value; renderPluginGrid(); }
  });

  scroll.addEventListener('scroll', updateDown, { passive: true });

  root.querySelector('.ch-float').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'stop') svc.stop(vs.chat.id);
    else if (a.dataset.act === 'down') scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'smooth' });
  });

  root.querySelector('.ch-scrim').addEventListener('click', () => setOver(false));

  side.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    switch (a.dataset.act) {
      case 'new': closeHist(); newDraft(); break;
      case 'plugins': togglePlugins(); break;
      case 'history': if (vs.histOpen) closeHist(); else openHistPanel(); break;
      case 'open': { const c = store.get(a.dataset.id); if (c) openChat(c); break; }
      case 'more': { const c = store.get(a.dataset.id); if (c) chatMenu(a, c); break; }
      case 'models': ctx.ai.manage(); break;
      case 'hist-close': closeHist(); break;
      case 'hist-open': openHistory(a.dataset.id); break;
      case 'hist-clear': history.clear(); if (vs.page === 'history') { vs.page = 'chat'; renderPage(); } break;
      default: break;
    }
  });

  searchInput.addEventListener('input', () => { vs.query = searchInput.value; renderList(); });

  ctx.actions.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tb]');
    if (!b) return;
    if (b.dataset.tb === 'temp') {
      if (vs.chat.temp && vs.page === 'chat') newDraft({ temp: false });
      else newDraft({ temp: true });
    } else if (b.dataset.tb === 'menu') {
      if (vs.page === 'chat') chatMenu(b, vs.chat);
    } else if (b.dataset.tb === 'side') {
      if (vs.narrow) setOver(!vs.over);
      else { vs.side = !vs.side; prefs.set('chats.side', vs.side); if (!vs.side) closeHist(); applySide(); }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!visible || !ctx.isActive()) return;
    if (e.key === 'Escape' && !hasOverlay() && !e.defaultPrevented) {
      if (vs.histOpen) { e.preventDefault(); closeHist(); return; }
      if (vs.narrow && vs.over) { e.preventDefault(); setOver(false); return; }
      if (svc.busy(vs.chat.id) && !document.querySelector('.composer.recording')) { e.preventDefault(); svc.stop(vs.chat.id); }
      return;
    }
    if (!ctx.canHandleKey(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyO') { e.preventDefault(); newDraft(); }
  });

  // размеры — от области раздела: узкая — список чатов поверх
  function measure() {
    if (!root.clientWidth) return;            // раздел скрыт
    const narrow = root.clientWidth < 820;
    if (narrow === vs.narrow) return;
    vs.narrow = narrow;
    vs.over = false;
    if (narrow) closeHist();
    applySide();
  }
  new ResizeObserver(measure).observe(root);
  window.addEventListener('resize', measure);

  // ───────── сервис → окно ─────────
  svc.on('chat', ({ chat }) => { if (chat === vs.chat) renderPage(); renderList(); });
  svc.on('delta', ({ chat, msg, done }) => {
    if (chat === vs.chat) updateMsg(msg, !!done);
    if (done) { renderList(); renderStop(); if (chat === vs.chat) renderPage({ keepScroll: true }); }
  });
  svc.on('busy', ({ chat }) => { renderList(); if (chat === vs.chat) renderStop(); });
  svc.on('title', ({ chat }) => { renderList(); if (chat === vs.chat) renderHead(); });
  svc.on('removed', ({ chat }) => {
    if (chat === vs.chat) openChat(newChat({ think: prefs.get('chats.think', false) }));
    else renderList();
  });
  svc.on('history', () => {
    renderHist();
    if (vs.page === 'history' && visible) renderPage({ keepScroll: true });
  });
  store.on(() => renderList());
  plugins.on(() => {
    if (!visible) return;
    if (vs.page === 'plugins') renderPluginGrid();
    else if (vs.page === 'chat' && !svc.busy(vs.chat.id)) renderPage({ keepScroll: true });
  });
  plugins.onProgress((id) => {
    const box = page.querySelector(`[data-prog="${CSS.escape(id)}"]`);
    const p = plugins.progress(id);
    if (!box || !p) { if (vs.page === 'plugins') renderPluginGrid(); return; }
    box.querySelector('.ch-bar i').style.width = pct(p) + '%';
    box.querySelector('.ch-pl-ptext').textContent = progressText(p);
  });
  ctx.ai.onChange(() => {
    renderFoot();
    if (visible && vs.page === 'chat' && !vs.chat.messages.length) renderPage();
  });
  ctx.models.onEngineProgress(() => {
    const box = page.querySelector('[data-engine]');
    const e = ctx.models.engine;
    if (!box || !e) return;
    box.querySelector('.ch-bar i').style.width = (e.stage === 'extract' ? 100 : pct(e)) + '%';
    box.querySelector('.ch-setup-ptext').textContent = progressText(e);
  });

  renderList();
  renderHist();
  renderFoot();
  applySide();
  renderPage();

  return {
    show() {
      visible = true;
      measure();
      renderList();
      renderHist();
      renderFoot();
      renderPage({ keepScroll: true });
      ctx.composer.focus();
    },
    hide() {
      visible = false;
      if (vs.narrow) setOver(false);
    },
    /** Сообщение из ИИ-панели — в открытый чат (из записи «Истории» — продолжение её разговора). */
    submit(p) {
      if (vs.page === 'history') {
        const h = history.get(vs.histId);
        if (h && h.kind === 'ai' && !h.pending) svc.chatFromPairs([{ q: h.q, a: h.a, files: h.files, model: h.model }]);
        else openChat(newChat({ think: prefs.get('chats.think', false) }));
      } else if (vs.page !== 'chat') {
        vs.page = 'chat';
      }
      closeHist();
      if (vs.narrow) setOver(false);
      svc.send(vs.chat, { text: p.text || '', files: p.files || [] });
    },
    reveal(o) {
      if (o.chatId) { const c = store.get(o.chatId); if (c) openChat(c); }
      else if (o.histId) openHistory(o.histId);
    },
    current: () => vs.chat,
  };
}
