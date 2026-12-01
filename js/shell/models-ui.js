/* OmniArchive — выбор модели (всплывающее окно над ИИ-панелью) и окно «Локальные модели». */
import { esc, html, formatBytes } from '../core/util.js';
import { icon } from '../core/icons.js';
import { openPopover, openDialog, confirmDialog, menuKeys, openMenu } from './ui.js';

const check = icon('check', 'i menu-check');

/** Всплывающий список моделей у кнопки выбора модели. */
export function openModelPicker(anchor, models, { onManage } = {}) {
  const box = html('<div class="menu mp" role="menu"></div>');
  let pop = null;

  function row(m, sel) {
    const on = !!sel && sel.id === m.id;
    const sub = m.missing ? 'Файл не найден' : formatBytes(m.size) + (m.source === 'import' ? ' · своя модель' : '');
    return `<button type="button" class="menu-item" role="menuitemradio" aria-checked="${on}" data-pick="${esc(m.id)}"${m.missing ? ' disabled' : ''}>` +
      `${icon('cpu')}<span class="menu-text"><span class="menu-label">${esc(m.name)}</span><span class="menu-sub">${esc(sub)}</span></span>${on ? check : ''}</button>`;
  }

  function render() {
    const sel = models.selected;
    const llms = models.installed.filter((m) => m.kind === 'llm');
    const stt = models.stt;
    box.innerHTML =
      '<div class="menu-head">Модель ИИ</div>' +
      (llms.length ? llms.map((m) => row(m, sel)).join('')
        : '<div class="mp-empty">Модели не установлены. Скачайте рекомендованную или добавьте свою — тогда появятся ИИ-функции.</div>') +
      `<button type="button" class="menu-item" role="menuitemradio" aria-checked="${!sel}" data-pick="">${icon('off')}` +
      `<span class="menu-text"><span class="menu-label">Без модели</span><span class="menu-sub">ИИ-функции отключены</span></span>${!sel ? check : ''}</button>` +
      '<div class="menu-sep"></div>' +
      `<div class="mp-info">${icon('mic')}<span class="menu-text"><span class="menu-label">Голосовой ввод · ${esc(models.sttModelName)}</span>` +
      `<span class="menu-sub">${stt.ready ? `Встроена, работает без интернета · ${esc(models.sttLangs[models.sttLang])}` : models.canManage ? 'Не встроена в эту сборку' : 'Работает в настольном приложении'}</span></span></div>` +
      '<div class="menu-sep"></div>' +
      `<button type="button" class="menu-item" role="menuitem" data-manage>${icon('cpu')}<span class="menu-text"><span class="menu-label">Управление моделями…</span></span></button>`;
    if (pop) pop.position();
  }

  render();
  const off = models.on(render);
  pop = openPopover(anchor, box, { placement: 'top', align: 'end', className: 'pop-models', onClose: off });

  box.addEventListener('click', (e) => {
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      models.select(pick.dataset.pick || null);
      pop.close();
      return;
    }
    if (e.target.closest('[data-manage]')) {
      pop.close();
      if (onManage) onManage(); else openModelsDialog(models);
    }
  });
  box.addEventListener('keydown', (e) => menuKeys(e, box));
  const first = box.querySelector('[aria-checked="true"]') || box.querySelector('.menu-item:not(:disabled)');
  if (first) first.focus({ preventScroll: true });
  return pop;
}

let openedDialog = null;

