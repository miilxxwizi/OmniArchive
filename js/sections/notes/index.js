/* OmniArchive · Заметки (раздел 2) — страницы в духе Notion, словарь терминов и командная работа.
 *
 * Заметки — карточки с названием и кратким описанием; страница собирается из блоков (текст,
 * заголовки, списки, задачи, таблицы, графики, картинки). Термины словаря подчёркиваются во всех
 * заметках и показывают значение; выделенный текст можно пояснить локальной моделью.
 * Командные пространства хранят общие заметки и чат и правятся вместе в реальном времени.
 * ИИ-панель понимает «Создай заметку про … и добавь туда список задач», «Сделай из этого заметку»
 * (с вложениями), «Найди все термины про Python», «Термин API — это …» — правилами (intents.js),
 * а с локальной моделью — ещё и её силами. «Создай заметку X» даёт только название: текст модель
 * пишет, когда его просят («опиши», «что такое …»), а «сделай подробнее», «добавь туда пример»
 * относятся к заметке, о которой только что шла речь (память разговора — focus).
 * Приём команд, файлов и командные пространства работают с запуска приложения — их включает init.
 */
import { plural } from '../../core/util.js';
import { createStore } from './store.js';
import { createTerms, createTermLayer, norm, stem } from './terms.js';
import { createNotesAI, NOTE_SYSTEM } from './ai.js';
import { createTeam } from './team.js';
import { parseCommand, dictatedWords, FORMAT_WORDS } from './intents.js';
import { noteFromCommand, noteFromFiles, blocksFromSpecs, describeBlocks } from './compose.js';
import { newNote, newBlock, displayTitle, bodyText, noteText, clone, isEmptyNote, excerpt } from './model.js';
import { takeDropped } from '../explorer/drop.js';

let svc = null;

export default {
  styles: ['css/sections/notes.css'],

  init(ctx) {
    svc = createService(ctx);
    ctx.share(svc.links);       // заметки для вложений задач в Планах
    // начало запросов «напиши / оформи / доработай заметку» движок читает заранее, при прогреве модели
    if (ctx.models && ctx.models.registerPrefix) ctx.models.registerPrefix('notes', () => ({ messages: [{ role: 'system', content: NOTE_SYSTEM }] }));
    ctx.acceptDrops({
      zones: ['notes'],
      icon: 'notes',
      title: 'Отпустите, чтобы сделать заметку',
      text: 'Фото станут картинками заметки, из документов возьмётся текст',
      onDrop: (dt) => svc.fromDrop(dt),
    });
    // команды из ИИ-панели в любом разделе (в открытых Заметках их получает onSubmit)
    ctx.on('submit', (p) => {
      if (!p.handled && p.section !== 'notes' && svc.command(p, false)) p.handled = true;
    });
    // ответил кто-то другой (раздел или модель) — разговор ушёл от последней заметки
    ctx.on('request', (p) => svc.onRequest(p));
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
      show() { view.show(); },
      hide() { view.hide(); },
      onSubmit: (p) => svc.command(p, true),
    };
  },
};

