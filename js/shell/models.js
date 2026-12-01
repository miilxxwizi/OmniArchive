/* OmniArchive — локальные модели: что установлено, что выбрано, загрузка, импорт и запуск.
 * Файлы моделей и их реестр ведёт нативная часть (src-tauri/src/models.rs), запуск — движок
 * llama.cpp (src-tauri/src/llm.rs), который скачивается по кнопке в окне «Локальные модели».
 * Без выбранной модели ИИ-функции отключены — разделы узнают об этом через ctx.ai.available;
 * генерировать текст можно, когда ещё и движок установлен (ctx.ai.ready).
 * В браузерном превью моделей нет; с ?demo в адресе есть демо-модель (models-demo.js).
 *
 * Скорость. Модель держится наготове: после запуска приложения она загружается в простое, и движок
 * заранее читает неизменные начала промптов разделов (registerPrefix → prepare → llm_warm) — запрос
 * пользователя читает только своё. Движок отвечает одному запросу за раз, поэтому у запросов есть
 * приоритет: то, чего ждёт пользователь, идёт сразу, а фоновое (названия, выжимки, прогрев) — только
 * в простое и уступает запросу пользователя (`priority: 'background'`).
 */
import { desktop } from '../core/desktop.js';
import { prefs, createBus } from '../core/util.js';
import { toast } from './ui.js';
import { CATALOG, STT_MODEL } from './models-catalog.js';
import { createDemo } from './models-demo.js';
import { createScheduler } from './models-queue.js';

const demo = !desktop && new URLSearchParams(location.search).has('demo') ? createDemo() : null;
let reqSeq = 0;
const nextId = () => `r${Date.now().toString(36)}${(++reqSeq).toString(36)}`;

/** Модель простаивала дольше — Windows мог вытеснить её из памяти: при наборе в ИИ-панели
 *  она заранее делает шаг генерации, и веса возвращаются, пока пользователь печатает. */
const STALE_MS = 5 * 60e3;
/** Рассуждения в тегах <think>…</think>, если движок их не отделил. */
const stripThink = (s) => String(s || '').replace(/<think>[\s\S]*?(?:<\/think>|$)/g, '').trim();

/** Языки голосового ввода. */
const STT_LANGS = { ru: 'Русский', en: 'English', auto: 'Определять по речи' };

