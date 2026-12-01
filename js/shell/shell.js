/* OmniArchive — каркас приложения: боковая панель, главное меню, разделы и нижняя ИИ-панель.
 *
 * Разделы подключаются модулями (см. js/app.js). Модуль — объект
 *   { styles?: ['css/sections/<id>.css'], init?(ctx), mount(root, ctx) → { show?, hide?, onSubmit? } }.
 * Раздел без модуля показывает заглушку «Раздел в разработке».
 * init (если есть) вызывается при запуске приложения — для фоновых служб раздела, которые
 * должны работать до его первого открытия. Раздел монтируется при первом открытии и дальше
 * живёт скрытым — его состояние сохраняется.
 */
import { esc, html, prefs, isEditable, createBus } from '../core/util.js';
import { icon } from '../core/icons.js';
import { desktop } from '../core/desktop.js';
import { SECTIONS } from './sections.js';
import { initUI, toast, hasOverlay } from './ui.js';
import { createModels } from './models.js';
import { openModelsDialog } from './models-ui.js';
import { openWhatsNew, noteVersion } from './whatsnew.js';
import { VERSION } from './changelog.js';
import { createComposer } from './composer.js';

const HOME = { id: 'home', n: 0, title: 'Главная', icon: 'home' };

export function createShell({ modules = {} } = {}) {
  const app = document.getElementById('app');
  const side = document.getElementById('sidebar');
  const topbar = document.getElementById('topbar');
  const viewsHost = document.getElementById('views');

  initUI({ toasts: document.getElementById('toasts') });
  app.classList.add('no-anim');

  const bus = createBus();
  const models = createModels();
  const views = new Map();          // id → { view, actions, inst, mounted, mounting }
  const shared = new Map();         // id раздела → его объекты для ссылок из других разделов (ctx.share)
  let current = null;
  let renderSeq = 0;

  const byId = (id) => SECTIONS.find((s) => s.id === id);

  // ИИ-состояние для разделов: выбрана ли локальная модель и можно ли генерировать текст
  const ai = {
    get model() { return models.selected; },
    get available() { return !!models.selected; },
    /** Модель выбрана и движок запуска установлен — generate() и chat() работают. */
    get ready() { return !!models.selected && models.llm.ready; },
    /** Движок запуска: { ready, version, variant, ctx, loaded }. */
    get engine() { return models.llm; },
    /** Текст от локальной модели: { prompt, system, maxTokens, temperature } → Promise<string>. */
    generate: (req) => models.generate(req),
    /** Диалог, ответ по частям: { messages, maxTokens, temperature, think, tools, onDelta, onStatus, signal }
     *  → Promise<{ text, reasoning, finish, stopped, timings, model, toolCalls }> (см. models.js). */
    chat: (req) => models.chat(req),
    /** Открыть окно «Локальные модели». */
    manage: () => openModelsDialog(models),
    onChange: (fn) => models.on(fn),
  };
  let reqSeq = 0;

  // ───────── боковая панель ─────────
  const navItem = (s) =>
    `<button type="button" class="nav-item" data-route="${s.id}" data-tip="${esc(s.title)}" data-kbd="Alt+${s.n}" ` +
    `data-tip-side="right" data-tip-collapsed>${icon(s.icon)}<span class="nav-label">${esc(s.title)}</span>` +
    `<kbd class="nav-kbd">Alt+${s.n}</kbd></button>`;

  side.innerHTML = `
    <div class="side-top">
      <button type="button" class="brand" data-act="brand" aria-label="OmniArchive — главная">
        <span class="brand-mark">${icon('logo', 'i brand-logo')}${icon('panel', 'i brand-open')}</span>
        <span class="brand-name">OmniArchive</span>
      </button>
      <button type="button" class="icon-btn side-toggle" data-act="toggle" data-tip="Свернуть панель" data-tip-side="bottom" aria-label="Свернуть панель">${icon('panel')}</button>
    </div>
    <nav class="side-nav" aria-label="Разделы">
      ${navItem(HOME)}
      <div class="nav-heading"><span>Разделы</span></div>
      ${SECTIONS.map(navItem).join('')}
    </nav>
    <div class="side-bottom">
      <button type="button" class="nav-item" data-act="whatsnew" data-tip="Что нового · версия ${VERSION}" data-tip-side="right" data-tip-collapsed>
        ${icon('spark')}<span class="nav-label">Что нового</span><span class="nav-meta">${VERSION}</span>
      </button>
      <button type="button" class="nav-item" data-act="models" data-tip="Локальные модели" data-tip-side="right" data-tip-collapsed>
        ${icon('cpu')}<span class="nav-label">Локальные модели</span><span class="nav-meta"></span>
      </button>
    </div>`;

  // Пока пользователь сам не свернул или не развернул панель, она следует ширине окна
  // (узкое окно — свёрнута). Его выбор запоминается и дальше главнее ширины.
  const brand = side.querySelector('.brand');
  const narrow = window.matchMedia('(max-width: 1099px)');
  let chosen = prefs.get('sidebar.collapsed', null);
  function applyCollapsed(v) {
    app.classList.toggle('side-collapsed', v);
    brand.dataset.tip = v ? 'Развернуть панель' : '';
    brand.dataset.tipSide = 'right';
  }
  function setCollapsed(v) {
    chosen = v;
    prefs.set('sidebar.collapsed', v);
    applyCollapsed(v);
  }
  applyCollapsed(chosen === null ? narrow.matches : chosen);
  narrow.addEventListener('change', () => { if (chosen === null) applyCollapsed(narrow.matches); });

  side.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const collapsed = app.classList.contains('side-collapsed');
    if (a.dataset.act === 'toggle') setCollapsed(!collapsed);
    else if (a.dataset.act === 'brand') { if (collapsed) setCollapsed(false); else navigate('home'); }
    else if (a.dataset.act === 'models') openModelsDialog(models);
    else if (a.dataset.act === 'whatsnew') openWhatsNew();
  });

  const modelsMeta = side.querySelector('[data-act="models"] .nav-meta');
  const modelsBtn = side.querySelector('[data-act="models"]');
  function updateModelsMeta() {
    const m = models.selected;
    modelsMeta.textContent = m ? m.name : 'нет';
    modelsBtn.dataset.tip = m ? `Локальные модели · ${m.name}` : 'Локальные модели';
  }
  models.on(updateModelsMeta);
  updateModelsMeta();

  // ───────── верхняя строка ─────────
  topbar.innerHTML =
    '<div class="tb-title" hidden><span class="tb-icon"></span><span class="tb-name"></span><span class="tb-desc"></span></div>' +
    '<div class="tb-ind"></div>' +
    '<div class="tb-actions"></div>';
  const tbTitle = topbar.querySelector('.tb-title');
  const indicators = new Map();     // id раздела → его индикатор в верхней строке (ctx.indicator)

  function updateTopbar(id) {
    if (id === 'home') {
      tbTitle.hidden = true;
      document.title = 'OmniArchive';
      return;
    }
    const s = byId(id);
    tbTitle.hidden = false;
    tbTitle.querySelector('.tb-icon').innerHTML = icon(s.icon);
    tbTitle.querySelector('.tb-name').textContent = s.title;
    tbTitle.querySelector('.tb-desc').textContent = s.desc;
    document.title = `${s.title} — OmniArchive`;
  }

  // ───────── главное меню и заглушки ─────────
  function greeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 12) return 'Доброе утро';
    if (h >= 12 && h < 18) return 'Добрый день';
    if (h >= 18 && h < 23) return 'Добрый вечер';
    return 'Доброй ночи';
  }

  function buildHome() {
    const tile = (s) => {
      const ready = !!modules[s.id];
      return `<button type="button" class="tile${ready ? ' ready' : ''}" data-route="${s.id}">
        <span class="tile-top"><span class="tile-icon">${icon(s.icon)}</span><span class="tile-num">${String(s.n).padStart(2, '0')}</span></span>
        <span class="tile-title">${esc(s.title)}</span>
        <span class="tile-desc">${esc(s.desc)}</span>
        <span class="tile-status"><i class="dot"></i>${ready ? 'Открыть' : 'В разработке'}</span>
      </button>`;
    };
    return html(`
      <div class="home">
        <div class="home-inner">
          <div class="home-hero">
            <div class="home-mark">${icon('logo')}</div>
            <h1 class="home-title">${greeting()}</h1>
            <p class="home-sub">Выберите раздел или просто напишите, что сделать, — в ИИ-панели внизу</p>
          </div>
          <div class="tiles">${SECTIONS.map(tile).join('')}</div>
          <p class="home-foot"><kbd>Alt</kbd>+<kbd>1</kbd>…<kbd>6</kbd> — быстрый переход между разделами · ИИ-панель внизу доступна везде</p>
        </div>
      </div>`);
  }

  /** Стандартный экран «пусто / в разработке» по центру области раздела. */
  function emptyState({ icon: ic = 'info', title, text = '', badge = '', action = null }) {
    return html(`
      <div class="empty-state">
        <div class="empty-icon">${icon(ic)}</div>
        ${badge ? `<span class="pill empty-badge">${esc(badge)}</span>` : ''}
        <h2 class="empty-title">${esc(title)}</h2>
        ${text ? `<p class="empty-text">${esc(text)}</p>` : ''}
        ${action ? `<div class="empty-actions"><button type="button" class="btn btn-ghost" data-route="${esc(action.route)}">${action.icon ? icon(action.icon) : ''}${esc(action.label)}</button></div>` : ''}
      </div>`);
  }

  function placeholder(sec) {
    const desc = sec.desc.charAt(0).toLowerCase() + sec.desc.slice(1);
    return emptyState({
      icon: sec.icon,
      badge: 'Скоро',
      title: 'Раздел в разработке',
      text: `«${sec.title}» — ${desc}. Функция пока не подключена.`,
      action: { route: 'home', label: 'На главную', icon: 'back' },
    });
  }

  // ───────── разделы ─────────
  const styleLoads = new Map();
  function loadStyles(urls) {
    return Promise.all(urls.map((href) => {
      if (!styleLoads.has(href)) {
        styleLoads.set(href, new Promise((resolve) => {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = href;
          link.onload = resolve;
          link.onerror = () => { console.error('не загрузились стили', href); resolve(); };
          document.head.appendChild(link);
        }));
      }
      return styleLoads.get(href);
    }));
  }

  function getView(id) {
    let entry = views.get(id);
    if (entry) return entry;
    const view = html(`<section class="view view-${id}" data-view="${id}" hidden></section>`);
    const actions = html(`<div class="tb-slot" data-for="${id}" hidden></div>`);
    viewsHost.appendChild(view);
    topbar.querySelector('.tb-actions').appendChild(actions);
    entry = { id, view, actions, inst: null, mounted: false, mounting: null };
    views.set(id, entry);
    return entry;
  }

  // ───────── файлы, брошенные на области каркаса ─────────
  // Раздел может принимать файлы, брошенные на главное меню, боковую панель или область раздела
  // (ctx.acceptDrops). Над ИИ-панелью и остальными местами файлы становятся её вложениями.
  const dropTargets = [];
  function dropRoute(target) {
    if (!target || !target.closest || target.closest('.dock')) return null;
    const zone = target.closest('.sidebar') ? 'sidebar' : target.closest('.main') ? current : null;
    return (zone && dropTargets.find((t) => t.zones.includes(zone))) || null;
  }

  function makeCtx(sec, entry) {
    return {
      section: sec,
      root: entry.view,
      actions: entry.actions,                 // место для кнопок раздела в верхней строке
      desktop,                                // мост к нативной части (Tauri)
      /** Уведомление; каркас помечает его разделом — так «История» в Чатах видит ответ на команду.
       *  { silent: true } — только для «Истории», без показа (ответ уже на экране, например карточкой). */
      toast: (text, opts) => {
        bus.emit('toast', { section: sec.id, text: String(text), at: Date.now() });
        return opts && opts.silent ? null : toast(text, opts);
      },
      /** Индикатор раздела в верхней строке: виден на главной и в других разделах, в самом разделе
       *  скрыт (так идущий таймер Статистики виден везде). el — элемент или null — убрать. */
      indicator(el) {
        const old = indicators.get(sec.id);
        if (old && old !== el) old.remove();
        if (!el) { indicators.delete(sec.id); return; }
        el.dataset.for = sec.id;
        el.classList.add('tb-ind-item');
        el.hidden = current === sec.id;
        indicators.set(sec.id, el);
        if (!el.isConnected) topbar.querySelector('.tb-ind').appendChild(el);
      },
      navigate,
      ai,
      models,                                 // локальные модели: загрузка, каталог, установленные
      /** События каркаса: 'submit' — сообщение ИИ-панели (принять — payload.handled = true),
       *  'unhandled' — его не принял ни один раздел (последняя очередь: быстрый ответ модели),
       *  'request' — любое отправленное сообщение уже после разбора (payload.by — какой раздел принял),
       *  'toast' — уведомление раздела { section, text, at }, 'shared' — раздел опубликовал объекты (id). */
      on: (type, fn) => bus.on(type, type !== 'submit' && type !== 'unhandled' ? fn : (p) => {
        const was = p.handled;
        fn(p);
        if (!was && p.handled && !p.by) p.by = sec.id;
      }),
      /** Передать команду другим разделам, как будто её ввели в ИИ-панели: { text, files } → принята ли.
       *  Получают только подписчики 'submit' (не открытый раздел); в «Историю» не попадает.
       *  out (необязательно) — объект, куда записать, какой раздел принял команду: out.by. */
      command({ text = '', files = [] } = {}, out = null) {
        const p = { text: String(text), files, model: models.selected, at: Date.now(), section: sec.id, handled: false, by: null, internal: true };
        bus.emit('submit', p);
        if (out) out.by = p.by;
        return p.handled;
      },
      composer,                               // ИИ-панель: insertText, addFiles, focus, above
      /** Опубликовать объекты раздела для ссылок из других разделов (так Планы прикрепляют к задачам
       *  файлы, заметки, материалы и чаты): { title, icon, loaded, items() → [{ id, title, sub, icon,
       *  kind, at, text }] (свежие сверху), get(id) → объект | null, open(id), on(fn) → отписка }. */
      share(api) { shared.set(sec.id, api); bus.emit('shared', sec.id); },
      /** Объекты другого раздела (null — раздел не подключён или ещё не запустился). */
      shared: (id) => shared.get(id) || null,
      isActive: () => current === sec.id,
      /** Можно ли разделу обработать нажатие: он открыт, нет меню/диалогов, фокус не в поле ввода. */
      canHandleKey: (e) => current === sec.id && !hasOverlay() && !isEditable(e.target) && !e.defaultPrevented,
      /** Элемент-заглушка «пусто» в стиле приложения. */
      empty: (opts) => emptyState({ icon: sec.icon, ...opts }),
      /** Принимать файлы из системы, брошенные на области каркаса: zones — 'home', 'sidebar' и id
       *  разделов (их верхняя строка и область без [data-dropzone]). onDrop получает DataTransfer
       *  прямо во время события. title/text/icon — подпись на экране перетаскивания. */
      acceptDrops({ zones, title, text = '', icon: ic = 'upload', onDrop }) {
        const t = { zones, title, text, icon: ic, onDrop };
        dropTargets.push(t);
        return () => { const i = dropTargets.indexOf(t); if (i >= 0) dropTargets.splice(i, 1); };
      },
    };
  }

  async function mount(entry) {
    const { id, view } = entry;
    try {
      if (id === 'home') { view.appendChild(buildHome()); return; }
      const sec = byId(id);
      const mod = modules[id];
      if (!mod) { view.appendChild(placeholder(sec)); return; }
      if (mod.styles) await loadStyles(mod.styles);
      if (entry.ready) await entry.ready;
      entry.inst = (await mod.mount(view, entry.ctx || (entry.ctx = makeCtx(sec, entry)))) || null;
    } catch (err) {
      console.error(err);
      view.textContent = '';
      view.appendChild(emptyState({ title: 'Не удалось открыть раздел', text: String((err && err.message) || err) }));
    } finally {
      entry.mounted = true;
    }
  }

  function call(entry, fn) {
    if (entry && entry.inst && typeof entry.inst[fn] === 'function') {
      try { entry.inst[fn](); } catch (e) { console.error(e); }
    }
  }

  function markNav(id) {
    side.querySelectorAll('.nav-item[data-route]').forEach((b) => {
      if (b.dataset.route === id) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
  }

  // ───────── навигация ─────────
  function routeId() {
    const m = location.hash.match(/^#\/([\w-]+)/);
    return m && byId(m[1]) ? m[1] : 'home';
  }

  function navigate(id) {
    const hash = id === 'home' ? '#/' : `#/${id}`;
    if (location.hash !== hash) location.hash = hash;
    else render();
  }

  async function render() {
    const id = routeId();
    if (id === current) return;
    const seq = ++renderSeq;
    const prev = current ? views.get(current) : null;
    current = id;
    markNav(id);
    updateTopbar(id);
    for (const [sid, el] of indicators) el.hidden = sid === id;
    if (prev) {
      prev.view.hidden = true;
      prev.actions.hidden = true;
      call(prev, 'hide');
    }
    const entry = getView(id);
    entry.view.hidden = false;
    entry.actions.hidden = false;
    entry.view.classList.remove('enter');
    void entry.view.offsetWidth;
    entry.view.classList.add('enter');
    if (id === 'home') {
      const t = entry.view.querySelector('.home-title');
      if (t) t.textContent = greeting();
    }
    if (!entry.mounted) await (entry.mounting || (entry.mounting = mount(entry)));
    if (seq !== renderSeq || current !== id) return;   // пока раздел открывался, пользователь ушёл
    call(entry, 'show');
  }

  window.addEventListener('hashchange', render);

  document.addEventListener('click', (e) => {
    const r = e.target.closest('[data-route]');
    if (!r) return;
    e.preventDefault();
    navigate(r.dataset.route);
  });

  // ───────── ИИ-панель ─────────
  function handleSubmit(payload) {
    payload.id = ++reqSeq;
    payload.section = current === 'home' ? null : current;
    payload.handled = false;
    payload.by = null;
    const entry = views.get(current);
    if (entry && entry.inst && typeof entry.inst.onSubmit === 'function') {
      try {
        if (entry.inst.onSubmit(payload)) { payload.handled = true; payload.by = current; }
      } catch (e) { console.error(e); }
    }
    if (!payload.handled) bus.emit('submit', payload);
    if (!payload.handled) bus.emit('unhandled', payload);   // последняя очередь: быстрый ответ модели
    bus.emit('request', payload);                // журнал запросов: «История» в Чатах
    if (payload.handled) return true;
    if (!models.selected) {
      toast('ИИ-функции недоступны: локальная модель не выбрана. Сообщение осталось в поле.',
        { action: 'Модели', onAction: () => openModelsDialog(models) });
    } else if (!models.llm.ready) {
      toast('Модель выбрана, но движок запуска не установлен — сообщение осталось в поле.',
        { action: 'Установить', onAction: () => openModelsDialog(models) });
    } else {
      toast('Сообщение не удалось обработать — оно осталось в поле.');
    }
    return false;
  }

  const composer = createComposer({
    host: document.getElementById('dock'),
    models,
    onSubmit: handleSubmit,
    openModels: () => openModelsDialog(models),
    dropRoute,
  });

  // ───────── фоновые службы разделов ─────────
  // init вызывается сразу при запуске (с тем же ctx, что получит mount); mount дождётся его.
  // Метки производительности: omni:shell — каркас отрисован, omni:init:<id> — служба раздела,
  // omni:ready — все службы запущены (смотреть: performance.getEntriesByType('measure')).
  const mark = (name, start) => { try { if (start == null) performance.mark(name); else performance.measure(name, { start }); } catch (e) { /* нет User Timing */ } };
  const inits = [];
  for (const sec of SECTIONS) {
    const mod = modules[sec.id];
    if (!mod || typeof mod.init !== 'function') continue;
    const entry = getView(sec.id);
    entry.ctx = makeCtx(sec, entry);
    entry.ready = (async () => {
      if (mod.styles) await loadStyles(mod.styles);
      const t0 = performance.now();
      await mod.init(entry.ctx);
      mark(`omni:init:${sec.id}`, t0);
    })().catch((err) => console.error('init раздела', sec.id, err));
    inits.push(entry.ready);
  }
  // окна разделов (их ui.js) — после запуска, по одному в простое: при старте работают только
  // службы, а первое открытие раздела не ждёт загрузки модулей
  Promise.allSettled(inits).then(() => {
    mark('omni:ready');
    const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 300));
    const queue = SECTIONS.map((s) => modules[s.id]).filter((m) => m && typeof m.preload === 'function');
    const next = () => {
      const mod = queue.shift();
      if (mod) Promise.resolve().then(() => mod.preload()).catch(() => {}).then(() => idle(next));
    };
    idle(next);
    // модель — наготове: загрузить её и заранее прочитать начала промптов разделов (их регистрируют
    // службы в init), пока пользователь осматривается; первый запрос не ждёт загрузки
    const warm = () => {
      if (!models.loaded) { setTimeout(warm, 500); return; }
      if (models.keepReady) models.prepare();
    };
    setTimeout(() => idle(warm), 1500);
  });

  // ───────── клавиатура и окно ─────────
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      desktop.invoke('toggle_fullscreen').catch(() => {});
      return;
    }
    // Alt+0 — главная, Alt+1…6 — разделы (по физической клавише, независимо от раскладки)
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[0-6]$/.test(e.code) && !hasOverlay()) {
      e.preventDefault();
      const n = Number(e.code.slice(5));
      navigate(n === 0 ? 'home' : SECTIONS[n - 1].id);
    }
  });

  // Системное контекстное меню — только у полей ввода и выделенного текста.
  document.addEventListener('contextmenu', (e) => {
    if (isEditable(e.target) || String(window.getSelection())) return;
    e.preventDefault();
  });

  models.load();
  render();
  mark('omni:shell');
  noteVersion();
  requestAnimationFrame(() => requestAnimationFrame(() => app.classList.remove('no-anim')));

  return { navigate, models, bus };
}
