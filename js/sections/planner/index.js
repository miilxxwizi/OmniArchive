/* OmniArchive · Планы и задачи (раздел 5) — канбан-доска и компактный список задач с приоритетами
 * и сроками, проекты и колонки статусов («Запланировано», «В работе», «Готово» — их можно менять).
 *
 * К задаче прикрепляются файлы Проводника, страницы Заметок, материалы Архива и сессии Чатов —
 * всё нужное открывается из задачи в один клик (разделы публикуют объекты через ctx.share).
 * ИИ-панель понимает «Добавь задачу: доделать вёрстку главного меню до пятницы и привяжи к ней файл
 * стилей» (срок, приоритет, проект и вложение — правилами, без модели), «Разбей задачу по разработке
 * бэкенда на подзадачи» (чек-лист пишет локальная модель; без неё — из списка в описании), перенос,
 * сроки, поиск (intents.js). Приём команд работает с запуска приложения — его включает init.
 */
import { createBus, plural } from '../../core/util.js';
import { confirmDialog } from '../../shell/ui.js';
import { takeDropped } from '../explorer/drop.js';
import { createStore } from './store.js';
import { createLinks } from './links.js';
import { createPlannerAI, stepsFromText } from './ai.js';
import { parseCommand, findTask } from './intents.js';
import { dueInfo, dueBucket } from './dates.js';
import {
  DEFAULT_COLUMNS, newTask, newSubtask, newProject, newColumn, cleanName, cleanText, taskTitle, norm, isBlank,
  byOrder, orderBetween, tasksWord, subtasksWord, prioLabel, isLate, queryWords, matchWords, taskText, MAX_SUBTASKS,
} from './model.js';

let svc = null;