const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка');
const termsWord = (n) => `${n} ${plural(n, 'термин', 'термина', 'терминов')}`;
const FOCUS_TTL = 30 * 60e3;      // столько «помним» заметку, о которой шла речь, если её не видно на экране
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createService(ctx) {
  const store = createStore(ctx.desktop, { onError: (e) => ctx.toast(`Заметки: не удалось сохранить — ${errText(e)}`) });
  const terms = createTerms(store);
  const layer = createTermLayer(terms);
  const ai = createNotesAI(ctx);
  const team = createTeam({ store, desktop: ctx.desktop, toast: ctx.toast });
  let view = null, pending = [];

  /** Показать в разделе (до первого открытия — запомнить). */
  function reveal(opts) {
    ctx.navigate('notes');
    if (view) view.reveal(opts); else pending.push(opts);
  }

  // ───────── память разговора: о какой заметке речь ─────────
  // Последняя заметка, с которой работали: создали или дополнили через ИИ-панель, открыли или правили
  // в разделе. Пока после неё не ответил никто другой (другой раздел или модель), «сделай подробнее»,
  // «добавь туда пример», «исправь определение: …» относятся к ней. На экране — помним, пока она
  // открыта; иначе — полчаса.
  let focus = null;               // { id, at }
  const setFocus = (n) => { focus = n ? { id: n.id, at: Date.now() } : null; };
  function focusNote() {
    if (!focus) return null;
    const n = store.get(focus.id);
    if (!n) return null;
    const open = view && view.current();
    const onScreen = !!(open && open.note.id === n.id && ctx.isActive());
    return onScreen || Date.now() - focus.at < FOCUS_TTL ? n : null;
  }

  /** Заметка по названию: точное совпадение, иначе все слова запроса — по основам слов названия
   *  («заметку про дифференциацию» → «Дифференциация»). Из нескольких — недавняя. */
  function findNote(name) {
    const q = norm(name).replace(/[«»"“”„]/g, '').trim();
    if (!q) return null;
    const newest = (list) => list.slice().sort((a, b) => (b.updated || 0) - (a.updated || 0))[0] || null;
    const all = store.all();
    const exact = all.filter((n) => norm(displayTitle(n)) === q);
    if (exact.length) return newest(exact);
    const words = (s) => norm(s).split(/[^\p{L}\d]+/u).filter((w) => w.length > 1).map(stem);
    const qs = words(q);
    if (!qs.length) return null;
    const near = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
    return newest(all.filter((n) => { const ws = words(displayTitle(n)); return qs.every((s) => ws.some((w) => near(s, w))); }));
  }

  /** Дождаться, пока раздел откроет заметку в редакторе (после reveal). */
  async function editorFor(id) {
    for (let t = 0; t < 4000; t += 50) {
      const open = view && view.current();
      if (open && open.note.id === id) return open;
      await wait(50);
    }
    return null;
  }

  /** Заменить содержимое заметки целиком. Через редактор — так работают Ctrl+Z и командная работа;
   *  заметка открывается, чтобы было видно результат. → удалось ли. */
  async function replaceContent(n, blocks) {
    const fresh = blocks.map((b) => clone(b));
    let open = view && view.current();
    if (!(open && open.note.id === n.id) || !ctx.isActive()) {
      reveal({ noteId: n.id });
      open = await editorFor(n.id);
    }
    if (open && open.note.id === n.id) {
      if (open.editor.readOnly) return false;
      open.editor.replaceAll(fresh);
      return true;
    }
    if (n.space) return false;
    n.blocks = fresh;
    n.updated = Date.now();
    store.put(n);
    return true;
  }

  // ───────── названия от модели ─────────
  // Без модели название показывается по первой строке (deriveTitle). С моделью — через несколько
  // секунд после правок она придумывает короткое название, если пользователь не задал своё.
  const titleTimers = new Map();
  let titleQueue = Promise.resolve();
  function wantTitle(n) {
    if (!ai.ready || n.space || n.title) return false;
    const text = bodyText(n);
    if (text.length < 40) return false;
    if (n.autoBy === 'ai' && n.autoSig) {
      // заново — только если текст заметно вырос или сменилось начало
      const i = n.autoSig.indexOf(':');
      const oldLen = Number(n.autoSig.slice(0, i)) || 0;
      const grown = Math.abs(text.length - oldLen) >= Math.max(80, oldLen * 0.35);
      if (!grown && n.autoSig.slice(i + 1, i + 41) === text.slice(0, 40)) return false;
    }
    return true;
  }
  function scheduleTitle(n, delay = 4000) {
    clearTimeout(titleTimers.get(n.id));
    if (!wantTitle(n)) return;
    titleTimers.set(n.id, setTimeout(() => {
      titleTimers.delete(n.id);
      titleQueue = titleQueue.then(async () => {
        const cur = store.get(n.id);
        if (!cur || !wantTitle(cur)) return;
        const text = bodyText(cur);
        const t = await ai.title(text);
        if (!t || cur.title) return;
        cur.autoTitle = t;
        cur.autoBy = 'ai';
        cur.autoSig = `${text.length}:${text.slice(0, 120)}`;
        store.put(cur);
        const open = view && view.current();
        if (open && open.note === cur) open.editor.renderTitle();
      }).catch(() => {});
    }, delay));
  }
  ai.onChange(() => { if (ai.ready) store.all().forEach((n, i) => scheduleTitle(n, 1500 + i * 300)); });

  // ───────── создание заметок ─────────
  /** Куда класть новую заметку: открытое пространство (если с ним есть связь) или свои. */
  function targetSpace(inNotes) {
    const sp = inNotes && view ? view.spaceId : null;
    return sp && team.canEdit(sp) ? sp : null;
  }

  function createNote({ title, blocks }, inNotes) {
    const sp = targetSpace(inNotes);
    const data = { title: title || '', titleAuto: !title, blocks: blocks.length ? blocks : [newBlock('p')] };
    if (sp) {
      const n = team.createNote(sp, data);
      reveal({ note: clone(n), space: sp });
      return n;
    }
    const n = newNote(data);
    store.put(n);
    reveal({ noteId: n.id });
    scheduleTitle(n, 800);
    return n;
  }

  // «Создай заметку Дифференциация» — только название: ничего от себя не дописываем. Модель пишет,
  // только когда просят содержание («опиши», «что такое …», «подробно» — write), или оформляет
  // длинную диктовку — тогда без добавлений; короткую («…: море, горы, палатка») раскладывают правила.
  async function createFromCommand(cmd, text, inNotes) {
    const dictated = (cmd.specs || []).some((s) => s.type === 'text' || (s.items && s.items.length));
    const mode = cmd.write ? 'write' : dictated && dictatedWords(cmd) >= FORMAT_WORDS ? 'format' : '';
    // своя заметка — открывается сразу, текст модели появляется по ходу
    if (mode && ai.ready && !targetSpace(inNotes)) return writeNote(cmd, text, mode, inNotes);
    let made = null, silent = false;
    if (mode && ai.ready) {
      // в командном пространстве заметка уходит участникам целиком — ждём ответ модели
      const t = ctx.toast(mode === 'write' ? `Пишу заметку${cmd.title ? ` «${cmd.title}»` : ''}…` : 'Оформляю заметку…', { timeout: 600000 });
      try { made = await ai.compose(text, '', { mode, title: cmd.title }); } finally { if (t) t.close(); }
      silent = !made;
    }
    if (!made) made = noteFromCommand(cmd);
    const n = createNote({ title: cmd.title || made.title || '', blocks: made.blocks }, inNotes);
    setFocus(n);
    const name = `«${displayTitle(n)}»`;
    if (mode === 'write' && !ai.ready) {
      ctx.toast(`Создана заметка ${name}. Написать описание сможет локальная модель — сейчас она недоступна`, { action: 'Модели', onAction: () => ctx.ai.manage && ctx.ai.manage() });
    } else if (silent) {
      ctx.toast(`Создана заметка ${name} — модель не ответила, содержание можно попросить ещё раз: «Сделай подробнее»`);
    } else {
      const what = describeBlocks(made.blocks);
      ctx.toast(`Создана заметка ${name}${what ? ` — ${what}` : ''}`);
    }
  }

  /** Заметку пишет модель: она создаётся и открывается сразу, текст появляется по ходу ответа
   *  (editor.preview), итог кладётся одним шагом отмены. «Остановить» — оставить написанное. */
  async function writeNote(cmd, text, mode, inNotes) {
    const n = createNote({ title: cmd.title || '', blocks: [newBlock('p')] }, inNotes);
    setFocus(n);
    const ctrl = new AbortController();
    const t = ctx.toast(mode === 'write' ? `Пишу заметку${cmd.title ? ` «${cmd.title}»` : ''}…` : 'Оформляю заметку…',
      { timeout: 600000, action: 'Остановить', onAction: () => ctrl.abort() });
    const open = await editorFor(n.id);
    const ed = open && open.note.id === n.id && !open.editor.readOnly ? open.editor : null;
    let made = null;
    try {
      made = await ai.compose(text, '', {
        mode, title: cmd.title, signal: ctrl.signal,
        onPreview: ed ? (p) => ed.preview(p.blocks, cmd.title || p.title) : null,
      });
    } finally {
      if (t) t.close();
      if (ed) ed.preview(null);
    }
    const stopped = ctrl.signal.aborted;
    const empty = !made || !made.blocks.length;
    if (empty) made = noteFromCommand(cmd);
    const title = cmd.title || made.title || '';
    // итог — через редактор (Ctrl+Z, то же название тем же шагом); заметку закрыли — прямо в хранилище
    const cur = view && view.current();
    if (cur && cur.note.id === n.id && !cur.editor.readOnly) cur.editor.replaceAll(made.blocks, { title });
    else {
      const s = store.get(n.id);
      if (s) {
        s.blocks = made.blocks.map((b) => clone(b));
        if (title && !s.title) { s.title = title; s.titleAuto = false; }
        s.updated = Date.now();
        store.put(s);
      }
    }
    const saved = store.get(n.id) || n;
    if (!title) scheduleTitle(saved, 800);
    const name = `«${displayTitle(saved)}»`;
    if (stopped) ctx.toast(empty ? `Запись остановлена — заметка ${name} пока пустая` : `Заметка ${name}: запись остановлена, написанное сохранено`);
    else if (empty) ctx.toast(`Создана заметка ${name} — модель не ответила, содержание можно попросить ещё раз: «Сделай подробнее»`);
    else {
      const what = describeBlocks(made.blocks);
      ctx.toast(`Создана заметка ${name}${what ? ` — ${what}` : ''}`);
    }
  }

  /** «Сделай подробнее», «Добавь больше информации», «Сократи», «Исправь определение: …» —
   *  модель переписывает заметку по просьбе. note — уже найденная заметка (из appendTo). */
  async function refineNote(cmd, inNotes, note = null) {
    let n = note;
    if (!n && cmd.target) {
      n = findNote(cmd.target);
      if (!n) { ctx.toast(`Не нашёл заметку «${cmd.target}»`); return; }
    }
    if (!n) n = focusNote();
    if (!n) { ctx.toast('Какую заметку доработать? Например: «Распиши подробнее заметку Дифференциация»'); return; }
    setFocus(n);
    const name = `«${displayTitle(n)}»`;
    if (!ai.ready) {
      ctx.toast(`Дописывать и переписывать заметки умеет локальная модель — без неё ${name} не изменить`, { action: 'Модели', onAction: () => ctx.ai.manage && ctx.ai.manage() });
      return;
    }
    if (n.space && !team.canEdit(n.space)) { ctx.toast('Пространство этой заметки не в сети — изменить её нельзя'); return; }
    const ctrl = new AbortController();
    const t = ctx.toast(`Дорабатываю ${name}…`, { timeout: 600000, action: 'Остановить', onAction: () => ctrl.abort() });
    // своя заметка — на экране, новый текст виден по ходу (общую правят участники — её не трогаем до итога)
    let ed = null;
    if (!n.space) {
      let open = view && view.current();
      if (!(open && open.note.id === n.id) || !ctx.isActive()) { reveal({ noteId: n.id }); open = await editorFor(n.id); }
      if (open && open.note.id === n.id && !open.editor.readOnly) ed = open.editor;
    }
    let made = null;
    try {
      made = await ai.refine(n, cmd.raw, { signal: ctrl.signal, onPreview: ed ? (p) => ed.preview(p.blocks) : null });
    } finally {
      if (t) t.close();
      if (ed) ed.preview(null);
    }
    if (ctrl.signal.aborted) { ctx.toast(`Доработка остановлена — ${name} осталась как была`); return; }
    if (!made) { ctx.toast(`Модель не ответила — ${name} осталась как была. Попробуйте ещё раз`); return; }
    const before = clone(n.blocks);
    if (!(await replaceContent(n, made.blocks))) { ctx.toast(`${name} сейчас нельзя менять`); return; }
    setFocus(n);
    const verb = /сократ|короче|покороче|укороти|кратче/iu.test(cmd.raw) ? 'сокращена' : /подробн|больше|побольше|дополн|распиш|расширь|допиши|добавь/iu.test(cmd.raw) ? 'дополнена' : 'обновлена';
    const what = describeBlocks(made.blocks);
    ctx.toast(`Заметка ${name} ${verb}${what ? ` — ${what}` : ''}`, {
      action: 'Вернуть', timeout: 12000,
      onAction: () => replaceContent(n, before).then((ok) => ctx.toast(ok ? `${name}: прежний текст возвращён` : 'Не удалось вернуть прежний текст')),
    });
  }

  async function createFromFiles(files, text, cmd, inNotes) {
    if (!files.length) { ctx.toast('Прикрепите фото или документ к сообщению — и я сделаю из него заметку'); return; }
    const t = ctx.toast(files.length === 1 ? `Разбираю «${files[0].name}»…` : `Разбираю ${files.length} ${plural(files.length, 'файл', 'файла', 'файлов')}…`, { timeout: 4000 });
    let made;
    try {
      made = await noteFromFiles(files, store);
    } catch (e) {
      if (t) t.close();
      ctx.toast(`Не удалось сделать заметку: ${errText(e)}`);
      return;
    }
    // с моделью — оформление содержимого документов; фото остаются картинками заметки
    if (ai.ready && made.text) {
      const composed = await ai.compose(text || 'Сделай из этих материалов аккуратную заметку', made.text);
      if (composed) {
        const images = made.blocks.filter((b) => b.type === 'image');
        made = { ...made, title: composed.title || made.title, blocks: [...composed.blocks, ...images, newBlock('p')] };
      }
    }
    if (t) t.close();
    const title = (cmd && cmd.title) || made.title;
    const n = createNote({ title, blocks: made.blocks }, inNotes);
    setFocus(n);
    ctx.toast(`Создана заметка «${displayTitle(n)}» из ${made.sources.length === 1 ? `«${made.sources[0]}»` : `${made.sources.length} ${plural(made.sources.length, 'файла', 'файлов', 'файлов')}`}`);
  }

  /** «Добавь сюда …», «Добавь туда список задач: …», «Допиши в заметку про релиз …». */
  async function appendTo(cmd, files, inNotes) {
    let open = view && view.current();
    let target = null;
    if (cmd.target) {
      target = findNote(cmd.target);
      if (!target) { ctx.toast(`Не нашёл заметку «${cmd.target}»`); return; }
    }
    // открытая в разделе или та, о которой только что шла речь
    if (!target) target = (inNotes && open && store.get(open.note.id)) || focusNote();
    let blocks = blocksFromSpecs(cmd.specs);
    if (files.length) blocks = blocks.concat((await noteFromFiles(files, store)).blocks.filter((b) => b.type !== 'p' || b.html));
    if (!target) {
      // заметки нет — создаём новую
      const n = createNote({ title: '', blocks }, inNotes);
      setFocus(n);
      return;
    }
    // «добавь туда пример с производной» — правилами вставить нечего: допишет модель
    if (!blocks.length) {
      if (ai.ready) { refineNote(cmd, inNotes, target); return; }
      ctx.toast('Что добавить? Например: «Добавь сюда список задач: …» или «Добавь таблицу с колонками …» — дописывать текст сам умеет локальная модель');
      return;
    }
    if (!(open && open.note.id === target.id) || !ctx.isActive()) {
      if (target.space && !team.canEdit(target.space)) { ctx.toast('Пространство этой заметки не в сети — добавить нельзя'); return; }
      reveal({ noteId: target.id });
      open = await editorFor(target.id);
    }
    if (!open || open.editor.readOnly) { ctx.toast('Заметку сейчас нельзя менять'); return; }
    open.editor.insertBlocks(blocks);
    setFocus(target);
    ctx.toast(`Добавлено в «${displayTitle(open.note)}»: ${describeBlocks(blocks) || 'текст'}`);
  }

  function findNotes(query) {
    const q = norm(query);
    const list = store.all().filter((n) => !q || norm(noteText(n)).includes(q));
    if (!list.length) { ctx.toast(store.all().length ? `Не нашёл заметок про «${query}»` : 'Заметок пока нет — скажите «Создай заметку про …»'); return; }
    if (list.length === 1) { reveal({ noteId: list[0].id }); setFocus(list[0]); ctx.toast(`Открыта заметка «${displayTitle(list[0])}»`); return; }
    reveal({ place: 'mine', query });
    ctx.toast(`Нашёл ${list.length} ${plural(list.length, 'заметку', 'заметки', 'заметок')}${query ? ` по «${query}»` : ''}`);
  }

  async function findTerms(query) {
    let found = terms.search(query);
    // с моделью — ещё и связанные по смыслу (например, «pip» для «Python»)
    if (query && ai.ready) {
      const ids = await ai.relatedTerms(query, terms.all());
      if (ids && ids.length) {
        const extra = ids.map((id) => terms.get(id)).filter((t) => t && !found.includes(t));
        found = found.concat(extra);
      }
    }
    if (!terms.all().length) { ctx.toast('Словарь пока пуст — выделите слово в заметке и выберите «Создать термин» в меню правой кнопки'); reveal({ place: 'terms' }); return; }
    reveal({ place: 'terms', query: found.length ? query : '' });
    if (!query) { ctx.toast(`В словаре ${termsWord(terms.all().length)}`); return; }
    if (!found.length) { ctx.toast(`В словаре нет терминов, связанных с «${query}»`); return; }
    const names = found.slice(0, 6).map((t) => t.term).join(', ');
    ctx.toast(`Нашёл ${termsWord(found.length)} про «${query}»: ${names}${found.length > 6 ? ' и другие' : ''}`, { timeout: 9000 });
  }

  function setTerm({ term, meaning }) {
    const r = terms.upsert({ term, meaning });
    ctx.toast(r.created ? `Термин «${r.term.term}» добавлен в словарь` : `Значение термина «${r.term.term}» обновлено`, {
      action: 'Открыть', onAction: () => reveal({ place: 'terms', termId: r.term.id }),
    });
  }

  function showTerm(text) {
    const t = terms.find(text);
    if (!t) { ctx.toast(`Термина «${text}» нет в словаре — задайте его: «Термин ${text} — это …»`); return; }
    ctx.toast(`${t.term} — ${t.meaning || 'значение не задано'}`, { action: 'В словаре', timeout: 12000, onAction: () => reveal({ place: 'terms', termId: t.id }) });
  }

  /** «Удали заметку Покупки», «Удали эту заметку» — в корзину; вернуть — кнопкой в уведомлении. */
  async function deleteNote(cmd) {
    const open = view && view.current();
    let n = null;
    if (cmd.target) {
      const q = norm(cmd.target);
      const list = store.all().filter((x) => norm(displayTitle(x)).includes(q));
      n = list.find((x) => norm(displayTitle(x)) === q) || (list.length === 1 ? list[0] : null);
      if (!n) {
        ctx.toast(list.length ? `Под «${cmd.target}» подходят ${list.length} ${plural(list.length, 'заметка', 'заметки', 'заметок')} — назовите точнее` : `Не нашёл заметку «${cmd.target}»`);
        return;
      }
    } else if (open && open.note) n = store.get(open.note.id);
    if (!n) { ctx.toast('Какую заметку удалить? Например: «Удали заметку Покупки»'); return; }
    // в командном пространстве заметка удаляется у всех участников — только из самого раздела
    if (n.space) { ctx.toast(`«${displayTitle(n)}» — заметка командного пространства: удалите её в разделе (меню заметки), она удалится у всех участников`); return; }
    const gone = await store.remove([n.id]).catch((e) => { ctx.toast(`Не удалось удалить: ${errText(e)}`); return []; });
    if (!gone.length) return;
    ctx.toast(`Заметка «${displayTitle(n)}» удалена`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => store.restore([n.id]).catch((e) => ctx.toast(`Не удалось вернуть: ${errText(e)}`)),
    });
  }

  function deleteTerm(text) {
    const t = terms.find(text);
    if (!t) { ctx.toast(`Термина «${text}» нет в словаре`); return; }
    const gone = terms.remove(t.id);
    ctx.toast(`Термин «${gone.term}» удалён`, { action: 'Вернуть', timeout: 8000, onAction: () => terms.restore(gone) });
  }

  /** Сообщение ИИ-панели. true — принято (поле очистится). */
  function command(p, inNotes) {
    const text = String(p.text || '').trim();
    const files = p.files || [];
    const open = inNotes && view ? view.current() : null;
    const cmd = parseCommand(text, {
      hasFiles: files.length > 0, noteOpen: !!open, focus: !!focusNote(),
      knownTerm: (t) => terms.find(t), knownNote: (t) => !!findNote(t),
    });
    if (!cmd) {
      // в открытых Заметках вложения без слов — новая заметка из них
      if (inNotes && !text && files.length) { createFromFiles(files, '', null, inNotes); return true; }
      return false;
    }
    switch (cmd.kind) {
      case 'create':
        if (cmd.fromFiles) createFromFiles(files, text, cmd, inNotes);
        else createFromCommand(cmd, text, inNotes);
        return true;
      case 'append': appendTo(cmd, files, inNotes); return true;
      case 'refine': refineNote(cmd, inNotes); return true;
      case 'find': findNotes(cmd.query); return true;
      case 'delete': deleteNote(cmd); return true;
      case 'terms-find': findTerms(cmd.query); return true;
      case 'terms-open': reveal({ place: 'terms' }); return true;
      case 'term-set': setTerm(cmd); return true;
      case 'term-show': showTerm(cmd.term); return true;
      case 'term-delete': deleteTerm(cmd.term); return true;
      default: return false;
    }
  }

  // ───────── заметки для ссылок из других разделов (ctx.share) ─────────
  const noteRef = (n) => ({
    id: n.id, title: displayTitle(n), sub: excerpt(n, 90) || 'Пустая заметка', icon: 'notes',
    kind: n.space ? 'space' : 'note', at: n.updated || n.created || 0, created: n.created || 0, text: noteText(n).slice(0, 4000),
  });
  const links = {
    title: 'Заметки', icon: 'notes',
    get loaded() { return store.loaded; },
    items: () => store.all().filter((n) => !isEmptyNote(n)).sort((a, b) => (b.updated || 0) - (a.updated || 0)).map(noteRef),
    get: (id) => { const n = store.get(id); return n ? noteRef(n) : null; },
    open: (id) => reveal({ noteId: id }),
    on: (fn) => store.on(fn),
  };

  return {
    store, terms, layer, ai, team, links,
    async load() {
      try {
        await store.load();
      } catch (e) {
        console.error('заметки', e);
        ctx.toast(`Заметки: не удалось прочитать хранилище — ${errText(e)}`);
      }
      terms.reload();
      team.start();
      // пустые заметки, оставшиеся от прошлого раза, не храним
      const junk = store.all().filter((n) => !n.space && isEmptyNote(n) && Date.now() - n.updated > 864e5).map((n) => n.id);
      if (junk.length) store.remove(junk).catch(() => {});
    },
    bindView(v) {
      view = v;
      const list = pending;
      pending = [];
      for (const o of list) v.reveal(o);
    },
    command,
    /** Своя заметка изменилась — обновить название от модели позже. */
    noteChanged(n) { scheduleTitle(n); },
    /** Заметку открыли или правят в разделе — дальше «сделай подробнее» и «добавь туда …» о ней. */
    touchNote(n) { if (n && n.id) setFocus(n); },
    /** Запрос ИИ-панели разобран: если ответил другой раздел или модель — разговор ушёл от заметки. */
    onRequest(p) { if (p && p.handled && p.by && p.by !== 'notes') focus = null; },
    fromDrop(dt) {
      takeDropped(dt).then((r) => {
        if (r.truncated) ctx.toast(`Из папок взяты первые ${r.files.length} файлов`);
        if (!r.files.length) { if (r.folders) ctx.toast('В папке нет файлов'); return; }
        createFromFiles(r.files.slice(0, 20), '', null, true);
      });
    },
  };
}
