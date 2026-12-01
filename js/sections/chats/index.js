/* OmniArchive · Чаты с ИИ (раздел 3) — диалоги с локальными моделями, плагины и история запросов.
 *
 * В открытом разделе ИИ-панель внизу — поле ввода текущего чата: ответ модели печатается в главной
 * области, справа — «Новый чат», «Плагины», «История» и список сохранённых чатов. Временный чат не
 * сохраняется. Команды, адресованные другим разделам («сохрани в проводник», «…заметку»), чат
 * пропускает к ним.
 * В остальных разделах вопрос, который не взял ни один раздел, получает быстрый ответ модели прямо
 * над ИИ-панелью (quick.js). Любой запрос ИИ-панели из других разделов попадает в «Историю» —
 * последние 10 пар «вопрос — ответ»: для команд ответ — то, что сообщил выполнивший их раздел.
 * Быстрые ответы и «История» работают с запуска приложения — их включает init.
 */
import { createBus, plural } from '../../core/util.js';
import { createStore } from './store.js';
import { createPlugins } from './plugins.js';
import { createQuick } from './quick.js';
import { createActions, APP_TOOL } from './actions.js';
import { ASSISTANT_BASE, ASSISTANT_SYSTEM, PLAIN_SYSTEM, contextLine, withContext, stripToolText, readingPct } from './prompts.js';
import { toPlain } from './markdown.js';
import { isStatsCommand } from '../stats/intents.js';
import {
  uid, newChat, newMessage, titleFrom, cleanTitle, chatTitle, buildContext, readAttachment, answerOf,
  statsOf, fileName, extForLang, htmlTitle, norm,
} from './model.js';

let svc = null;

export default {
  styles: ['css/sections/chats.css'],

  init(ctx) {
    svc = createService(ctx);
    ctx.share(svc.links);       // чаты для вложений задач в Планах
    // начало всех быстрых ответов и чатов (инструмент app_command и системный текст) движок читает
    // заранее, при прогреве модели, — запросы читают только своё (prompts.js)
    if (ctx.models && ctx.models.registerPrefix) {
      ctx.models.registerPrefix('assistant', () => ({ messages: [{ role: 'system', content: ASSISTANT_SYSTEM }], tools: [APP_TOOL] }));
    }
    // последняя очередь ИИ-панели: сообщение, которое не взял ни один раздел, — вопрос модели
    ctx.on('unhandled', (p) => svc.onUnhandled(p));
    // журнал всех запросов и уведомления разделов — для «Истории»
    ctx.on('request', (p) => svc.onRequest(p));
    ctx.on('toast', (t) => svc.onToast(t));
    return svc.load();
  },

  // окно раздела — отдельным модулем: при запуске работают только службы (init),
  // а ui.js каркас подгружает в простое (preload) или при первом открытии
  preload: () => import('./ui.js'),

  async mount(root, ctx) {
    const { createView } = await import('./ui.js');
    const view = createView(root, ctx, svc);
    svc.bindView(view);
    return {
      show() { svc.quick.hide(); view.show(); },
      hide() { view.hide(); },
      onSubmit: (p) => svc.onSectionSubmit(p),
    };
  },
};

const HISTORY_MAX = 10;
const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка');
// начало слова; \b в JS не работает с кириллицей
const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');
/** Команды, адресованные другим разделам, — их чат пропускает (см. docs/DEVELOPMENT.md). То, что не взял
 *  ни один раздел, всё равно вернётся в открытый чат последней очередью ('unhandled'): например,
 *  «разбей задачу X на подзадачи», если задачи X нет в Планах, — ответит модель в чате. */
const FOREIGN = W('проводник|хранилищ|заметк|термин|словар|архив(?:е|у|а|ом)?(?![\\p{L}\\d])|архивир|задач|подзадач|дедлайн|канбан|планировщик|напомни|запланиру|не\\s+забу(?:дь|ть)');
/** «Обнови выжимку группы …» — общая выжимка группы Архива. */
const ARCHIVE_SUMMARY = /(?:выжимк|сводк)[\s\S]*(?:групп|категори)|(?:групп|категори)[\s\S]*(?:выжимк|сводк)/i;