/** Аргументы вызова инструмента: JSON-строка от движка → объект (или null, если модель ошиблась). */
function parseArgs(s) {
  if (s && typeof s === 'object') return s;
  try { const v = JSON.parse(String(s || '{}')); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}

export function createModels() {
  const bus = createBus();
  const st = {
    installed: [],                         // [{ id, name, kind, path, size, source, catalogId, missing }]
    selectedId: prefs.get('model', null),
    stt: { ready: false },
    llm: { ready: false, ctx: 8192 },      // движок запуска: { ready, version, variant, ctx, loaded }
    engine: null,                          // установка движка: { variant, stage, received, total }
    dir: '',
    downloads: new Map(),                  // id каталога → { received, total }
    loaded: false,
    speed: { read: 0, write: 0, at: 0 },   // замер на этом компьютере: чтение промпта и ответ, ток/с
  };
  const extra = [];                        // модели из плагинов (раздел «Чаты») — тоже можно скачать
  let listening = false;
  let duckChain = Promise.resolve(null);   // очередь вызовов «тише / вернуть громкость»
  const queue = createScheduler();         // запросы пользователя — сразу, фон — в простое
  const prefixes = new Map();              // id → () => { messages, tools }: начала промптов для прогрева
  let preparing = null;                    // идущий прогрев
  let lastLlm = 0;                         // когда движок последний раз что-то делал
  const changed = () => bus.emit('change');
  const known = (id) => CATALOG.find((c) => c.id === id) || extra.find((c) => c.id === id) || null;

  function upsert(entry) {
    const i = st.installed.findIndex((m) => m.id === entry.id);
    if (i >= 0) st.installed[i] = entry; else st.installed.push(entry);
  }

  function onProgress(p) {
    if (!p || !p.id) return;
    const item = known(p.id);
    const name = item ? item.name : p.id;
    if (p.error) {
      st.downloads.delete(p.id);
      changed();
      toast(`Не удалось скачать «${name}»: ${p.error}`);
    } else if (p.canceled) {
      st.downloads.delete(p.id);
      changed();
    } else if (p.done) {
      st.downloads.delete(p.id);
      if (p.entry) upsert(p.entry);
      if (p.entry && !api.selected) api.select(p.entry.id); else changed();
      toast(`Модель «${name}» установлена`);
    } else {
      const first = !st.downloads.has(p.id);
      st.downloads.set(p.id, { received: p.received, total: p.total });
      if (first) changed(); else bus.emit('progress', p.id);
    }
  }

  function onEngine(p) {
    if (!p || !p.stage) return;
    if (p.stage === 'download' || p.stage === 'extract') {
      const first = !st.engine || st.engine.stage !== p.stage;
      st.engine = { variant: p.variant, stage: p.stage, received: p.received || 0, total: p.total || 0 };
      if (first) changed(); else bus.emit('engine-progress');
      return;
    }
    st.engine = null;
    if (p.info) st.llm = p.info;
    changed();
    if (p.stage === 'done') {
      toast(`Движок запуска моделей установлен${st.llm.version ? ` (llama.cpp ${st.llm.version})` : ''}`);
      if (api.keepReady) api.prepare();
    } else if (p.stage === 'error') toast(`Не удалось установить движок: ${p.error}`);
  }

  // ───────── запросы к движку ─────────
  /** Скорость последнего запроса: в окно моделей и в консоль (так видно, помог ли кэш). */
  function noteSpeed(t, { label, priority, ms }) {
    if (!t) return;
    const read = t.prompt_n > 0 && t.prompt_ms > 0 ? t.prompt_n / (t.prompt_ms / 1000) : 0;
    const write = Number(t.predicted_per_second) || 0;
    // по паре токенов скорость неточна: чтение — от 64 токенов, ответ — от 16
    if (read && t.prompt_n >= 64) st.speed.read = Math.round(read);
    if (write && t.predicted_n >= 16) st.speed.write = Math.round(write * 10) / 10;
    st.speed.at = Date.now();
    bus.emit('speed');
    console.info(`модель · ${label || 'запрос'}${priority === 'background' ? ' (фон)' : ''}: прочитано ${t.prompt_n ?? '?'} ток.` +
      `, из кэша ${t.cache_n ?? 0}, первое слово через ${ms} мс, ответ ${t.predicted_n ?? 0} ток. (${write ? write.toFixed(1) : '—'} ток/с)`);
  }

  /** Состояние движка: загружена ли модель и где она работает (видеокарта или процессор). */
  async function refreshLlm() {
    if (!desktop || demo) return;
    try {
      const info = await desktop.invoke('llm_status');
      if (info && (info.loaded !== st.llm.loaded || info.gpu !== st.llm.gpu || info.ready !== st.llm.ready)) {
        st.llm = info;
        changed();
      }
    } catch (e) { /* обновится при следующем запросе */ }
  }

  /** Запрос к движку (или демо-модели) мимо очереди — его вызывают chat и generate. */
  function rawChat({ messages = [], maxTokens = 2048, temperature = 0.7, think = false, tools, toolChoice, onDelta, onStatus, onProgress, signal, label = '', priority = 'user' } = {}) {
    const m = api.selected;
    if (!m) return Promise.reject(new Error('Локальная модель не выбрана'));
    if (demo) return demo.chat({ messages, think, tools, toolChoice, onDelta, onStatus, onProgress, signal }).then((r) => ({ toolCalls: [], ...r, model: m }));
    if (!desktop || !st.llm.ready) return Promise.reject(new Error('Движок запуска моделей не установлен'));
    const id = nextId();
    const t0 = performance.now();
    let first = 0;
    return new Promise((resolve, reject) => {
      let text = '', reasoning = '', settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (signal) signal.removeEventListener('abort', abort);
        fn(value);
      };
      const abort = () => {
        desktop.invoke('llm_cancel', { id }).catch(() => {});
        // ответ останавливаем сразу, не дожидаясь движка
        finish(resolve, { text, reasoning, finish: 'stop', stopped: true, timings: null, model: m, toolCalls: [] });
      };
      const ch = desktop.channel((ev) => {
        if (settled || !ev) return;
        if (ev.kind === 'status') {
          if (onStatus) onStatus(ev.status);
        } else if (ev.kind === 'progress') {
          if (onProgress) onProgress({ processed: ev.processed || 0, total: ev.total || 0, cache: ev.cache || 0 });
        } else if (ev.kind === 'delta') {
          if (!first) first = performance.now();
          if (ev.content) text += ev.content;
          if (ev.reasoning) reasoning += ev.reasoning;
          if (onDelta) onDelta({ text, reasoning });
        } else if (ev.kind === 'done') {
          lastLlm = Date.now();
          markLoaded(m.id);
          noteSpeed(ev.timings, { label, priority, ms: Math.round((first || performance.now()) - t0) });
          finish(resolve, {
            text, reasoning, finish: ev.finish || '', stopped: !!ev.stopped, timings: ev.timings || null, model: m,
            toolCalls: (ev.toolCalls || []).map((c) => ({ name: c.name, arguments: parseArgs(c.arguments) })),
          });
        } else if (ev.kind === 'error') {
          finish(reject, new Error(ev.message || 'ошибка движка'));
        }
      });
      if (signal) {
        if (signal.aborted) { finish(resolve, { text, reasoning, finish: 'stop', stopped: true, timings: null, model: m, toolCalls: [] }); return; }
        signal.addEventListener('abort', abort, { once: true });
      }
      desktop.invoke('llm_chat', {
        id, model: m.id, messages, maxTokens, temperature, think, tools: tools && tools.length ? tools : null,
        toolChoice: toolChoice || null, onEvent: ch,
      }).catch((e) => finish(reject, new Error(String((e && e.message) || e))));
    });
  }

  /** Прогрев в движке: сервер с моделью и начала промптов (llm_warm). signal — вытеснение. */
  async function warmRaw(m, list, touch, signal) {
    if (signal && signal.aborted) return null;
    const id = nextId();
    const abort = () => desktop.invoke('llm_cancel', { id }).catch(() => {});
    if (signal) signal.addEventListener('abort', abort, { once: true });
    const t0 = performance.now();
    try {
      const r = await desktop.invoke('llm_warm', { id, model: m.id, prefixes: list, touch });
      lastLlm = Date.now();
      await refreshLlm();
      console.info(`модель · прогрев: начал промптов ${r.prefixes}, прочитано ${r.processed} ток., из кэша ${r.cached}, ` +
        `${Math.round(performance.now() - t0)} мс${touch ? ', веса в памяти' : ''}${r.stopped ? ' — уступил запросу' : ''}`);
      return r;
    } finally {
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  const api = {
    catalog: CATALOG,
    get stt() { return { ...STT_MODEL, ...st.stt }; },
    /** Движок запуска языковых моделей: { ready, version, variant, ctx, loaded }. */
    get llm() { return { ...st.llm }; },
    /** Идёт установка движка: { variant, stage: 'download' | 'extract', received, total } или null. */
    get engine() { return st.engine; },
    get installed() { return st.installed; },
    /** Выбранная модель или null (тогда ИИ-функции недоступны). */
    get selected() { return st.installed.find((m) => m.id === st.selectedId && !m.missing) || null; },
    /** Можно ли устанавливать модели (только в настольном приложении). */
    get canManage() { return !!desktop; },
    /** Демо-модель превью (адрес с ?demo). */
    get demo() { return !!demo; },
    get loaded() { return st.loaded; },
    get dir() { return st.dir; },

    on: (fn) => bus.on('change', fn),
    onProgress: (fn) => bus.on('progress', fn),
    onEngineProgress: (fn) => bus.on('engine-progress', fn),
    progress: (id) => st.downloads.get(id) || null,
    isInstalled: (catalogId) => st.installed.some((m) => m.catalogId === catalogId && !m.missing),

    /** Дополнительные модели для загрузки (плагины): [{ id, name, file, url, size }]. */
    addCatalog(items) {
      for (const it of items) if (it && it.id && !known(it.id)) extra.push(it);
    },

    select(id) {
      const was = st.selectedId;
      st.selectedId = id || null;
      prefs.set('model', st.selectedId);
      changed();
      // другая модель — загрузить её заранее, а не по первому запросу
      if (st.selectedId && st.selectedId !== was && st.loaded && api.keepReady) api.prepare();
    },

    async load() {
      if (demo) {
        st.installed = demo.models.slice();
        st.llm = { ready: true, ctx: 8192, version: 'демо', variant: 'demo' };
        if (!api.selected) st.selectedId = demo.models[0].id;
      } else if (desktop) {
        try {
          let r = await desktop.invoke('models_list');
          // скачанная модель из каталога, не попавшая в реестр (приложение закрыли, когда загрузка
          // заканчивалась), — вернуть в список, а не скачивать заново
          const files = new Set((r.files || []).map((f) => f.toLowerCase()));
          const orphans = [...CATALOG, ...extra].filter((c) => c.file && files.has(c.file.toLowerCase())
            && !(r.models || []).some((m) => m.id === c.id || String(m.path || '').toLowerCase().endsWith(c.file.toLowerCase())));
          if (orphans.length) {
            for (const c of orphans) await desktop.invoke('models_adopt', { id: c.id, name: c.name, file: c.file }).catch((e) => console.error('models_adopt', e));
            r = await desktop.invoke('models_list');
          }
          st.installed = r.models || [];
          st.stt = r.stt || st.stt;
          prepareStt();
          st.llm = r.llm || st.llm;
          st.dir = r.dir || '';
          st.downloads = new Map((r.downloads || []).map((d) => [d.id, { received: d.received, total: d.total }]));
          const inst = st.llm.installing;
          st.engine = inst ? { variant: inst.variant, stage: 'download', received: inst.received, total: inst.total } : null;
        } catch (e) {
          console.error('models_list', e);
        }
        if (!listening) {
          listening = true;
          desktop.listen('models:progress', (ev) => onProgress(ev.payload));
          desktop.listen('llm:engine', (ev) => onEngine(ev.payload));
          // распознавание речи готово / прогрелась видеокарта (stt.rs)
          desktop.listen('stt:status', (ev) => { if (ev.payload) { st.stt = ev.payload; changed(); } });
        }
      }
      st.loaded = true;
      changed();
    },

    async download(catalogId) {
      const item = known(catalogId);
      if (!item || !desktop || st.downloads.has(catalogId)) return;
      st.downloads.set(catalogId, { received: 0, total: item.size });
      changed();
      try {
        await desktop.invoke('models_download', { id: item.id, name: item.name, url: item.url, file: item.file });
      } catch (e) {
        st.downloads.delete(catalogId);
        changed();
        toast(`Не удалось начать загрузку «${item.name}»: ${e}`);
      }
    },

    async cancel(catalogId) {
      if (desktop) await desktop.invoke('models_cancel', { id: catalogId }).catch(() => {});
    },

    /** Своя модель: выбрать файл .gguf на диске. Файл остаётся на месте, приложение его запоминает. */
    async importFile() {
      if (!desktop) return null;
      let path;
      try {
        path = await desktop.openFile({
          multiple: false,
          directory: false,
          title: 'Выберите файл модели',
          filters: [{ name: 'Модели GGUF', extensions: ['gguf'] }],
        });
      } catch (e) {
        toast(`Не удалось открыть выбор файла: ${e}`);
        return null;
      }
      if (Array.isArray(path)) path = path[0];
      if (!path) return null;
      try {
        const entry = await desktop.invoke('models_import', { path });
        upsert(entry);
        if (!api.selected) api.select(entry.id); else changed();
        toast(`Модель «${entry.name}» добавлена`);
        return entry;
      } catch (e) {
        toast(`Не удалось добавить модель: ${e}`);
        return null;
      }
    },

    async remove(id) {
      if (!desktop) return;
      try {
        await desktop.invoke('models_remove', { id });
      } catch (e) {
        toast(`Не удалось удалить модель: ${e}`);
        return;
      }
      st.installed = st.installed.filter((m) => m.id !== id);
      if (st.llm.loaded === id) st.llm = { ...st.llm, loaded: null };
      if (st.selectedId === id) api.select(null); else changed();
    },

    // ───────── движок запуска (llama.cpp) ─────────
    /** Скачать и установить движок: 'cpu' — для процессора, 'vulkan' — с ускорением на видеокарте. */
    async installEngine(variant = 'cpu') {
      if (!desktop || st.engine) return;
      st.engine = { variant, stage: 'download', received: 0, total: 0 };
      changed();
      try {
        await desktop.invoke('llm_engine_install', { variant });
      } catch (e) {
        st.engine = null;
        changed();
        toast(`Не удалось начать установку движка: ${e}`);
      }
    },
    async cancelEngine() {
      if (desktop) await desktop.invoke('llm_engine_cancel').catch(() => {});
    },
    async removeEngine() {
      if (!desktop) return;
      try {
        st.llm = await desktop.invoke('llm_engine_remove');
      } catch (e) {
        toast(`Не удалось удалить движок: ${e}`);
      }
      changed();
    },
    /** Выгрузить модель из памяти (загрузится снова при следующем запросе). */
    async unload() {
      if (!desktop) return;
      try { st.llm = await desktop.invoke('llm_unload'); } catch (e) { /* уже выгружена */ }
      changed();
    },

    /**
     * Короткий ответ целиком: { prompt, system, maxTokens, temperature, priority, signal, label }
     * → Promise<string> (пустая строка — запрос отменили). priority: 'user' (по умолчанию) — ждёт
     * пользователь; 'background' — названия, выжимки: только в простое, уступает запросам пользователя.
     */
    generate({ prompt, system = '', maxTokens = 512, temperature = 0.3, priority = 'user', signal, label = '' } = {}) {
      if (!api.selected) return Promise.reject(new Error('Локальная модель не выбрана'));
      const run = async (sig) => {
        if (demo) return String(await demo.generate({ prompt, system }) || '');
        const messages = [];
        if (String(system || '').trim()) messages.push({ role: 'system', content: String(system) });
        messages.push({ role: 'user', content: String(prompt || '') });
        const r = await rawChat({ messages, maxTokens, temperature, think: false, signal: sig, label: label || 'текст', priority });
        return r.stopped ? '' : stripThink(r.text);
      };
      return priority === 'background' ? queue.background(run, { signal, stopped: () => '' }) : queue.foreground(() => run(signal));
    },

    /**
     * Диалог с выбранной моделью, ответ по частям.
     * { messages: [{ role: 'system' | 'user' | 'assistant', content }], maxTokens, temperature, think,
     *   tools — инструменты в формате OpenAI (модель может вызвать их вместо ответа текстом),
     *   toolChoice: 'none' — инструменты остаются в промпте (кэш), но ответ нужен текстом,
     *   onDelta({ text, reasoning }) — накопленный ответ и рассуждения, onStatus('loading' | 'generating'),
     *   onProgress({ processed, total, cache }) — ход чтения промпта (processed — вместе с кэшем),
     *   signal — AbortSignal для остановки, priority — 'user' | 'background' (см. generate), label — для журнала }
     * → Promise<{ text, reasoning, finish, stopped, timings, model, toolCalls: [{ name, arguments }] }>.
     */
    chat(opts = {}) {
      if (!api.selected) return Promise.reject(new Error('Локальная модель не выбрана'));
      if (opts.priority !== 'background') return queue.foreground(() => rawChat(opts));
      const stopped = () => ({ text: '', reasoning: '', finish: 'stop', stopped: true, timings: null, model: api.selected, toolCalls: [] });
      return queue.background((sig) => rawChat({ ...opts, signal: sig }), { signal: opts.signal, stopped });
    },

    // ───────── модель наготове ─────────
    /** Держать модель загруженной: после запуска приложения, смены модели и установки движка она
     *  загружается в простое, а начала промптов разделов читаются заранее. */
    get keepReady() { return prefs.get('llm.keep', true) !== false; },
    set keepReady(v) {
      prefs.set('llm.keep', !!v);
      changed();
      if (v) api.prepare();
    },

    /** Неизменное начало промптов раздела для прогрева: fn() → { messages: [системные…], tools }.
     *  Запросы раздела должны начинаться ровно так же — тогда движок читает только их продолжение. */
    registerPrefix(id, fn) {
      if (id && typeof fn === 'function') prefixes.set(id, fn);
    },

    /** Загрузить модель и прочитать начала промптов заранее (в фоне, уступает запросам пользователя).
     *  touch — ещё и шаг генерации: веса, вытесненные системой из памяти, вернутся. → Promise. */
    prepare({ touch = false } = {}) {
      const m = api.selected;
      if (!m || demo || !desktop || !st.llm.ready) return Promise.resolve(null);
      if (preparing) return preparing;
      const list = [];
      for (const fn of prefixes.values()) {
        try {
          const p = fn();
          if (p && Array.isArray(p.messages) && p.messages.length) list.push({ messages: p.messages, tools: p.tools && p.tools.length ? p.tools : null });
        } catch (e) { console.warn('начало промпта', e); }
      }
      preparing = queue.background((sig) => warmRaw(m, list, touch, sig), { warm: true })
        .catch((e) => { console.warn('прогрев модели', e); return null; })
        .finally(() => { preparing = null; });
      return preparing;
    },

    /** Пользователь начал набирать или говорить: если модель простаивала (или ещё не загружена),
     *  она прогревается, пока он печатает. Дёшево — можно звать на каждый ввод. */
    touch() {
      const m = api.selected;
      if (!m || demo || !desktop || !st.llm.ready || preparing) return;
      const loaded = st.llm.loaded === m.id;
      if (!loaded && !api.keepReady) return;           // модель не держим — грузим по запросу
      if (!loaded || Date.now() - lastLlm > STALE_MS) api.prepare({ touch: true });
    },

    /** Набор и диктовка в ИИ-панели: фоновые запросы подождут, модель прогреется. */
    activity() {
      queue.activity();
      api.touch();
    },

    /** Скорость на этом компьютере (последние замеры): { read, write, at } — ток/с. */
    get speed() { return { ...st.speed }; },
    onSpeed: (fn) => bus.on('speed', fn),

    /** Язык голосового ввода: 'ru', 'en' или 'auto' (определить по речи). */
    get sttLang() { return STT_LANGS[prefs.get('stt.lang', 'ru')] ? prefs.get('stt.lang', 'ru') : 'ru'; },
    set sttLang(v) { prefs.set('stt.lang', STT_LANGS[v] ? v : 'ru'); prepareStt(); changed(); },
    sttLangs: STT_LANGS,
    /** Модель распознавания для выбранного языка: русский — GigaAM-v3, другие — Whisper. */
    get sttModelName() {
      const l = api.sttLang;
      return l === 'ru' ? 'GigaAM-v3' : l === 'auto' ? 'Whisper и GigaAM-v3' : 'Whisper small';
    },

    /** Тише на время записи: пока идёт голосовой ввод, громкость компьютера вдвое ниже (audio.rs). */
    get sttDuck() { return prefs.get('stt.duck', true) !== false; },
    set sttDuck(v) { prefs.set('stt.duck', !!v); changed(); },
    /** Сделать звук компьютера тише (true) или вернуть (false). Вызовы идут строго по очереди:
     *  «вернуть» не обгонит «тише» у очень короткой записи. → { active, level } или null. */
    duck(on) {
      if (!desktop || (on && !api.sttDuck)) return duckChain;
      duckChain = duckChain.then(() => desktop.invoke('audio_duck', { on: !!on })).catch(() => null);
      return duckChain;
    },

    /** Вычитка надиктованного текста выбранной моделью (если она есть): исправить ошибки
     *  распознавания и знаки препинания, не переписывая текст (dictation.js). */
    get sttPolish() { return prefs.get('stt.polish', true) !== false; },
    set sttPolish(v) { prefs.set('stt.polish', !!v); changed(); },

    /** Текст появляется по ходу речи (диктовка через stt_stream_*). */
    get sttStreaming() { return !!demo || !!(desktop && st.stt.ready && st.stt.streaming); },

    /** Голосовой ввод: WAV → текст целиком через встроенное распознавание (stt.rs). */
    async transcribe(wav) {
      if (demo) return demo.sttStream().finish();
      if (!desktop) throw new Error('Распознавание речи работает в настольном приложении');
      if (!st.stt.ready) throw new Error('В эту сборку не встроено распознавание речи — переустановите приложение');
      const bytes = new Uint8Array(await wav.arrayBuffer());
      const text = await desktop.invoke('stt_transcribe', bytes, { headers: { 'x-lang': api.sttLang } });
      if (st.stt.preparing) { st.stt = { ...st.stt, preparing: false }; changed(); }
      return String(text || '');
    },

    /**
     * Диктовка по ходу речи. Возвращается сразу (движок подключается в фоне — звук до этого
     * копится): { push(pcm) — отсчёты 16 кГц (Float32Array), finish() → Promise<итоговый текст>,
     * cancel() }. onText({ committed, partial }) — черновик: закреплённые фразы и текущая.
     */
    sttStream({ onText } = {}) {
      if (demo) return demo.sttStream({ onText });
      if (!desktop || !st.stt.ready) throw new Error('Распознавание речи работает в настольном приложении');
      const ch = desktop.channel((ev) => { if (ev && ev.kind === 'text' && onText) onText(ev); });
      let id = null, closed = false, failed = null, queue = [], queued = 0, chain = Promise.resolve();
      const started = desktop.invoke('stt_stream_start', { lang: api.sttLang, onEvent: ch })
        .then((v) => { id = v; }, (e) => { failed = e; });
      // звук уходит пачками ~0,15 с: 16 бит, little-endian
      const send = () => {
        if (!queued || failed) return;
        const buf = new Int16Array(queued);
        let o = 0;
        for (const part of queue) {
          for (let i = 0; i < part.length; i++) {
            const s = Math.max(-1, Math.min(1, part[i]));
            buf[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
        }
        queue = []; queued = 0;
        chain = chain.then(() => started).then(() => {
          if (id != null && !failed) return desktop.invoke('stt_stream_push', new Uint8Array(buf.buffer), { headers: { 'x-stream': String(id) } });
          return null;
        }).catch((e) => { failed = failed || e; });
      };
      const timer = setInterval(send, 150);
      const stop = () => { closed = true; clearInterval(timer); };
      return {
        push(pcm) { if (!closed && pcm && pcm.length) { queue.push(pcm); queued += pcm.length; } },
        async finish() {
          stop();
          send();
          await chain;
          if (failed || id == null) throw new Error(String((failed && failed.message) || failed || 'диктовка не началась'));
          const text = await desktop.invoke('stt_stream_finish', { id });
          if (st.stt.preparing) { st.stt = { ...st.stt, preparing: false }; changed(); }
          return String(text || '');
        },
        cancel() {
          stop();
          queue = []; queued = 0;
          started.then(() => { if (id != null) desktop.invoke('stt_stream_cancel', { id }).catch(() => {}); });
        },
      };
    },
  };

  /** Модель распознавания выбранного языка — в память заранее, чтобы первая диктовка не ждала. */
  function prepareStt() {
    if (desktop && st.stt.ready) desktop.invoke('stt_prepare', { lang: api.sttLang }).catch((e) => console.warn('stt_prepare', e));
  }

  function markLoaded(id) {
    if (st.llm.loaded === id) return;
    st.llm = { ...st.llm, loaded: id };
    changed();
    refreshLlm();   // где работает модель — видеокарта или процессор
  }

  return api;
}
