/* OmniArchive — нижняя ИИ-панель: текст, вложения (файлы и фото), голосовой ввод и выбор модели.
 * Видна во всех разделах. Отправленное сообщение уходит каркасу (onSubmit): тот отдаёт его
 * открытому разделу или подписчикам. Если никто не принял — текст и вложения остаются в поле.
 * Во время записи голоса кнопки меняются: на месте «+» — «Отменить запись» (Esc), на месте
 * микрофона — «Закончить и распознать» (Shift+Enter, текст остаётся в поле), на месте отправки —
 * «Распознать и отправить» (Enter): сообщение уходит сразу, вместе с текстом поля и вложениями.
 * Пока вы говорите, текст появляется в поле по фразам (черновик); по окончании вся запись
 * распознаётся ещё раз целиком, а выбранная модель вычитывает текст (dictation.js).
 */
import { esc, html, formatBytes } from '../core/util.js';
import { icon } from '../core/icons.js';
import { toast, openMenu, hasOverlay } from './ui.js';
import { startRecording } from './recorder.js';
import { openModelPicker } from './models-ui.js';
import { joinDraft, freshFrom, insertDictation, shouldPolish, polishMessages, polishTokens, cleanPolished, acceptPolish } from './dictation.js';

const MAX_FILES = 20;
const MAX_REC_SEC = 120;       // предел одной голосовой записи
const MAX_INPUT_H = 208;       // поле растёт до ~8 строк, дальше прокрутка
const POLISH_TIMEOUT = 20000;  // вычитка дольше — остаётся распознанный текст
const VOCABULARY = ['OmniArchive'];