export default {
  styles: ['css/sections/planner.css'],

  init(ctx) {
    svc = createService(ctx);
    ctx.share(svc.shareApi);    // задачи — для Статистики (созданные и выполненные) и ссылок из других разделов
    // команды из ИИ-панели в любом разделе (в открытых Планах их получает onSubmit)
    ctx.on('submit', (p) => {
      if (!p.handled && p.section !== 'planner' && svc.command(p, false)) p.handled = true;
    });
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

const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка').replace(/^Error:\s*/, '');
const quote = (s, n = 60) => `«${s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s}»`;

function createService(ctx) {
  const store = createStore(ctx.desktop, { onError: (e) => ctx.toast(`Планы: не удалось сохранить — ${errText(e)}`) });
  const links = createLinks(ctx);
  const ai = createPlannerAI(ctx);
  const bus = createBus();
  const jobs = new Map();           // id задачи → дробление моделью { ctrl, items }
  let view = null, pending = [];
  let last = { id: null, at: 0 };   // последняя созданная или открытая задача — «разбей её», «прикрепи к ней»

  /** Показать в разделе (до первого открытия — запомнить). */
  function reveal(opts) {
    ctx.navigate('planner');
    if (view) view.reveal(opts); else pending.push(opts);
  }
  const inSection = () => !!view && ctx.isActive();

  // ───────── колонки ─────────
  const columns = () => store.columns();
  const firstCol = () => columns().find((c) => !c.done) || columns()[0];
  const doneCol = () => columns().find((c) => c.done) || columns()[columns().length - 1];
  const colOf = (t) => store.column(t.status) || firstCol();
  const isDone = (t) => !!colOf(t).done;
  const projectName = (t) => { const p = t && t.project ? store.project(t.project) : null; return p ? p.name : ''; };

  function findColumn(name) {
    const n = norm(cleanName(name));
    if (!n) return null;
    return columns().find((c) => norm(c.name) === n) ||
      columns().find((c) => norm(c.name).startsWith(n) || n.startsWith(norm(c.name))) ||
      columns().find((c) => queryWords(n).every((w) => norm(c.name).includes(w))) || null;
  }
  /** Колонка по слову команды: 'todo' | 'doing' | 'done' | 'name:…'. */
  function resolveStatus(to) {
    if (!to) return null;
    if (to.startsWith('name:')) return findColumn(to.slice(5));
    if (to === 'done') return doneCol();
    if (to === 'todo') return firstCol();
    if (to === 'doing') return store.column('doing') || columns().find((c) => !c.done && /работ|процесс|делаю/i.test(c.name)) || columns().filter((c) => !c.done)[1] || firstCol();
    return null;
  }

  function addColumn(name, { after = null } = {}) {
    const c = newColumn(name || 'Новая колонка');
    const list = [...columns()];
    const i = after ? list.findIndex((x) => x.id === after) : -1;
    if (i >= 0) list.splice(i + 1, 0, c); else {
      // новая колонка — перед «Готово», если оно последнее
      const d = list.length && list[list.length - 1].done ? list.length - 1 : list.length;
      list.splice(d, 0, c);
    }
    store.setColumns(list);
    return c;
  }
  function renameColumn(id, name) {
    const c = store.column(id);
    if (!c || !cleanName(name)) return;
    store.setColumns(columns().map((x) => (x.id === id ? { ...x, name: cleanName(name) } : x)));
  }
  function moveColumn(id, d) {
    const list = [...columns()];
    const i = list.findIndex((c) => c.id === id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= list.length) return;
    const [c] = list.splice(i, 1);
    list.splice(j, 0, c);
    store.setColumns(list);
  }
  function setColumnDone(id, value) {
    const list = columns().map((c) => (c.id === id ? { ...c, done: !!value } : c));
    if (!list.some((c) => !c.done)) { ctx.toast('Хотя бы одна колонка должна быть для невыполненных задач'); return; }
    store.setColumns(list);
    const now = Date.now();
    for (const t of store.tasks().filter((x) => x.status === id)) { t.doneAt = value ? (t.doneAt || now) : 0; store.putTask(t, { quiet: true }); }
    store.saveBoard();
  }
  async function removeColumn(id) {
    const c = store.column(id);
    if (!c || columns().length <= 1) { ctx.toast('Последнюю колонку удалить нельзя'); return; }
    const list = columns().filter((x) => x.id !== id);
    if (!list.some((x) => !x.done)) { ctx.toast('Нужна хотя бы одна колонка для невыполненных задач'); return; }
    const inside = store.tasks().filter((t) => t.status === id);
    const to = list[Math.max(0, columns().findIndex((x) => x.id === id) - 1)] || list[0];
    if (inside.length && !(await confirmDialog({
      title: `Удалить колонку «${c.name}»?`,
      text: `${tasksWord(inside.length)} из неё ${inside.length === 1 ? 'перейдёт' : 'перейдут'} в «${to.name}».`,
      ok: 'Удалить',
    }))) return;
    const index = columns().indexOf(c);
    for (const t of inside) moveTask(t.id, to.id, { quiet: true, top: false });
    store.setColumns(list);
    ctx.toast(`Колонка «${c.name}» удалена`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => {
        const back = [...columns()];
        back.splice(Math.min(index, back.length), 0, c);
        store.setColumns(back);
        for (const t of inside) { const cur = store.task(t.id); if (cur && cur.status === to.id) moveTask(t.id, c.id, { quiet: true, top: false }); }
      },
    });
  }

  // ───────── проекты ─────────
  function findProject(name) {
    const n = norm(cleanName(name));
    if (!n) return null;
    const list = store.projects();
    return list.find((p) => norm(p.name) === n) ||
      list.find((p) => { const ws = queryWords(n); return ws.length && ws.every((w) => norm(p.name).includes(w)); }) || null;
  }
  function addProject(name) {
    const had = findProject(name);
    if (had) return had;
    const p = newProject(name);
    store.setProjects([...store.projects(), p]);
    return p;
  }
  function renameProject(id, name) {
    if (!cleanName(name)) return;
    store.setProjects(store.projects().map((p) => (p.id === id ? { ...p, name: cleanName(name) } : p)));
  }
  async function removeProject(id) {
    const p = store.project(id);
    if (!p) return;
    const inside = store.tasks().filter((t) => t.project === id);
    if (inside.length && !(await confirmDialog({
      title: `Удалить проект «${p.name}»?`,
      text: `${tasksWord(inside.length)} останутся на доске — без проекта.`,
      ok: 'Удалить',
    }))) return;
    const index = store.projects().indexOf(p);
    for (const t of inside) { t.project = ''; t.updated = Date.now(); store.putTask(t, { quiet: true }); }
    store.setProjects(store.projects().filter((x) => x.id !== id));
    ctx.toast(`Проект «${p.name}» удалён`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => {
        const list = [...store.projects()];
        list.splice(Math.min(index, list.length), 0, p);
        store.setProjects(list);
        for (const t of inside) { const cur = store.task(t.id); if (cur && !cur.project) { cur.project = id; store.putTask(cur, { quiet: true }); } }
        store.saveBoard();
      },
    });
  }

  // ───────── задачи ─────────
  const inColumn = (id, except = null) => store.tasks().filter((t) => t.status === id && t.id !== except).sort(byOrder);
  function edgeOrder(colId, top, except = null) {
    const list = inColumn(colId, except);
    if (!list.length) return 0;
    return top ? list[0].order - 1 : list[list.length - 1].order + 1;
  }

  /** Новая задача: fields — поля задачи; status — колонка (по умолчанию первая); top — наверх колонки. */
  function addTask(fields = {}, { status = null, top = true, quiet = false } = {}) {
    const col = (status && store.column(status)) || firstCol();
    const t = newTask({ ...fields, status: col.id, order: edgeOrder(col.id, top) });
    t.title = cleanText(t.title).slice(0, 300);
    if (col.done) t.doneAt = Date.now();
    store.putTask(t, { quiet });
    last = { id: t.id, at: Date.now() };
    return t;
  }

  function updateTask(id, patch) {
    const t = store.task(id);
    if (!t) return null;
    Object.assign(t, patch);
    t.updated = Date.now();
    store.putTask(t);
    return t;
  }

  /** Переставить задачу: в колонку status, между соседями before/after (id) или на край колонки. */
  function moveTask(id, status, { before = null, after = null, top = true, quiet = false } = {}) {
    const t = store.task(id);
    const col = store.column(status);
    if (!t || !col) return null;
    const list = inColumn(col.id, id);
    let order;
    if (before || after) {
      const i = before ? list.findIndex((x) => x.id === before) : list.findIndex((x) => x.id === after) + 1;
      const prev = list[i - 1], next = list[i];
      order = orderBetween(prev ? prev.order : null, next ? next.order : null);
      // дробные числа кончаются — тогда раздаём колонке порядок заново
      if (prev && next && Math.abs(next.order - prev.order) < 1e-6) {
        list.splice(i, 0, t);
        list.forEach((x, k) => { if (x !== t) { x.order = k; store.putTask(x, { quiet: true }); } });
        order = i;
      }
    } else order = edgeOrder(col.id, top, id);
    const wasDone = isDone(t);
    if (t.status !== col.id && !col.done && !wasDone) t.prev = '';
    if (col.done && !wasDone) { t.doneAt = Date.now(); t.prev = t.status; }
    if (!col.done && wasDone) t.doneAt = 0;
    t.status = col.id;
    t.order = order;
    t.updated = Date.now();
    store.putTask(t, { quiet });
    return t;
  }

  /** Отметить выполненной (в колонку «Готово») или вернуть (в прежнюю колонку). */
  function setDone(id, done) {
    const t = store.task(id);
    if (!t || isDone(t) === !!done) return t;
    if (done) return moveTask(id, doneCol().id, { top: true });
    const back = (t.prev && store.column(t.prev) && !store.column(t.prev).done) ? t.prev : firstCol().id;
    return moveTask(id, back, { top: true });
  }

  async function removeTasks(ids, { quiet = false } = {}) {
    let list;
    try {
      list = await store.removeTasks(ids);
    } catch (e) {
      ctx.toast(`Не удалось удалить: ${errText(e)}`);
      return [];
    }
    for (const t of list) { const j = jobs.get(t.id); if (j) j.ctrl.abort(); }
    if (!list.length || quiet) return list;
    ctx.toast(list.length === 1 ? `Задача ${quote(taskTitle(list[0]))} удалена` : `Удалено ${tasksWord(list.length)}`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => store.restoreTasks(list.map((t) => t.id))
        .then((back) => { if (back.length === 1 && inSection()) view.reveal({ taskId: back[0].id, flash: true }); })
        .catch((e) => ctx.toast(`Не удалось вернуть: ${errText(e)}`)),
    });
    return list;
  }

  /** Черновик без названия и содержимого после закрытия панели — не храним. */
  function dropIfBlank(id) {
    const t = store.task(id);
    if (t && isBlank(t)) store.removeTasks([id]).catch(() => {});
  }

  function duplicate(id) {
    const t = store.task(id);
    if (!t) return null;
    const copy = addTask({
      title: `${taskTitle(t)} (копия)`, desc: t.desc, project: t.project, priority: t.priority, due: t.due, time: t.time,
      subtasks: t.subtasks.map((s) => newSubtask(s.text, false)), links: t.links.map((l) => ({ ...l })), source: 'manual',
    }, { status: isDone(t) ? firstCol().id : t.status, top: false });
    moveTask(copy.id, copy.status, { after: t.status === copy.status ? t.id : null, top: false });
    return copy;
  }

  // ───────── подзадачи ─────────
  function addSubtasks(id, texts) {
    const t = store.task(id);
    if (!t) return [];
    const room = MAX_SUBTASKS - t.subtasks.length;
    const made = texts.map((s) => cleanText(s)).filter(Boolean).slice(0, Math.max(0, room)).map((s) => newSubtask(s));
    if (!made.length) return [];
    updateTask(id, { subtasks: [...t.subtasks, ...made] });
    return made;
  }
  function removeSubtasks(id, sids) {
    const t = store.task(id);
    if (!t) return;
    const s = new Set(sids);
    updateTask(id, { subtasks: t.subtasks.filter((x) => !s.has(x.id)) });
  }

  // ───────── дробление на подзадачи ─────────
  const splitJob = (id) => jobs.get(id) || null;
  function stopSplit(id) { const j = jobs.get(id); if (j) j.ctrl.abort(); }

  /** Разбить задачу на подзадачи: моделью или (без неё) по списку в описании. */
  async function split(id, { count = 0, announce = false } = {}) {
    const t = store.task(id);
    if (!t || jobs.has(id)) return;
    const title = taskTitle(t);
    if (!ai.ready) {
      const steps = stepsFromText(t.desc).filter((s) => !t.subtasks.some((x) => norm(x.text) === norm(s)));
      if (steps.length) {
        const made = addSubtasks(id, steps);
        ctx.toast(`Подзадачи взяты из описания — ${made.length}. Разбить задачу по смыслу может локальная модель`, {
          action: 'Модели', onAction: () => ctx.ai.manage(), timeout: 8000,
        });
        return;
      }
      ctx.toast(`Разбить задачу на подзадачи может локальная модель — ${ctx.ai.available ? 'установите движок запуска' : 'выберите её'}. Без модели подзадачи берутся из списка в описании`, {
        action: 'Модели', onAction: () => ctx.ai.manage(), timeout: 9000,
      });
      return;
    }
    const job = { ctrl: new AbortController(), items: [] };
    jobs.set(id, job);
    bus.emit('split', id);
    if (announce) ctx.toast(`Модель разбивает задачу ${quote(title)} на подзадачи…`, { timeout: 3500 });
    try {
      const d = dueInfo(t.due, t.time);
      const r = await ai.subtasks(t, {
        project: projectName(t), due: d ? d.title.replace(/^Срок:\s*/, '') : '', count, signal: job.ctrl.signal,
        onItems: (items) => { job.items = items; bus.emit('split', id); },
      });
      const cur = store.task(id);
      if (!cur || r.stopped) return;
      const have = new Set(cur.subtasks.map((s) => norm(s.text)));
      const fresh = r.items.filter((s) => !have.has(norm(s)));
      if (!fresh.length) { ctx.toast('Модель не предложила новых подзадач — попробуйте ещё раз'); return; }
      const made = addSubtasks(id, fresh);
      const here = inSection() && view.openTaskId() === id;
      ctx.toast(`Задача ${quote(title)} разбита на ${subtasksWord(made.length)}`, here
        ? { action: 'Отменить', timeout: 8000, onAction: () => removeSubtasks(id, made.map((s) => s.id)) }
        : { action: 'Открыть', timeout: 8000, onAction: () => reveal({ taskId: id, open: true }) });
    } catch (e) {
      ctx.toast(`Модель не смогла разбить задачу: ${errText(e)}`);
    } finally {
      jobs.delete(id);
      bus.emit('split', id);
    }
  }

  // ───────── вложения ─────────
  /** Прикрепить ссылки (повторы пропускаются). → сколько добавлено. */
  function attach(id, refs) {
    const t = store.task(id);
    if (!t || !refs.length) return 0;
    const have = new Set(t.links.map((l) => `${l.section}:${l.id}`));
    const add = refs.filter((r) => !have.has(`${r.section}:${r.id}`) && have.add(`${r.section}:${r.id}`));
    if (add.length) updateTask(id, { links: [...t.links, ...add] });
    return add.length;
  }
  function detach(id, section, refId) {
    const t = store.task(id);
    if (!t) return;
    updateTask(id, { links: t.links.filter((l) => !(l.section === section && l.id === refId)) });
  }
  async function attachFiles(id, files) {
    if (!files.length) return 0;
    const r = await links.save(files);
    if (r.failed.length) ctx.toast(`Не удалось сохранить «${r.failed[0].name}»: ${r.failed[0].error}`);
    return attach(id, r.refs);
  }
  /** Окно «Прикрепить к задаче». */
  async function pickLinks(id, { tab = '' } = {}) {
    const t = store.task(id);
    if (!t) return;
    const refs = await links.pick({ title: taskTitle(t), tab, have: t.links });
    const n = attach(id, refs);
    if (n && !(inSection() && view.openTaskId() === id)) ctx.toast(`К задаче ${quote(taskTitle(t))} прикреплено: ${refs.map((r) => r.title).join(', ')}`);
  }

  /** Вложения по словам команды. → { refs, notes — что не нашлось, asks — разделы, где надо выбрать } */
  function resolveAttach(specs, title) {
    const refs = [], notes = [], asks = [];
    for (const a of specs) {
      if (a.section === 'message') continue;
      const r = links.find(a, { title });
      if (r.item) refs.push(links.ref(a.section, r.item));
      else if (r.ask) asks.push(a.section);
      else if (r.reason) notes.push(r.reason);
    }
    return { refs, notes, asks };
  }

  // ───────── какая задача имеется в виду ─────────
  function targetTask(phrase, { inPlanner, strict = false } = {}) {
    const tasks = store.tasks();
    if (phrase) {
      const r = findTask(phrase, tasks, projectName);
      if (r) return { task: r.task };
      return { missing: phrase };
    }
    const open = inPlanner && view ? view.openTaskId() : null;
    if (open && store.task(open)) return { task: store.task(open) };
    if (!strict && last.id && Date.now() - last.at < 20 * 60e3 && store.task(last.id)) return { task: store.task(last.id) };
    return { none: true };
  }
  function notFound(r, inPlanner, verb = '') {
    if (r.missing) {
      ctx.toast(`Не нашёл задачу ${quote(r.missing)}`, inPlanner ? {
        action: 'Создать', onAction: () => { const t = addTask({ title: r.missing[0].toUpperCase() + r.missing.slice(1), source: 'ai' }); view.reveal({ taskId: t.id, open: true, flash: true }); },
      } : {});
    } else {
      ctx.toast(`Какую задачу ${verb || 'имеете в виду'}? Откройте её на доске или назовите: «…задачу про отчёт»`);
    }
  }

  // ───────── команды ИИ-панели ─────────
  async function createCommand(cmd, files, inPlanner) {
    const made = [];
    const viewProject = inPlanner && view ? view.projectFilter() : '';
    for (const spec of cmd.tasks) {
      if (!spec.title) continue;
      const project = spec.project ? addProject(spec.project).id : (viewProject && store.project(viewProject) ? viewProject : '');
      const col = spec.status ? resolveStatus(spec.status) : null;
      if (spec.status && !col && spec.status.startsWith('name:')) ctx.toast(`Колонки «${spec.status.slice(5)}» нет — задача в «${firstCol().name}»`);
      const t = addTask({
        title: spec.title, desc: spec.desc || '', due: spec.due, time: spec.time, priority: spec.priority == null ? 0 : spec.priority,
        project, subtasks: (spec.subtasks || []).map((s) => newSubtask(s)), source: 'ai',
      }, { status: col ? col.id : null, quiet: true });
      made.push({ t, spec });
    }
    store.touch(made.length ? made[0].t.id : '');
    if (!made.length) {
      ctx.toast('Как назвать задачу? Например: «Добавь задачу: позвонить Пете завтра в 15:00»');
      return;
    }
    const notes = [];
    let asks = [];
    const attached = [];
    for (const { t, spec } of made) {
      const r = resolveAttach(spec.attach || [], t.title);
      notes.push(...r.notes);
      if (!asks.length && r.asks.length) asks = r.asks.map((s) => ({ id: t.id, tab: s }));
      if (attach(t.id, r.refs)) attached.push(...r.refs.map((x) => x.title));
    }
    // файлы из сообщения — в Проводник и к задаче
    if (files.length) {
      const first = made[0].t;
      const r = await links.save(files);
      if (r.failed.length) notes.push(`не удалось сохранить «${r.failed[0].name}»: ${r.failed[0].error}`);
      if (attach(first.id, r.refs)) attached.push(...r.refs.map((x) => x.title));
    }
    reportCreated(made.map((x) => store.task(x.t.id) || x.t), attached, notes, inPlanner);
    if (asks.length) {
      const a = asks[0];
      setTimeout(() => pickLinks(a.id, { tab: a.tab }), 350);
    }
  }

  function reportCreated(list, attached, notes, inPlanner) {
    const t = list[0];
    let text;
    if (list.length === 1) {
      const parts = [`Задача ${quote(taskTitle(t))} — в «${colOf(t).name}»`];
      const d = dueInfo(t.due, t.time);
      if (d) parts.push(`срок: ${d.text.toLowerCase()}${d.days > 1 && d.days < 7 ? ` (${d.title.replace(/^Срок:\s*\S+\s*/, '').replace(/\s\d{4}$/, '')})` : ''}`);
      if (t.priority) parts.push(`приоритет: ${prioLabel(t.priority).toLowerCase()}`);
      if (t.project) parts.push(`проект «${projectName(t)}»`);
      if (t.subtasks.length) parts.push(subtasksWord(t.subtasks.length));
      if (attached.length) parts.push(`прикреплено: ${attached.join(', ')}`);
      text = parts.join(' · ');
    } else {
      text = `Добавлено ${tasksWord(list.length)}: ${list.map((x) => taskTitle(x)).join(', ')}`;
    }
    if (notes.length) text += `. ${notes[0][0].toUpperCase() + notes[0].slice(1)}`;
    if (inPlanner && view) {
      view.reveal({ taskId: t.id, flash: list.map((x) => x.id) });
      ctx.toast(text, { timeout: 7000 });
    } else {
      ctx.toast(text, { action: 'Открыть', timeout: 8000, onAction: () => reveal({ taskId: t.id, open: list.length === 1, flash: list.map((x) => x.id) }) });
    }
  }

  async function attachCommand(cmd, files, inPlanner) {
    const r = targetTask(cmd.target, { inPlanner });
    if (!r.task) { notFound(r, inPlanner, 'дополнить'); return; }
    const t = r.task;
    if (cmd.pick) { pickLinks(t.id); return; }
    const { refs, notes, asks } = resolveAttach(cmd.attach, t.title);
    if (files.length && (cmd.attach.some((a) => a.section === 'message') || !refs.length)) {
      const s = await links.save(files);
      if (s.failed.length) notes.push(`не удалось сохранить «${s.failed[0].name}»: ${s.failed[0].error}`);
      refs.push(...s.refs);
    }
    const n = attach(t.id, refs);
    if (asks.length && !refs.length) { pickLinks(t.id, { tab: asks[0] }); return; }
    const name = quote(taskTitle(t));
    let text = n ? `К задаче ${name} прикреплено: ${refs.map((x) => x.title).join(', ')}` : refs.length ? `Это уже прикреплено к задаче ${name}` : `Не нашёл, что прикрепить к задаче ${name}`;
    if (notes.length) text += ` — ${notes[0]}`;
    const opts = inSection() ? {} : { action: 'Открыть', onAction: () => reveal({ taskId: t.id, open: true }) };
    if (!n && !refs.length) Object.assign(opts, { action: 'Выбрать', onAction: () => pickLinks(t.id) });
    ctx.toast(text, { ...opts, timeout: 7000 });
    if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
    if (asks.length) setTimeout(() => pickLinks(t.id, { tab: asks[0] }), 350);
  }

  function findCommand(cmd, inPlanner, question) {
    let list = store.tasks();
    const proj = cmd.project ? findProject(cmd.project) : null;
    if (cmd.project && !proj) { ctx.toast(`Проекта «${cmd.project}» нет`, { action: 'Создать', onAction: () => { const p = addProject(cmd.project); reveal({ project: p.id }); } }); return; }
    if (proj) list = list.filter((t) => t.project === proj.id);
    if (cmd.status === 'done') list = list.filter(isDone);
    else if (cmd.status === 'doing') { const c = resolveStatus('doing'); list = list.filter((t) => t.status === c.id); }
    else if (cmd.due) list = list.filter((t) => !isDone(t));
    if (cmd.due === 'late') list = list.filter((t) => isLate(t, false));
    else if (cmd.due === 'week') list = list.filter((t) => ['late', 'today', 'tomorrow', 'week'].includes(dueBucket(t.due)));
    else if (cmd.due) list = list.filter((t) => dueBucket(t.due) === cmd.due);
    const words = queryWords(cmd.query || '');
    if (words.length) list = list.filter((t) => matchWords(taskText(t, projectName(t)), words));
    // «Открой задачу X»
    if (cmd.open && words.length) {
      const r = findTask(cmd.query, store.tasks(), projectName);
      if (r) { reveal({ taskId: r.task.id, open: true }); return; }
    }
    const filter = { due: cmd.due === 'week' ? 'week' : cmd.due || '', project: proj ? proj.id : undefined, query: cmd.query || '', status: cmd.status || '' };
    const what = cmd.due === 'late' ? 'Просрочено' : cmd.due === 'today' ? 'На сегодня' : cmd.due === 'tomorrow' ? 'На завтра' : cmd.due === 'week' ? 'На ближайшую неделю' : cmd.due === 'none' ? 'Без срока' : cmd.status === 'doing' ? 'В работе' : cmd.status === 'done' ? 'Выполнено' : proj ? `В проекте «${proj.name}»` : cmd.query ? `По запросу «${cmd.query}»` : 'Всего';
    const names = list.slice().sort((a, b) => (a.due || '9').localeCompare(b.due || '9')).slice(0, 5).map((t) => taskTitle(t));
    const text = list.length ? `${what}: ${tasksWord(list.length)} — ${names.join(', ')}${list.length > 5 ? ' и другие' : ''}` : `${what}: задач нет`;
    if (question && !inPlanner) {
      ctx.toast(text, { action: 'Открыть', timeout: 9000, onAction: () => reveal({ filter, view: cmd.view || undefined }) });
      return;
    }
    reveal({ filter, view: cmd.view || undefined });
    if (cmd.due || cmd.query || proj || cmd.status) ctx.toast(text, { timeout: 7000 });
  }

  /** Сообщение ИИ-панели. true — принято (поле очистится). */
  function command(p, inPlanner) {
    const text = String(p.text || '').trim();
    const files = p.files || [];
    if (!text) {
      // в открытых Планах вложения без слов — к открытой задаче или новой задачей
      if (inPlanner && files.length && view) { view.dropFiles(files); return true; }
      return false;
    }
    if (!store.loaded) return false;
    const cmd = parseCommand(text, { inPlanner, hasFiles: files.length > 0, columns: columns(), projects: store.projects() });
    if (!cmd) return false;
    const question = /\?\s*$/.test(text) || /^(?:какие|какая|что|сколько|есть ли)/iu.test(text);
    // вне Планов задача должна найтись — иначе («разбей задачу X», которой нет) ответит модель
    if (!inPlanner && cmd.target && ['split', 'status', 'due', 'priority', 'delete', 'subtask-add', 'attach', 'rename'].includes(cmd.kind)) {
      if (!findTask(cmd.target, store.tasks(), projectName)) {
        if (cmd.kind === 'split') return false;
      }
    }
    const withTask = (verb, fn, opts = {}) => {
      const r = targetTask(cmd.target, { inPlanner, ...opts });
      if (!r.task) { notFound(r, inPlanner, verb); return; }
      last = { id: r.task.id, at: Date.now() };
      fn(r.task);
    };
    switch (cmd.kind) {
      case 'create': createCommand(cmd, files, inPlanner).catch((e) => ctx.toast(`Не удалось добавить задачу: ${errText(e)}`)); return true;
      case 'split':
        withTask('разбить', (t) => { if (inSection()) view.reveal({ taskId: t.id, open: true }); split(t.id, { count: cmd.count, announce: true }); });
        return true;
      case 'attach': attachCommand(cmd, files, inPlanner).catch((e) => ctx.toast(`Не удалось прикрепить: ${errText(e)}`)); return true;
      case 'subtask-add':
        withTask('дополнить', (t) => {
          const made = addSubtasks(t.id, cmd.items);
          ctx.toast(made.length ? `В задачу ${quote(taskTitle(t))} добавлено: ${made.map((s) => s.text).join(', ')}` : 'Подзадач уже слишком много', inSection() ? {} : { action: 'Открыть', onAction: () => reveal({ taskId: t.id, open: true }) });
          if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
        });
        return true;
      case 'status':
        withTask('переместить', (t) => {
          const col = resolveStatus(cmd.to);
          if (!col) {
            const name = cmd.to.slice(5);
            ctx.toast(`Колонки «${name}» нет`, { action: 'Создать', onAction: () => { const c = addColumn(name); moveTask(t.id, c.id); } });
            return;
          }
          if (col.done) setDone(t.id, true); else moveTask(t.id, col.id, { top: true });
          ctx.toast(col.done ? `Задача ${quote(taskTitle(t))} выполнена` : `Задача ${quote(taskTitle(t))} — в «${col.name}»`,
            inSection() ? {} : { action: 'Открыть', onAction: () => reveal({ taskId: t.id, flash: [t.id] }) });
          if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
        });
        return true;
      case 'due':
        withTask('перенести', (t) => {
          updateTask(t.id, { due: cmd.date, time: cmd.time || '' });
          const d = dueInfo(cmd.date, cmd.time);
          ctx.toast(d ? `Срок задачи ${quote(taskTitle(t))}: ${d.title.replace(/^Срок:\s*/, '')}` : `У задачи ${quote(taskTitle(t))} больше нет срока`,
            inSection() ? {} : { action: 'Открыть', onAction: () => reveal({ taskId: t.id, flash: [t.id] }) });
          if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
        });
        return true;
      case 'rename':
        withTask('переименовать', (t) => {
          const was = taskTitle(t);
          updateTask(t.id, { title: cmd.title.slice(0, 300) });
          ctx.toast(`Задача ${quote(was)} теперь называется ${quote(cmd.title)}`, { action: 'Вернуть', timeout: 7000, onAction: () => updateTask(t.id, { title: was }) });
          if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
        });
        return true;
      case 'priority':
        withTask('изменить', (t) => {
          updateTask(t.id, { priority: cmd.priority });
          ctx.toast(`Приоритет задачи ${quote(taskTitle(t))}: ${prioLabel(cmd.priority).toLowerCase()}`);
          if (inSection()) view.reveal({ taskId: t.id, flash: [t.id] });
        });
        return true;
      case 'delete':
        if (cmd.done && !cmd.target) { removeDone(); return true; }
        withTask('удалить', (t) => removeTasks([t.id]), { strict: true });
        return true;
      case 'find': findCommand(cmd, inPlanner, question); return true;
      case 'project-create': {
        const had = findProject(cmd.name);
        const pr = had || addProject(cmd.name);
        if (inPlanner || !had) reveal({ project: pr.id });
        ctx.toast(had ? `Проект «${pr.name}» уже есть — открыл его` : `Создан проект «${pr.name}» — новые задачи из ИИ-панели попадут в него, пока он выбран`);
        return true;
      }
      default: return false;
    }
  }

  async function removeDone() {
    const list = store.tasks().filter(isDone);
    if (!list.length) { ctx.toast('Выполненных задач нет'); return; }
    if (list.length > 3 && !(await confirmDialog({ title: `Удалить ${tasksWord(list.length)} из «${doneCol().name}»?`, text: 'Вернуть их можно кнопкой в уведомлении — до перезапуска приложения.', ok: 'Удалить' }))) return;
    removeTasks(list.map((t) => t.id));
  }

  // ───────── файлы, брошенные на раздел ─────────
  ctx.acceptDrops({
    zones: ['planner'],
    icon: 'paperclip',
    title: 'Отпустите, чтобы прикрепить к задаче',
    text: 'Файлы сохранятся в Проводник и прикрепятся к открытой задаче — или станут новой задачей',
    onDrop: (dt) => takeDropped(dt).then((r) => {
      if (r.truncated) ctx.toast(`Из папок взяты первые ${r.files.length} файлов`);
      if (!r.files.length) { if (r.folders) ctx.toast('В папке нет файлов'); return; }
      if (view) view.dropFiles(r.files.slice(0, 30));
    }),
  });

  /** Файлы → к задаче id или новой задачей (название — по первому файлу). */
  async function filesToTask(files, id = null) {
    let t = id ? store.task(id) : null;
    if (!t) {
      const name = files[0].name.replace(/\.[^.]{1,8}$/, '').replace(/[_]+/g, ' ').trim() || 'Файлы';
      const project = view ? view.projectFilter() : '';
      t = addTask({ title: files.length > 1 ? `${name} и ещё ${files.length - 1}` : name, project: store.project(project) ? project : '', source: 'drop' });
    }
    const n = await attachFiles(t.id, files);
    if (n) ctx.toast(`К задаче ${quote(taskTitle(t))} ${n === 1 ? 'прикреплён файл' : `прикреплено ${n} ${plural(n, 'файл', 'файла', 'файлов')}`} — ${n === 1 ? 'он сохранён' : 'они сохранены'} в Проводнике`);
    return t;
  }

  // ───────── задачи для других разделов (ctx.share) ─────────
  const taskRef = (t) => ({
    id: t.id, title: taskTitle(t), sub: `${colOf(t).name}${projectName(t) ? ` · ${projectName(t)}` : ''}`, icon: 'tasks',
    kind: isDone(t) ? 'done' : 'task', at: t.updated || t.created || 0, created: t.created || 0,
    done: isDone(t) ? (t.doneAt || t.updated || 0) : 0,
    text: [taskTitle(t), t.desc || ''].join('\n').slice(0, 2000),
  });
  const shareApi = {
    title: 'Планы и задачи', icon: 'tasks',
    get loaded() { return store.loaded; },
    items: () => store.tasks().filter((t) => !isBlank(t)).sort((a, b) => (b.updated || 0) - (a.updated || 0)).map(taskRef),
    get: (id) => { const t = store.task(id); return t ? taskRef(t) : null; },
    open: (id) => reveal({ taskId: id, open: true }),
    on: (fn) => store.on(fn),
  };

  return {
    store, links, ai, shareApi,
    on: bus.on,
    async load() {
      try {
        await store.load();
      } catch (e) {
        console.error('планы', e);
        ctx.toast(`Планы: не удалось прочитать хранилище — ${errText(e)}`);
      }
      if (!store.columns().length) store.setColumns(DEFAULT_COLUMNS());
      // задачи из удалённых колонок — в первую
      for (const t of store.tasks()) {
        if (!store.column(t.status)) { t.status = firstCol().id; store.putTask(t, { quiet: true }); }
        if (!Array.isArray(t.subtasks)) t.subtasks = [];
        if (!Array.isArray(t.links)) t.links = [];
      }
    },
    bindView(v) {
      view = v;
      const list = pending;
      pending = [];
      for (const o of list) v.reveal(o);
    },
    command,
    // колонки и проекты
    columns, firstCol, doneCol, colOf, isDone, projectName, findProject,
    addColumn, renameColumn, moveColumn, setColumnDone, removeColumn,
    addProject, renameProject, removeProject,
    // задачи
    addTask, updateTask, moveTask, setDone, removeTasks, dropIfBlank, duplicate, removeDone,
    addSubtasks, removeSubtasks, split, splitJob, stopSplit,
    attach, detach, attachFiles, pickLinks, filesToTask,
    touchLast(id) { last = { id, at: Date.now() }; },
  };
}