/** Окно «Локальные модели»: встроенная, установленные и рекомендованные модели. */
export function openModelsDialog(models) {
  if (openedDialog) return openedDialog;

  const body = html('<div class="md"></div>');
  const foot = html(
    '<div>' +
    `<button type="button" class="btn btn-ghost" data-act="import"${models.canManage ? '' : ' disabled'}>${icon('upload')}Добавить свою модель…</button>` +
    '<span class="md-foot-note">Файл .gguf с диска — он останется на своём месте</span>' +
    '<button type="button" class="btn btn-primary" data-act="close">Готово</button>' +
    '</div>');

  const progressText = (p) => (p.total
    ? `${Math.floor((p.received / p.total) * 100)} % · ${formatBytes(p.received)} из ${formatBytes(p.total)}`
    : formatBytes(p.received));
  const progressPct = (p) => (p.total ? Math.min(100, (p.received / p.total) * 100) : 0);

  const VARIANT = { cpu: 'для процессора', vulkan: 'с ускорением на видеокарте (Vulkan)', demo: 'демо-режим превью' };
  const engineText = (e) => (e.stage === 'extract' ? 'Распаковываем…'
    : e.total ? progressText(e) : e.received ? formatBytes(e.received) : 'Ищем свежую сборку на GitHub…');

  /** Скорость на этом компьютере (последние замеры) — строка для окна или ''. */
  function speedText() {
    const s = models.speed;
    if (!s.at || (!s.read && !s.write)) return '';
    const parts = [s.read ? `чтение запроса ~${s.read} ток/с` : '', s.write ? `ответ ~${String(s.write).replace('.', ',')} ток/с` : ''].filter(Boolean);
    return `Скорость на этом компьютере: ${parts.join(', ')}`;
  }

  /** Движок запуска моделей (llama.cpp): установка, обновление, удаление; где работает модель. */
  function engineSection() {
    const llm = models.llm, e = models.engine;
    // видеокарту находит встроенное распознавание речи (stt.rs) — с ней модели отвечают в разы быстрее
    const gpuName = models.stt.device || '';
    let main, side, progress = '', extra = '';
    if (models.demo) {
      main = `<span class="md-name">Демо-движок</span><span class="md-desc">Превью в браузере: ответы заготовлены заранее, настоящие модели работают в настольном приложении.</span>`;
      side = `<span class="md-state">${icon('check')}Включён</span>`;
    } else if (e) {
      main = `<span class="md-name">Устанавливаем llama.cpp</span><span class="md-desc">Сборка ${esc(VARIANT[e.variant] || e.variant)} — официальная, с GitHub</span>`;
      progress = `<span class="md-progress" data-engine-progress><span class="md-bar"><i style="width:${e.stage === 'extract' ? 100 : progressPct(e).toFixed(1)}%"></i></span><span class="md-ptext">${esc(engineText(e))}</span></span>`;
      side = `<button type="button" class="btn btn-quiet btn-sm" data-act="engine-cancel"${e.stage === 'extract' ? ' disabled' : ''}>Отмена</button>`;
    } else if (llm.ready) {
      const loaded = llm.loaded ? models.installed.find((m) => m.id === llm.loaded) : null;
      const where = !loaded ? '' : llm.gpu === true ? ' · на видеокарте' : llm.gpu === false ? ' · на процессоре' : '';
      const speed = speedText();
      main = `<span class="md-name">llama.cpp ${esc(llm.version || '')} <span class="pill">Установлен</span></span>` +
        `<span class="md-desc">Сборка ${esc(VARIANT[llm.variant] || llm.variant || '')}. Запускает модели прямо на этом компьютере.</span>` +
        (loaded ? `<span class="md-meta">В памяти: ${esc(loaded.name)}${where}</span>` : '') +
        (speed ? `<span class="md-meta">${esc(speed)}</span>` : '') +
        (llm.variant === 'vulkan' && loaded && llm.gpu === false ? '<span class="md-meta">Видеокарта не запустилась — модель работает на процессоре.</span>' : '');
      const toGpu = llm.variant === 'cpu' && gpuName;
      side = (loaded ? `<button type="button" class="btn btn-quiet btn-sm" data-act="engine-unload">Выгрузить</button>` : '') +
        (toGpu ? '' : `<button type="button" class="btn btn-ghost btn-sm" data-act="engine-install" data-variant="${esc(llm.variant || 'cpu')}">${icon('refresh')}Обновить</button>`) +
        (toGpu ? '' : `<button type="button" class="icon-btn" data-act="engine-switch" data-tip="${llm.variant === 'vulkan' ? 'Переключить на сборку для процессора' : 'Переключить на сборку для видеокарты'}" aria-label="Сменить сборку">${icon(llm.variant === 'vulkan' ? 'cpu' : 'spark')}</button>`) +
        `<button type="button" class="icon-btn" data-act="engine-remove" data-tip="Удалить движок" aria-label="Удалить движок">${icon('trash')}</button>`;
      // сборка для процессора, а видеокарта есть — предлагаем ускорение заметно, а не значком
      if (toGpu) {
        extra = `<div class="md-row"><span class="md-icon">${icon('spark')}</span>
          <span class="md-main"><span class="md-name">Ускорить на видеокарте <span class="pill">Рекомендуем</span></span>
          <span class="md-desc">Найдена видеокарта: ${esc(gpuName)}. Сборка для неё читает запросы в десятки раз быстрее, а отвечает в несколько раз быстрее; модель живёт в памяти видеокарты.</span></span>
          <span class="md-side"><button type="button" class="btn btn-primary btn-sm" data-act="engine-install" data-variant="vulkan">${icon('download')}Перейти</button></span>
        </div>`;
      }
    } else {
      main = `<span class="md-name">llama.cpp <span class="pill">Нужен для ответов</span></span>` +
        '<span class="md-desc">Движок, который запускает модели на этом компьютере. Скачивается один раз с GitHub (официальная сборка, ≈ 25–40 МБ).</span>' +
        (gpuName ? `<span class="md-meta">Найдена видеокарта: ${esc(gpuName)} — рекомендуем сборку для неё: ответы в разы быстрее.</span>` : '');
      const cpuBtn = `<button type="button" class="btn ${gpuName ? 'btn-ghost' : 'btn-primary'} btn-sm" data-act="engine-install" data-variant="cpu"${models.canManage ? '' : ' disabled'}>${gpuName ? '' : icon('download')}Для процессора</button>`;
      const gpuBtn = `<button type="button" class="btn ${gpuName ? 'btn-primary' : 'btn-ghost'} btn-sm" data-act="engine-install" data-variant="vulkan"${models.canManage ? '' : ' disabled'} data-tip="Быстрее, если есть видеокарта с поддержкой Vulkan (NVIDIA, AMD, Intel)">${gpuName ? icon('download') : ''}Для видеокарты</button>`;
      side = gpuName ? gpuBtn + cpuBtn : cpuBtn + gpuBtn;
    }
    // модель наготове: загружается после запуска приложения, начала промптов читаются заранее
    const keep = llm.ready && !models.demo && !e
      ? `<div class="md-row"><span class="md-icon">${icon('refresh')}</span>
        <span class="md-main"><span class="md-name">Держать модель наготове</span>
        <span class="md-desc">Модель загружается сразу после запуска приложения и заранее читает общие инструкции — первый ответ не ждёт загрузки, а каждый следующий начинается за секунды. Занимает память, пока приложение открыто.</span></span>
        <span class="md-side"><button type="button" class="btn btn-ghost btn-sm" data-act="llm-keep" aria-haspopup="menu" data-tip="Загружать модель заранее">${models.keepReady ? 'Включено' : 'Выключено'}${icon('chevron', 'i m-chev')}</button></span>
      </div>`
      : '';
    return `<section class="md-section"><div class="md-head"><span>Движок запуска</span>${llm.ready && !models.demo ? '<span>работает без интернета</span>' : ''}</div><div class="md-list">
      <div class="md-row md-engine"><span class="md-icon">${icon('cpu')}</span><span class="md-main">${main}${progress}</span><span class="md-side">${side}</span></div>${extra}${keep}
    </div></section>`;
  }

  function sttSection() {
    const s = models.stt;
    const state = !s.ready ? `<span class="md-state muted">${models.canManage ? 'Не встроена в эту сборку' : 'В настольном приложении'}</span>`
      : s.preparing ? '<span class="md-state muted"><span class="spinner"></span>Готовим к работе…</span>'
        : s.error ? `<span class="md-state muted" data-tip="${esc(s.error)}">${icon('info')}Не запустилась</span>`
          : `<span class="md-state">${icon('check')}Встроена</span>`;
    const where = s.ready && models.canManage && !s.error
      ? `<span class="md-meta">${s.device ? `Работает на видеокарте: ${esc(s.device)}` : 'Работает на процессоре'}</span>`
      : s.error ? `<span class="md-meta" title="${esc(s.error)}">${esc(s.error)}</span>` : '';
    // вычитка надиктованного выбранной моделью (в превью — вместе с демо-диктовкой)
    const polish = s.ready || models.demo
      ? `<div class="md-row"><span class="md-icon">${icon('spark')}</span>
        <span class="md-main"><span class="md-name">Вычитка моделью</span>
        <span class="md-desc">После диктовки выбранная модель исправляет ошибочно распознанные слова, знаки препинания и запинки, не переписывая текст.${models.selected ? '' : ' Работает, когда выбрана модель.'}</span></span>
        <span class="md-side"><button type="button" class="btn btn-ghost btn-sm" data-act="stt-polish" aria-haspopup="menu" data-tip="Вычитка надиктованного текста">${models.sttPolish ? 'Включена' : 'Выключена'}${icon('chevron', 'i m-chev')}</button></span>
      </div>`
      : '';
    const lang = s.ready
      ? `<button type="button" class="btn btn-ghost btn-sm" data-act="stt-lang" aria-haspopup="menu" data-tip="Язык, на котором вы диктуете">${esc(models.sttLangs[models.sttLang])}${icon('chevron', 'i m-chev')}</button>`
      : '';
    // громкость компьютера на время записи — только в настольном приложении
    const duck = s.ready
      ? `<div class="md-row"><span class="md-icon">${icon('music')}</span>
        <span class="md-main"><span class="md-name">Тише во время записи</span>
        <span class="md-desc">Пока вы диктуете, звук компьютера (музыка, видео) вдвое тише — потом громкость возвращается.</span></span>
        <span class="md-side"><button type="button" class="btn btn-ghost btn-sm" data-act="stt-duck" aria-haspopup="menu" data-tip="Громкость на время голосового ввода">${models.sttDuck ? 'Вдвое тише' : 'Не менять'}${icon('chevron', 'i m-chev')}</button></span>
      </div>`
      : '';
    return `<section class="md-section"><div class="md-head"><span>Голосовой ввод</span>${s.ready ? '<span>transcribe.cpp · работает без интернета</span>' : ''}</div><div class="md-list">
      <div class="md-row"><span class="md-icon">${icon('mic')}</span>
        <span class="md-main"><span class="md-name">${esc(s.model || s.name)} <span class="pill">Обязательная</span></span>
        <span class="md-desc">${esc(s.desc)}</span>${where}</span>
        <span class="md-side">${state}${lang}</span>
      </div>${polish}${duck}</div></section>`;
  }

  function installedSection() {
    const list = models.installed.filter((m) => m.kind === 'llm');
    const sel = models.selected;
    const rows = list.map((m) => {
      const on = !!sel && sel.id === m.id;
      const own = m.source === 'import';
      const meta = m.missing ? 'Файл не найден — верните его на место или уберите модель из списка'
        : `${formatBytes(m.size)} · ${own ? 'своя модель' : 'скачана'}`;
      return `<div class="md-row${on ? ' on' : ''}"><span class="md-icon">${icon('cpu')}</span>
        <span class="md-main"><span class="md-name">${esc(m.name)}${on ? ' <span class="pill solid">Используется</span>' : ''}</span>
        <span class="md-meta" title="${esc(m.path)}">${esc(meta)}</span></span>
        <span class="md-side">${!on && !m.missing ? `<button type="button" class="btn btn-ghost btn-sm" data-act="use" data-id="${esc(m.id)}">Использовать</button>` : ''}
        <button type="button" class="icon-btn" data-act="remove" data-id="${esc(m.id)}" data-tip="${own ? 'Убрать из списка' : 'Удалить'}" aria-label="${own ? 'Убрать из списка' : 'Удалить'}">${icon('trash')}</button></span>
      </div>`;
    }).join('');
    return `<section class="md-section"><div class="md-head"><span>Установленные</span>${list.length ? `<span>${list.length}</span>` : ''}</div>
      <div class="md-list">${rows || '<div class="md-empty">Пока нет установленных моделей — скачайте рекомендованную ниже или добавьте свой файл .gguf</div>'}</div></section>`;
  }

  function catalogSection() {
    const rows = models.catalog.map((c) => {
      const p = models.progress(c.id);
      let side;
      if (models.isInstalled(c.id)) side = `<span class="md-state">${icon('check')}Установлена</span>`;
      else if (p) side = `<button type="button" class="btn btn-quiet btn-sm" data-act="cancel" data-id="${esc(c.id)}">Отмена</button>`;
      else side = `<button type="button" class="btn btn-ghost btn-sm" data-act="download" data-id="${esc(c.id)}"${models.canManage ? '' : ' disabled'}>${icon('download')}Скачать</button>`;
      const progress = p
        ? `<span class="md-progress"><span class="md-bar"><i style="width:${progressPct(p).toFixed(1)}%"></i></span><span class="md-ptext">${progressText(p)}</span></span>`
        : '';
      return `<div class="md-row" data-row="${esc(c.id)}"><span class="md-icon">${icon('spark')}</span>
        <span class="md-main"><span class="md-name">${esc(c.name)}${c.tag ? ` <span class="pill">${esc(c.tag)}</span>` : ''}</span>
        <span class="md-desc">${esc(c.desc)}</span>
        <span class="md-meta">${formatBytes(c.size)} · от ${c.ram} ГБ оперативной памяти</span>${progress}</span>
        <span class="md-side">${side}</span>
      </div>`;
    }).join('');
    return `<section class="md-section"><div class="md-head"><span>Рекомендованные</span><span>GGUF · Q4_K_M · Hugging Face</span></div>
      <div class="md-list">${rows}</div></section>`;
  }

  function render() {
    const note = models.canManage ? ''
      : `<div class="md-note">${icon('info')}<span>Это превью интерфейса в браузере. Загрузка и подключение моделей работают в настольном приложении.</span></div>`;
    const scroll = body.parentElement ? body.parentElement.scrollTop : 0;
    body.innerHTML = note + engineSection() + sttSection() + installedSection() + catalogSection();
    if (body.parentElement) body.parentElement.scrollTop = scroll;
  }

  function updateEngineProgress() {
    const box = body.querySelector('[data-engine-progress]');
    const e = models.engine;
    if (!box || !e) { render(); return; }
    box.querySelector('.md-bar i').style.width = (e.stage === 'extract' ? 100 : progressPct(e)).toFixed(1) + '%';
    box.querySelector('.md-ptext').textContent = engineText(e);
  }

  // Прогресс загрузки обновляем точечно, чтобы не пересоздавать кнопку «Отмена» под курсором.
  function updateProgress(id) {
    const row = body.querySelector(`[data-row="${CSS.escape(id)}"]`);
    const p = models.progress(id);
    if (!row || !p) return;
    const bar = row.querySelector('.md-bar i');
    const text = row.querySelector('.md-ptext');
    if (!bar || !text) { render(); return; }
    bar.style.width = progressPct(p).toFixed(1) + '%';
    text.textContent = progressText(p);
  }

  const offs = [models.on(render), models.onProgress(updateProgress), models.onEngineProgress(updateEngineProgress), models.onSpeed(render)];
  const dlg = openDialog({
    title: 'Локальные модели',
    subtitle: 'Модели работают прямо на этом компьютере, без интернета. Если модели нет, ИИ-функции просто недоступны — остальное работает как обычно.',
    body,
    footer: foot,
    width: 720,
    className: 'modal-models',
    onClose: () => { offs.forEach((f) => f()); openedDialog = null; },
  });
  openedDialog = dlg;

  body.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const id = b.dataset.id;
    if (b.dataset.act === 'download') models.download(id);
    else if (b.dataset.act === 'cancel') models.cancel(id);
    else if (b.dataset.act === 'use') models.select(id);
    else if (b.dataset.act === 'engine-install') models.installEngine(b.dataset.variant || 'cpu');
    else if (b.dataset.act === 'engine-switch') models.installEngine(models.llm.variant === 'vulkan' ? 'cpu' : 'vulkan');
    else if (b.dataset.act === 'engine-cancel') models.cancelEngine();
    else if (b.dataset.act === 'engine-unload') models.unload();
    else if (b.dataset.act === 'stt-lang') {
      openMenu(b, Object.entries(models.sttLangs).map(([code, label]) => ({
        label, checked: models.sttLang === code, onSelect: () => { models.sttLang = code; },
      })), { placement: 'bottom', align: 'end' });
    }
    else if (b.dataset.act === 'stt-polish') {
      openMenu(b, [
        { label: 'Включена', checked: models.sttPolish, onSelect: () => { models.sttPolish = true; } },
        { label: 'Выключена', checked: !models.sttPolish, onSelect: () => { models.sttPolish = false; } },
      ], { placement: 'bottom', align: 'end' });
    }
    else if (b.dataset.act === 'llm-keep') {
      openMenu(b, [
        { label: 'Включено', checked: models.keepReady, onSelect: () => { models.keepReady = true; } },
        { label: 'Выключено — загружать по первому запросу', checked: !models.keepReady, onSelect: () => { models.keepReady = false; } },
      ], { placement: 'bottom', align: 'end' });
    }
    else if (b.dataset.act === 'stt-duck') {
      openMenu(b, [
        { label: 'Вдвое тише', checked: models.sttDuck, onSelect: () => { models.sttDuck = true; } },
        { label: 'Не менять громкость', checked: !models.sttDuck, onSelect: () => { models.sttDuck = false; } },
      ], { placement: 'bottom', align: 'end' });
    }
    else if (b.dataset.act === 'engine-remove') {
      const ok = await confirmDialog({ title: 'Удалить движок?', text: 'Модели останутся на месте, но отвечать они не смогут, пока движок не будет установлен снова.', ok: 'Удалить' });
      if (ok) models.removeEngine();
    }
    else if (b.dataset.act === 'remove') {
      const m = models.installed.find((x) => x.id === id);
      if (!m) return;
      const own = m.source === 'import';
      const ok = await confirmDialog(own
        ? { title: 'Убрать модель из списка?', text: `«${m.name}» больше не будет доступна в приложении. Сам файл останется на месте: ${m.path}`, ok: 'Убрать' }
        : { title: 'Удалить модель?', text: `Файл модели «${m.name}» (${formatBytes(m.size)}) будет удалён с диска. Её можно будет скачать заново.`, ok: 'Удалить' });
      if (ok) models.remove(id);
    }
  });

  foot.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'import') models.importFile();
    else if (b.dataset.act === 'close') dlg.close();
  });

  render();
  return dlg;
}