export function createComposer({ host, models, onSubmit, openModels, dropRoute = () => null }) {
  host.innerHTML = `
    <div class="cmp-above"></div>
    <form class="composer" novalidate>
      <div class="cmp-files" hidden></div>
      <div class="cmp-row">
        <button type="button" class="cmp-btn" data-act="attach" data-tip="Прикрепить файлы или фото" aria-label="Прикрепить файлы или фото" aria-haspopup="menu">${icon('plus')}</button>
        <div class="cmp-field">
          <textarea class="cmp-input" rows="1" placeholder="Спросите что-нибудь, надиктуйте или прикрепите файлы" aria-label="Сообщение для ИИ"></textarea>
          <div class="cmp-live" hidden aria-live="polite"></div>
          <div class="cmp-rec" hidden><span class="rec-dot"></span><canvas class="rec-wave"></canvas><span class="rec-time">0:00</span></div>
          <div class="cmp-busy" hidden><span class="spinner"></span><span class="busy-text">Распознаём речь…</span></div>
        </div>
        <button type="button" class="cmp-model" data-act="model" aria-haspopup="menu"><span class="m-dot"></span><span class="m-name">Без модели</span>${icon('chevron', 'i m-chev')}</button>
        <button type="button" class="cmp-btn" data-act="mic">${icon('mic')}</button>
        <button type="submit" class="cmp-send" disabled>${icon('send')}</button>
      </div>
    </form>
    <div class="dock-hint"></div>
    <input type="file" multiple hidden data-pick="files">
    <input type="file" multiple accept="image/*" hidden data-pick="photos">`;

  const $ = (s) => host.querySelector(s);
  const form = $('.composer');
  const input = $('.cmp-input');
  const filesBox = $('.cmp-files');
  const recBox = $('.cmp-rec');
  const liveBox = $('.cmp-live');
  const busyBox = $('.cmp-busy');
  const busyText = $('.busy-text');
  const wave = $('.rec-wave');
  const recTime = $('.rec-time');
  const attachBtn = $('[data-act="attach"]');
  const modelBtn = $('[data-act="model"]');
  const modelName = $('.m-name');
  const micBtn = $('[data-act="mic"]');
  const sendBtn = $('.cmp-send');
  const hint = $('.dock-hint');
  const pickFiles = $('[data-pick="files"]');
  const pickPhotos = $('[data-pick="photos"]');
  const above = $('.cmp-above');

  // Место над панелью (например, быстрый ответ модели) поднимается вместе с полем, когда оно растёт.
  new ResizeObserver(() => host.style.setProperty('--cmp-h', form.offsetHeight + 'px')).observe(form);

  // rec: null | 'starting' | запись; busy: false | 'recognize' | 'polish'; send — распознанное сразу отправить
  const state = { files: [], rec: null, busy: false, send: false };
  let seq = 0, lastRec = null, lastHint = '';

  // ───────── текст ─────────
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, MAX_INPUT_H) + 'px';
  }

  // набор в поле: фоновые запросы к модели подождут, а простаивавшая модель прогреется, пока вы печатаете
  input.addEventListener('input', () => { autosize(); refresh(); models.activity(); });
  input.addEventListener('focus', () => models.touch());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  // вставка картинки или файлов из буфера обмена (скриншот, скопированный файл)
  input.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd || !cd.files.length || [...cd.types].includes('text/plain')) return;
    e.preventDefault();
    addFiles([...cd.files]);
  });

  function insertText(text) {
    const s = input.selectionStart == null ? input.value.length : input.selectionStart;
    const e = input.selectionEnd == null ? s : input.selectionEnd;
    const before = input.value.slice(0, s);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    input.setRangeText(pad + text, s, e, 'end');
    autosize();
    refresh();
    input.focus();
  }

  // ───────── вложения ─────────
  const extOf = (name) => {
    const m = /\.([^.]{1,8})$/.exec(name);
    return m ? m[1].toUpperCase() : 'Файл';
  };

  function addFiles(list) {
    let added = 0, over = false;
    for (const file of list) {
      if (state.files.some((f) => f.file.name === file.name && f.file.size === file.size && f.file.lastModified === file.lastModified)) continue;
      if (state.files.length >= MAX_FILES) { over = true; break; }
      const isImage = /^image\//.test(file.type);
      state.files.push({ id: ++seq, file, url: isImage ? URL.createObjectURL(file) : null });
      added++;
    }
    if (over) toast(`Можно прикрепить не больше ${MAX_FILES} файлов`);
    if (added) { renderFiles(); refresh(); input.focus(); }
  }

  function removeFile(id) {
    const i = state.files.findIndex((f) => f.id === id);
    if (i < 0) return;
    const [f] = state.files.splice(i, 1);
    if (f.url) URL.revokeObjectURL(f.url);
    renderFiles();
    refresh();
  }

  function renderFiles() {
    filesBox.hidden = !state.files.length;
    filesBox.innerHTML = state.files.map((f) => {
      const name = esc(f.file.name);
      const x = `<button type="button" class="att-x" data-remove="${f.id}" aria-label="Убрать ${name}">${icon('x')}</button>`;
      return f.url
        ? `<div class="att att-img" title="${name}"><img src="${f.url}" alt="${name}">${x}</div>`
        : `<div class="att" title="${name}"><span class="att-icon">${icon('file')}</span>` +
          `<span class="att-text"><span class="att-name">${name}</span>` +
          `<span class="att-meta">${esc(extOf(f.file.name))} · ${formatBytes(f.file.size)}</span></span>${x}</div>`;
    }).join('');
  }

  filesBox.addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]');
    if (b) removeFile(Number(b.dataset.remove));
  });

  attachBtn.addEventListener('click', () => {
    if (state.rec) { cancelRec(); return; }   // во время записи на месте «+» — отмена записи
    openMenu(attachBtn, [
      { icon: 'paperclip', label: 'Файлы', sub: 'Документы, таблицы, архивы', onSelect: () => pickFiles.click() },
      { icon: 'image', label: 'Фото и изображения', onSelect: () => pickPhotos.click() },
    ], { placement: 'top', align: 'start' });
  });

  for (const pick of [pickFiles, pickPhotos]) {
    pick.addEventListener('change', () => { addFiles([...pick.files]); pick.value = ''; });
  }

  // Перетаскивание файлов в окно. Элементы с [data-dropzone] (например, область Проводника)
  // принимают файлы сами — панель их не перехватывает. Над областью, которую раздел занял через
  // ctx.acceptDrops (dropRoute вернёт её), файлы уходят разделу; иначе — во вложения панели.
  const overlay = html(
    '<div class="drop" aria-hidden="true"><div class="drop-box"><span class="drop-icon"></span>' +
    '<div class="drop-title"></div><div class="drop-sub"></div></div></div>');
  document.body.appendChild(overlay);
  const ATTACH = { icon: 'paperclip', title: 'Отпустите, чтобы прикрепить', text: 'Файлы и фото попадут во вложения ИИ-панели' };
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  const inZone = (e) => !!(e.target.closest && e.target.closest('[data-dropzone]'));
  let dropShown = null;
  function showDrop(target) {
    overlay.classList.toggle('on', !!target);
    if (!target || target === dropShown) return;
    dropShown = target;
    overlay.querySelector('.drop-icon').innerHTML = icon(target.icon || 'paperclip');
    overlay.querySelector('.drop-title').textContent = target.title;
    overlay.querySelector('.drop-sub').textContent = target.text || '';
  }

  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    if (inZone(e)) { showDrop(null); return; }
    e.preventDefault();
    const route = dropRoute(e.target);
    const off = !route && (state.rec || state.busy);
    e.dataTransfer.dropEffect = off ? 'none' : 'copy';
    showDrop(off ? null : route || ATTACH);
  });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) showDrop(null); });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    showDrop(null);
    if (inZone(e)) return;
    e.preventDefault();                       // иначе окно откроет файл вместо приложения
    const route = dropRoute(e.target);
    // DataTransfer доступен только во время события — отдаём его сразу
    if (route) { try { route.onDrop(e.dataTransfer); } catch (err) { console.error(err); } return; }
    if (!state.rec && !state.busy) addFiles([...e.dataTransfer.files]);
  });

  // ───────── голосовой ввод ─────────
  // levels — последние значения громкости для волны (обрезаются), peak — максимум за всю запись
  let levels = [], peak = 0, raf = 0, recT0 = 0;
  // пока идёт запись, звук компьютера вдвое тише (настройка — «Локальные модели» → «Голосовой ввод»)
  let ducked = false;
  const unduck = () => { if (ducked) { ducked = false; models.duck(false); } };
  // диктовка: base — текст поля до записи, [start, end) — куда встанет надиктованное,
  // committed / partial — черновик (закреплённые фразы и текущая), live — поток распознавания
  let dict = null, polishCtrl = null;

  /** Черновик в поле: текст поля вокруг (приглушён), закреплённые фразы и текущая фраза. */
  function renderLive() {
    if (!dict) return;
    const before = dict.base.slice(0, dict.start), after = dict.base.slice(dict.end);
    const text = joinDraft(dict.committed, dict.partial);
    const lead = before && text && !/\s$/.test(before) ? ' ' : '';
    const tail = after && text && /^[\p{L}\p{N}]/u.test(after) ? ' ' : '';
    const hint = state.rec === 'starting' ? 'Включаем микрофон…' : 'Говорите — текст появится здесь';
    // только что услышанное в текущей фразе — отдельно: оно проявляется (.lv-new)
    const p = dict.partial || '';
    const from = freshFrom(dict.shown, p);
    dict.shown = p;
    const partial = esc(p.slice(0, from)) + (from < p.length ? `<span class="lv-new">${esc(p.slice(from))}</span>` : '');
    liveBox.innerHTML =
      (before ? `<span class="lv-ctx">${esc(before)}</span>${lead}` : '') +
      (dict.committed ? `<span class="lv-text">${esc(dict.committed)}</span>` : '') +
      (dict.committed && p ? ' ' : '') +
      (p ? `<span class="lv-tail">${partial}</span>` : '') +
      (!text && state.rec ? `<span class="lv-hint">${hint}</span>` : '') +
      '<span class="lv-end"></span>' +
      (after ? `${tail}<span class="lv-ctx">${esc(after)}</span>` : '');
    // место диктовки — в поле зрения
    const end = liveBox.querySelector('.lv-end');
    if (end && end.offsetTop > liveBox.scrollTop + liveBox.clientHeight - 26) liveBox.scrollTop = end.offsetTop - liveBox.clientHeight + 26;
  }

  /** Надиктованный текст — в поле, курсор после него. */
  function applyDictation(d, text) {
    const base = input.value === d.base ? d : { base: input.value, start: input.value.length, end: input.value.length };
    const { value, caret } = insertDictation(base.base, base.start, base.end, text);
    input.value = value;
    input.setSelectionRange(caret, caret);
    autosize();
  }

  /** Вернуть текст до вычитки (из уведомления). */
  function revertPolish(polished, original) {
    const i = input.value.lastIndexOf(polished);
    if (i < 0) return;
    input.setRangeText(original, i, i + polished.length, 'end');
    autosize();
    refresh();
    input.focus();
  }

  const canPolish = (text, send) => models.sttPolish && !!models.selected && models.llm.ready && shouldPolish(text, { send });

  // начало запроса вычитки (её системный текст) движок читает заранее — при прогреве модели
  models.registerPrefix('polish', () => (models.sttPolish ? { messages: polishMessages('', VOCABULARY).slice(0, 1) } : null));

  /** Вычитка моделью → исправленный текст или null (модели нет, Esc, долго, переписала текст). */
  async function polish(text) {
    const ctrl = new AbortController();
    polishCtrl = ctrl;
    const timer = setTimeout(() => ctrl.abort(), POLISH_TIMEOUT);
    try {
      const r = await models.chat({
        messages: polishMessages(text, VOCABULARY), maxTokens: polishTokens(text), temperature: 0.1, think: false, signal: ctrl.signal, label: 'вычитка',
      });
      if (r.stopped) return null;
      const out = cleanPolished(r.text, text);
      if (!acceptPolish(text, out)) { console.info('Вычитка отклонена: модель изменила слишком много', { text, out }); return null; }
      return out;
    } catch (err) {
      console.warn('Вычитка не удалась', err);
      return null;
    } finally {
      clearTimeout(timer);
      if (polishCtrl === ctrl) polishCtrl = null;
    }
  }

  function sizeWave() {
    const r = wave.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    wave.width = Math.max(1, Math.round(r.width * d));
    wave.height = Math.max(1, Math.round(r.height * d));
  }

  function drawWave() {
    const c = wave.getContext('2d'), W = wave.width, H = wave.height, d = window.devicePixelRatio || 1;
    c.clearRect(0, 0, W, H);
    c.fillStyle = 'rgba(236, 236, 236, 0.85)';
    const bw = 2 * d, step = 4 * d, n = Math.floor(W / step);
    for (let i = 0; i < n; i++) {
      const v = levels[levels.length - n + i];
      const h = Math.max(2 * d, v == null ? 0 : Math.min(1, Math.sqrt(v) * 2.4) * H);
      c.fillRect(W - (n - i) * step, (H - h) / 2, bw, h);
    }
  }

  function startVisuals() {
    levels = [];
    recT0 = performance.now();
    sizeWave();
    window.addEventListener('resize', sizeWave);
    const loop = () => {
      drawWave();
      const s = Math.floor((performance.now() - recT0) / 1000);
      recTime.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  function stopVisuals() {
    cancelAnimationFrame(raf);
    raf = 0;
    window.removeEventListener('resize', sizeWave);
  }

  function micError(err) {
    const n = err && err.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') {
      return /Windows/.test(navigator.userAgent)
        ? 'Нет доступа к микрофону — разрешите его в параметрах Windows: Конфиденциальность → Микрофон'
        : 'Нет доступа к микрофону — разрешите его в настройках системы (Конфиденциальность → Микрофон)';
    }
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Микрофон не найден — подключите его и попробуйте снова';
    if (n === 'NotReadableError') return 'Микрофон занят другим приложением';
    return 'Не удалось включить микрофон';
  }

  async function startRec() {
    if (state.rec || state.busy) return;
    state.rec = 'starting';
    peak = 0;
    const s = input.selectionStart == null ? input.value.length : input.selectionStart;
    const e = input.selectionEnd == null ? s : input.selectionEnd;
    const d = { base: input.value, start: s, end: e, committed: '', partial: '', live: null };
    dict = d;
    refresh();
    try {
      // текст по ходу речи: распознавание подключается в фоне, звук до этого копится
      if (models.sttStreaming) {
        try {
          d.live = models.sttStream({
            onText: (ev) => {
              if (dict !== d || !state.rec) return;
              d.committed = ev.committed || '';
              d.partial = ev.partial || '';
              renderLive();
            },
          });
        } catch (err) {
          console.error(err);
        }
      }
      const live = d.live;
      const rec = await startRecording({
        maxSeconds: MAX_REC_SEC,
        // пока вы говорите, фон ждёт, а модель прогревается — вычитка её не ждёт
        onLevel: (v) => { if (v > peak) peak = v; levels.push(v); if (levels.length > 1200) levels.splice(0, 400); models.activity(); },
        onLimit: () => { toast('Достигнут предел записи — 2 минуты'); finishRec(); },
        onChunk: live ? (pcm) => live.push(pcm) : null,
      });
      if (state.rec !== 'starting' || dict !== d) { rec.cancel(); if (live) live.cancel(); return; }   // отменили, пока включался микрофон
      state.rec = rec;
      if (models.sttDuck) { ducked = true; models.duck(true); }
      models.activity();
      refresh();
      startVisuals();
    } catch (err) {
      console.error(err);
      if (d.live) d.live.cancel();
      if (dict === d) dict = null;
      state.rec = null;
      refresh();
      toast(micError(err));
    }
  }

  function cancelRec() {
    const rec = state.rec;
    state.rec = null;
    unduck();
    stopVisuals();
    if (rec && rec !== 'starting') rec.cancel();
    if (dict && dict.live) dict.live.cancel();
    dict = null;          // поле остаётся таким, каким было до записи
    refresh();
  }

  /** Закончить запись: итоговый текст (вся запись целиком), вычитка моделью — и в поле у курсора.
   *  send — сразу отправить сообщение (текст поля вместе с распознанным и вложения); если речь не
   *  распознана, ничего не уходит. */
  async function finishRec({ send = false } = {}) {
    const rec = state.rec;
    const d = dict;
    if (!rec || rec === 'starting' || !d) return;
    state.rec = null;
    unduck();               // вы уже договорили — громкость возвращается сразу, не дожидаясь распознавания
    stopVisuals();
    state.busy = 'recognize';
    state.send = send;
    refresh();
    // громкость за всю запись (levels хранит только последние ~40 с для волны): совсем тихую
    // запись не распознаём — скорее всего, выбран не тот микрофон
    const loudest = peak;
    let heard = false;
    try {
      const { wav, seconds } = await rec.stop();
      const drop = () => { if (d.live) d.live.cancel(); };
      if (seconds < 0.5) { drop(); toast('Запись слишком короткая — попробуйте ещё раз'); return; }
      if (loudest < 0.004) { drop(); toast('Не слышно речи — проверьте, что выбран нужный микрофон'); return; }
      let text = '';
      if (d.live) {
        try {
          text = await d.live.finish();
        } catch (err) {
          console.error('Диктовка по ходу речи не удалась — распознаём запись целиком', err);
          text = await models.transcribe(wav);
        }
      } else {
        text = await models.transcribe(wav);
      }
      text = String(text || '').trim();
      if (!text) { toast('Речь не распознана — попробуйте ещё раз'); return; }
      d.committed = text;
      d.partial = '';
      renderLive();
      let final = text;
      if (canPolish(text, send)) {
        state.busy = 'polish';
        refresh();
        final = (await polish(text)) || text;
      }
      applyDictation(d, final);
      heard = true;
      if (final !== text && !send) {
        toast('Текст вычитан моделью', { action: 'Вернуть', onAction: () => revertPolish(final, text) });
      }
    } catch (err) {
      toast((err && err.message) || String(err) || 'Не удалось распознать речь');
    } finally {
      if (dict === d) dict = null;
      state.busy = false;
      state.send = false;
      refresh();
      input.focus();
    }
    if (send && heard) submit();
  }

  // микрофон включает запись, а во время записи он — «Закончить и распознать» (без отправки)
  micBtn.addEventListener('click', () => (state.rec ? finishRec() : startRec()));

  // во время записи: Enter — распознать и отправить, Shift+Enter — только распознать, Esc — отменить;
  // зажатый Enter (повтор) ничего не делает — иначе запись ушла бы, едва начавшись.
  // Во время вычитки Esc оставляет распознанный текст как есть.
  document.addEventListener('keydown', (e) => {
    if (hasOverlay()) return;
    if (state.busy === 'polish' && e.key === 'Escape') { e.preventDefault(); if (polishCtrl) polishCtrl.abort(); return; }
    if (!state.rec) return;
    if (e.key === 'Escape') { e.preventDefault(); cancelRec(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) finishRec({ send: !e.shiftKey }); }
  });

  // ───────── модель и отправка ─────────
  const pickModel = () => openModelPicker(modelBtn, models, { onManage: openModels });
  modelBtn.addEventListener('click', pickModel);

  hint.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]');
    if (!a) return;
    if (a.dataset.act === 'models') openModels();
    else if (a.dataset.act === 'pick') pickModel();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.rec) finishRec({ send: true });   // во время записи кнопка отправки — «Распознать и отправить»
    else submit();
  });

  function submit() {
    if (state.busy || state.rec) return;
    const text = input.value.trim();
    if (!text && !state.files.length) return;
    const payload = { text, files: state.files.map((f) => f.file), model: models.selected, at: Date.now() };
    if (onSubmit(payload)) clear();
  }

  function clear() {
    input.value = '';
    autosize();
    for (const f of state.files) if (f.url) URL.revokeObjectURL(f.url);
    state.files = [];
    renderFiles();
    refresh();
  }

  // ───────── отрисовка состояния ─────────
  function setTip(el, text, kbd) {
    el.dataset.tip = text;
    el.setAttribute('aria-label', text);
    if (kbd) el.dataset.kbd = kbd; else delete el.dataset.kbd;
  }

  function renderHint() {
    const m = models.selected;
    let h;
    if (state.rec) h = '<span class="rec-dot sm"></span>Идёт запись · <kbd>Enter</kbd> — отправить, <kbd>Shift</kbd>+<kbd>Enter</kbd> — распознать без отправки, <kbd>Esc</kbd> — отменить';
    else if (state.busy === 'polish') h = `${icon('spark', 'i hint-i')}Модель «${esc(m ? m.name : '')}» исправляет ошибки распознавания и знаки препинания · <kbd>Esc</kbd> — оставить как есть`;
    else if (state.busy) h = 'Распознавание речи на этом компьютере…';
    else if (m && !models.llm.ready) h = `Модель «${esc(m.name)}» выбрана, но движок запуска не установлен · <button type="button" class="hint-link" data-act="models">Установить</button>`;
    else if (m) h = `${icon('spark', 'i hint-i')}Модель «${esc(m.name)}» работает локально · <kbd>Shift</kbd>+<kbd>Enter</kbd> — новая строка`;
    else if (!models.installed.some((x) => x.kind === 'llm' && !x.missing)) h = 'ИИ-функции недоступны: локальная модель не установлена · <button type="button" class="hint-link" data-act="models">Установить</button>';
    else h = 'ИИ-функции недоступны: модель не выбрана · <button type="button" class="hint-link" data-act="pick">Выбрать</button>';
    if (h !== lastHint) { hint.innerHTML = h; lastHint = h; }
  }

  function renderModel() {
    const m = models.selected;
    modelBtn.classList.toggle('has-model', !!m);
    modelName.textContent = m ? m.name : 'Без модели';
    modelBtn.dataset.tip = m ? `Модель: ${m.name}` : 'Модель не выбрана — ИИ-функции недоступны';
  }

  function refresh() {
    const rec = !!state.rec, busy = !!state.busy, starting = state.rec === 'starting';
    const dictating = !!dict && (rec || busy);
    form.classList.toggle('recording', rec);
    form.classList.toggle('busy', busy);
    form.classList.toggle('dictating', dictating);
    liveBox.hidden = !dictating;
    if (dictating) renderLive();
    recBox.hidden = !rec || starting;
    busyBox.hidden = !busy;
    if (busy) {
      busyText.textContent = state.busy === 'polish' ? 'Вычитываем…'
        : state.send ? 'Распознаём и отправляем…' : 'Распознаём…';
    }
    input.readOnly = busy || rec;
    attachBtn.disabled = busy;              // во время записи это «Отменить запись» — доступна и пока включается микрофон
    modelBtn.disabled = rec || busy;
    micBtn.disabled = busy || starting;     // «Закончить» — когда запись уже идёт
    if (rec !== lastRec) {
      lastRec = rec;
      // во время записи: на месте «+» — отмена, на месте микрофона — «Закончить и распознать»
      // (текст остаётся в поле), на месте отправки — «Распознать и отправить»
      attachBtn.innerHTML = icon(rec ? 'x' : 'plus');
      micBtn.innerHTML = icon(rec ? 'check' : 'mic');
      micBtn.classList.toggle('on', rec);
      if (rec) attachBtn.removeAttribute('aria-haspopup');
      else attachBtn.setAttribute('aria-haspopup', 'menu');
      setTip(attachBtn, rec ? 'Отменить запись' : 'Прикрепить файлы или фото', rec ? 'Esc' : '');
      setTip(micBtn, rec ? 'Закончить и распознать' : 'Голосовой ввод', rec ? 'Shift+Enter' : '');
      setTip(sendBtn, rec ? 'Распознать и отправить' : 'Отправить', 'Enter');
    }
    sendBtn.disabled = busy || starting || (!rec && !input.value.trim() && !state.files.length);
    renderModel();
    renderHint();
  }

  models.on(() => { renderModel(); renderHint(); });
  refresh();

  return {
    insertText,
    addFiles,
    focus: () => input.focus(),
    /** Контейнер над панелью: раздел кладёт туда свою карточку (например, быстрый ответ модели). */
    above,
  };
}