function createService(ctx) {
  const bus = createBus();
  const store = createStore(ctx.desktop, { onError: (e) => ctx.toast(`Чаты: не удалось сохранить — ${errText(e)}`) });
  const plugins = createPlugins(store, ctx.models);
  const history = createHistory(store, bus);
  const actions = createActions(ctx);   // модель выполняет просьбы в разделах (app_command)
  const jobs = new Map();                 // id чата → { ctrl, msg }
  const toasts = [];                      // последние уведомления разделов: { section, text, at }
  const watching = new Map();             // id записи «Истории» → { by, until }
  let view = null, pending = [];

  const emit = (type, data) => bus.emit(type, data);

  /** Показать в разделе (до первого открытия — запомнить). */
  function reveal(opts) {
    ctx.navigate('chats');
    if (view) view.reveal(opts); else pending.push(opts);
  }

  // ───────── диалоги ─────────
  function save(chat) {
    if (!chat || chat.temp || !chat.messages.length) return;
    store.put(chat);
  }

  /** Режим плагина у чата (переводчик, программист…) или null. */
  function chatMode(chat) {
    const mode = chat.mode && plugins.get(chat.mode);
    return mode && mode.mode && plugins.installed(mode.id) ? mode : null;
  }

  /** Системный текст чата: в обычном — тот же, что у быстрых ответов (начало из кэша движка),
   *  в режиме плагина — его инструкции; plain — запасной путь без инструментов. Дата — в contextLine. */
  function systemPrompt(chat, { plain = false } = {}) {
    const mode = chatMode(chat);
    if (mode) return `${ASSISTANT_BASE}\n\n${mode.mode.system}`;
    return plain ? PLAIN_SYSTEM : ASSISTANT_SYSTEM;
  }

  /** Инструменты модели: в обычном чате — действия в приложении; в режимах (перевод, код…) — нет. */
  function chatTools(chat) {
    return chatMode(chat) ? undefined : actions.tools();
  }

  /** Отправить сообщение в чат (черновик сохранится с первым сообщением). */
  async function send(chat, { text = '', files = [] } = {}) {
    if (jobs.has(chat.id)) stop(chat.id);
    const user = newMessage('user', { text: String(text).trim() });
    if (files.length) user.files = files.slice(0, 10).map((f) => ({ name: f.name, size: f.size, type: f.type || '' }));
    chat.messages.push(user);
    if (!chat.title) chat.title = titleFrom(user.text) || titleFrom((user.files || []).map((f) => f.name).join(', ')) || '';
    chat.updated = Date.now();
    save(chat);
    emit('chat', { chat });
    if (files.length) {
      user.reading = true;
      emit('chat', { chat });
      user.files = await Promise.all(files.slice(0, 10).map(readAttachment));
      delete user.reading;
      save(chat);
    }
    return generate(chat);
  }

  /** Ответ модели на последнее сообщение пользователя. */
  async function generate(chat) {
    const model = ctx.ai.model;
    const ai = newMessage('assistant', { status: 'streaming', phase: 'waiting', model: model ? model.name : '' });
    chat.messages.push(ai);
    const ctrl = new AbortController();
    jobs.set(chat.id, { ctrl, msg: ai });
    emit('chat', { chat });
    emit('busy', { chat });

    const think = !!chat.think;
    const reserve = think ? 3072 : 2048;
    const tools = chatTools(chat);
    // начало запроса — как у быстрых ответов (из кэша движка); дата — в начале последнего сообщения
    const contextFor = ({ textOnly = false, plain = false } = {}) => withContext(
      buildContext(chat.messages.slice(0, -1), { system: systemPrompt(chat, { plain }), ctx: ctx.ai.engine.ctx || 8192, reserve }),
      contextLine({ place: 'chat', textOnly: textOnly || plain }));
    let lastSave = Date.now();
    try {
      // textOnly — ответ текстом с тем же началом промпта; plain — запасной путь без инструментов
      const talk = ({ textOnly = false, plain = false } = {}) => ctx.ai.chat({
        messages: contextFor({ textOnly, plain }), maxTokens: reserve, temperature: think ? 0.6 : 0.7, think, signal: ctrl.signal,
        tools: plain ? undefined : tools, toolChoice: textOnly ? 'none' : undefined, label: 'чат',
        onStatus: (s) => { ai.phase = s; emit('delta', { chat, msg: ai }); },
        onProgress: (pr) => {
          if (ai.text) return;
          const pct = readingPct(pr);
          ai.pct = pct;
          ai.phase = pct == null ? 'generating' : 'prompt';
          emit('delta', { chat, msg: ai });
        },
        onDelta: ({ text, reasoning }) => {
          ai.text = textOnly ? stripToolText(text) : text;
          ai.reasoning = reasoning;
          ai.phase = 'writing';
          emit('delta', { chat, msg: ai });
          if (Date.now() - lastSave > 3000) { lastSave = Date.now(); save(chat); }
        },
      });
      let r = await talk();
      ai.text = r.text;
      // модель решила действовать в приложении: команда — разделу, его ответ — в сообщение
      if (!r.stopped && r.toolCalls && r.toolCalls.length) {
        ai.phase = 'acting';
        emit('delta', { chat, msg: ai });
        const prior = chat.messages.slice(0, -1);
        const userText = ([...prior].reverse().find((m) => m.role === 'user') || {}).text || '';
        // предыдущие реплики чата: о чём шла речь и какие разделы уже действовали («удали её», «да»)
        const earlier = prior.slice(0, prior.map((m) => m.role).lastIndexOf('user')).slice(-12);
        const recent = earlier.map((m) => (m.role === 'user' ? { q: m.text || '' } : { q: '', by: m.by || [] }));
        const done = await actions.run(r.toolCalls, { userText, recent });
        if (done.by.length) ai.by = done.by;
        if (done.retry) {
          // действие оказалось не к месту — обычный ответ текстом
          ai.phase = 'generating';
          r = await talk({ textOnly: !!tools });
          ai.text = stripToolText(r.text);
          if (!answerOf({ text: ai.text }) && !r.stopped && tools) {
            r = await talk({ plain: true });
            ai.text = stripToolText(r.text);
          }
        } else {
          ai.text = [String(r.text || '').trim(), done.text].filter(Boolean).join('\n\n');
        }
      }
      ai.reasoning = r.reasoning || '';
      delete ai.pct;
      ai.status = r.stopped ? 'stopped' : 'done';
      if (r.finish === 'length') ai.cut = true;
      const st = statsOf(r.timings);
      if (st) ai.stats = st;
    } catch (e) {
      ai.status = 'error';
      ai.error = errText(e);
    }
    if (!ai.reasoning) delete ai.reasoning;
    delete ai.phase;
    if (jobs.get(chat.id) && jobs.get(chat.id).msg === ai) jobs.delete(chat.id);
    chat.updated = Date.now();
    save(chat);
    emit('delta', { chat, msg: ai, done: true });
    emit('busy', { chat });
    if (ai.status === 'done') autoTitle(chat);
  }

  function stop(chatId) {
    const j = jobs.get(chatId);
    if (j) j.ctrl.abort();
  }

  /** Ответить заново: последний ответ модели убирается и пишется снова. */
  function regenerate(chat) {
    if (jobs.has(chat.id)) return;
    const last = chat.messages[chat.messages.length - 1];
    if (last && last.role === 'assistant') chat.messages.pop();
    if (!chat.messages.length || chat.messages[chat.messages.length - 1].role !== 'user') return;
    generate(chat);
  }

  /** Название от модели после первого ответа (если пользователь не задал своё). */
  async function autoTitle(chat) {
    if (chat.temp || !chat.titleAuto || chat.titled || !ctx.ai.ready) return;
    const q = chat.messages.find((m) => m.role === 'user');
    const a = chat.messages.find((m) => m.role === 'assistant' && m.status === 'done');
    if (!q || !a) return;
    chat.titled = true;
    try {
      const prompt = 'Придумай короткое название (2–5 слов) для этого диалога. Ответь только названием, без кавычек и точки.\n\n' +
        `Диалог:\nПользователь: ${String(q.text || (q.files || []).map((f) => f.name).join(', ')).slice(0, 600)}\nАссистент: ${answerOf(a).slice(0, 600)}`;
      // в фоне: уступает вопросам пользователя и ждёт, пока он не печатает
      const t = cleanTitle(await ctx.ai.generate({ prompt, maxTokens: 24, temperature: 0.3, priority: 'background', label: 'название чата' }));
      if (t && chat.titleAuto) {
        chat.title = t;
        save(chat);
        emit('title', { chat });
      }
    } catch (e) { /* без названия от модели — останется первая фраза */ }
  }

  function rename(chat, title) {
    const t = String(title || '').trim().slice(0, 120);
    if (!t) return;
    chat.title = t;
    chat.titleAuto = false;
    save(chat);
    emit('title', { chat });
  }

  function pin(chat, value) {
    chat.pinned = !!value;
    save(chat);
    emit('title', { chat });
  }

  async function remove(chat) {
    stop(chat.id);
    if (chat.temp || !store.get(chat.id)) { emit('removed', { chat }); return; }
    try {
      await store.remove([chat.id]);
    } catch (e) {
      ctx.toast(`Не удалось удалить чат: ${errText(e)}`);
      return;
    }
    emit('removed', { chat });
    ctx.toast(`Чат «${chatTitle(chat)}» удалён`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => store.restore([chat.id]).then((back) => { if (back.length) reveal({ chatId: chat.id }); })
        .catch((e) => ctx.toast(`Не удалось вернуть: ${errText(e)}`)),
    });
  }

  /** Новый чат из пар «вопрос — ответ» (из «Истории» или быстрого ответа). */
  function chatFromPairs(pairs) {
    const chat = newChat({ think: false });
    for (const p of pairs) {
      chat.messages.push(newMessage('user', { text: p.q || '', files: p.files && p.files.length ? p.files.map((name) => ({ name, size: 0, type: '' })) : undefined }));
      chat.messages.push(newMessage('assistant', { text: p.a || '', status: 'done', model: p.model || '' }));
    }
    chat.title = titleFrom(pairs[0] && pairs[0].q) || 'Быстрый вопрос';
    save(chat);
    reveal({ chatId: chat.id });
    return chat;
  }

  // ───────── связи с другими разделами (плагины) ─────────
  function toNotes(text, title) {
    const file = new File([toPlain(text)], fileName(title, 'txt'), { type: 'text/plain' });
    const name = String(title || '').replace(/[«»"]/g, '').trim();
    if (!ctx.command({ text: `Сделай из этого заметку${name ? ` «${name}»` : ''}`, files: [file] })) ctx.toast('Раздел «Заметки» не принял ответ');
  }

  function toExplorer(text, name, type = 'text/plain') {
    const file = new File([text], name, { type });
    if (!ctx.command({ text: 'Сохрани это в проводник', files: [file] })) ctx.toast('Раздел «Проводник» не принял файл');
  }

  /** Имя файла для блока кода: <title> приложения, название чата или «Код». */
  function codeFileName(lang, code, chat) {
    const base = (lang === 'html' && htmlTitle(code)) || (chat && chat.title) || 'Код';
    return fileName(base, extForLang(lang));
  }

  // ───────── сообщения ИИ-панели ─────────
  /** Открытый раздел «Чаты»: сообщение — в текущий чат. Команды другим разделам пропускаем. */
  function onSectionSubmit(p) {
    const text = String(p.text || '');
    // «Я начал программировать», «Сколько я сегодня учился?» — Статистике (не возьмёт — вернётся сюда через 'unhandled')
    if (FOREIGN.test(text) || ARCHIVE_SUMMARY.test(text) || isStatsCommand(text)) return false;
    if (!ctx.ai.ready || !view) return false;
    view.submit(p);
    return true;
  }

  /** Сообщение, которое не взял ни один раздел. */
  function onUnhandled(p) {
    if (p.handled || p.internal || !ctx.ai.ready) return;
    if (p.section === 'chats') {
      if (!view) return;
      view.submit(p);
    } else {
      quick.ask(p);
    }
    p.handled = true;
  }

  function onToast(t) {
    toasts.push(t);
    if (toasts.length > 30) toasts.splice(0, toasts.length - 30);
    for (const [id, w] of watching) {
      if (Date.now() > w.until) { watching.delete(id); continue; }
      if (t.section === w.by) addAnswer(id, t.text);
    }
  }

  /** Ответ раздела на команду (его уведомления) — в «Историю». «…» — промежуточное, заменяется итоговым. */
  function addAnswer(id, text) {
    const e = history.get(id);
    if (!e) return;
    const parts = (e.a ? e.a.split('\n') : []).filter((x) => !/…$/.test(x));
    if (!parts.includes(text)) parts.push(text);
    history.update(id, { a: parts.slice(-3).join('\n') });
  }

  /** Любой отправленный запрос: команды, которые выполнили другие разделы, — в «Историю». */
  function onRequest(p) {
    if (!p.handled || p.internal || p.section === 'chats' || p.by === 'chats') return;
    const id = history.add({
      kind: 'command', q: String(p.text || '').trim(), files: (p.files || []).map((f) => f.name), section: p.section, by: p.by, a: '',
    });
    for (const t of toasts) if (t.at >= (p.at || 0) - 50 && t.section === p.by) addAnswer(id, t.text);
    watching.set(id, { by: p.by, until: Date.now() + 10000 });
  }

  const quick = createQuick(ctx, { history, actions, onContinue: (pairs) => { if (pairs.length) chatFromPairs(pairs); } });

  // ───────── чаты для ссылок из других разделов (ctx.share) ─────────
  const chatRef = (c) => {
    const n = c.messages.length;
    return {
      id: c.id, title: chatTitle(c), sub: `${n} ${plural(n, 'сообщение', 'сообщения', 'сообщений')}`, icon: 'chat',
      kind: 'chat', at: c.updated || c.created || 0, created: c.created || 0,
      text: [chatTitle(c), ...c.messages.slice(0, 8).map((m) => m.text || '')].join('\n').slice(0, 4000),
    };
  };
  const links = {
    title: 'Чаты с ИИ', icon: 'chat',
    get loaded() { return store.loaded; },
    items: () => store.all().filter((c) => !c.temp && c.messages.length).sort((a, b) => (b.updated || 0) - (a.updated || 0)).map(chatRef),
    get: (id) => { const c = store.get(id); return c ? chatRef(c) : null; },
    open: (id) => reveal({ chatId: id }),
    on: (fn) => store.on(fn),
  };

  return {
    store, plugins, history, quick, links,
    on: bus.on,
    async load() {
      try {
        await store.load();
      } catch (e) {
        console.error('чаты', e);
        ctx.toast(`Чаты: не удалось прочитать хранилище — ${errText(e)}`);
      }
      // ответы, оборвавшиеся при закрытии приложения, помечаем остановленными
      for (const c of store.all()) {
        const last = c.messages[c.messages.length - 1];
        if (last && last.status === 'streaming') { last.status = last.text ? 'stopped' : 'error'; if (!last.text) last.error = 'Ответ прервался — приложение было закрыто'; delete last.phase; }
      }
      for (const e of history.all()) {
        if (e.pending) history.update(e.id, { pending: false, a: e.a || 'Ответ прервался — приложение было закрыто', kind: e.a ? e.kind : 'error' });
      }
    },
    bindView(v) {
      view = v;
      const list = pending;
      pending = [];
      for (const o of list) v.reveal(o);
    },
    onSectionSubmit, onUnhandled, onRequest, onToast,
    send, stop, regenerate, rename, pin, remove, chatFromPairs,
    busy: (chatId) => jobs.has(chatId),
    anyBusy: () => jobs.size > 0,
    toNotes, toExplorer, codeFileName,
    /** Поиск по чатам: название и текст сообщений. */
    search(query) {
      const q = norm(query).trim();
      const list = store.all();
      return q ? list.filter((c) => norm(chatTitle(c)).includes(q) || c.messages.some((m) => norm(m.text).includes(q))) : list;
    },
  };
}

// ───────── «История»: последние 10 пар «вопрос — ответ» из ИИ-панели ─────────
function createHistory(store, bus) {
  const items = () => (store.doc('history', { items: [] }).items || []);
  const write = (list) => { store.setDoc('history', { items: list.slice(0, HISTORY_MAX) }); bus.emit('history'); };
  return {
    all: items,
    get: (id) => items().find((x) => x.id === id) || null,
    /** entry: { kind: 'ai' | 'command' | 'error', q, files, section, by?, model?, a, pending? } → id. */
    add(entry) {
      const e = { id: uid('h'), at: Date.now(), ...entry };
      write([e, ...items()]);
      return e.id;
    },
    update(id, patch) {
      if (!items().some((x) => x.id === id)) return;
      write(items().map((x) => (x.id === id ? { ...x, ...patch } : x)));
    },
    remove(id) { write(items().filter((x) => x.id !== id)); },
    clear() { write([]); },
  };
}
