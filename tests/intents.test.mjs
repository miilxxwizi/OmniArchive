// Что именно разбирают из команды Планы и Статистика (названия, сроки, занятия, время).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as planner from '../js/sections/planner/intents.js';
import * as stats from '../js/sections/stats/intents.js';
import * as notes from '../js/sections/notes/intents.js';
import { parseDue } from '../js/sections/planner/dates.js';
import { MIN, HOUR } from '../js/sections/stats/model.js';

// команды Планов считают сроки от сегодняшнего дня — сверяем с тем же разбором
const dueOf = (phrase) => parseDue(phrase).date;

test('Планы: новая задача со сроком и вложением', () => {
  const r = planner.parseCommand('Добавь задачу: доделать вёрстку главного меню до пятницы и привяжи к ней файл стилей', {});
  assert.equal(r.kind, 'create');
  assert.equal(r.tasks.length, 1);
  const t = r.tasks[0];
  assert.equal(t.title, 'Доделать вёрстку главного меню');
  assert.equal(t.due, dueOf('до пятницы'));
  assert.equal(t.attach.length, 1);
  assert.equal(t.attach[0].section, 'explorer');
});

test('Планы: несколько задач и напоминание', () => {
  const r = planner.parseCommand('Задачи: купить молоко; позвонить маме завтра; сдать отчёт к 1 декабря', {});
  assert.deepEqual(r.tasks.map((t) => [t.title, t.due]), [
    ['Купить молоко', ''], ['Позвонить маме', dueOf('завтра')], ['Сдать отчёт', dueOf('к 1 декабря')],
  ]);
  const n = planner.parseCommand('Напомни мне завтра в 9 утра позвонить врачу', {});
  assert.deepEqual([n.tasks[0].title, n.tasks[0].due, n.tasks[0].time], ['Позвонить врачу', dueOf('завтра'), '09:00']);
});

test('Планы: «Задача на завтра: …» и уточнения до двоеточия', () => {
  const t = planner.parseCommand('Задача на завтра: забрать посылку', {}).tasks[0];
  assert.deepEqual([t.title, t.due], ['Забрать посылку', dueOf('завтра')]);
  const u = planner.parseCommand('Задача срочная: продлить домен', {}).tasks[0];
  assert.deepEqual([u.title, u.priority], ['Продлить домен', 3]);
  assert.equal(planner.parseCommand('Задача по физике: тело брошено вверх', {}), null, 'учебная задача — вопрос модели');
});

test('Планы: срочные задачи, общий срок списка, «не забудь», «список дел»', () => {
  const one = (s) => { const t = planner.parseCommand(s, {}).tasks[0]; return [t.title, t.due, t.priority]; };
  assert.deepEqual(one('Срочная задача: позвонить в банк'), ['Позвонить в банк', '', 3]);
  assert.deepEqual(one('Важная задача: продлить домен до 1 декабря'), ['Продлить домен', dueOf('до 1 декабря'), 3]);
  const list = planner.parseCommand('Задачи на завтра: купить хлеб; позвонить маме в понедельник', {}).tasks;
  assert.deepEqual(list.map((t) => [t.title, t.due]), [['Купить хлеб', dueOf('завтра')], ['Позвонить маме', dueOf('в понедельник')]]);
  const list2 = planner.parseCommand('Добавь на завтра задачи: купить хлеб, позвонить маме', {}).tasks;
  assert.deepEqual(list2.map((t) => t.due), [dueOf('завтра'), dueOf('завтра')], 'общий срок — каждой задаче');
  assert.deepEqual(one('Добавь на завтра срочную задачу сдать отчёт в понедельник'), ['Сдать отчёт', dueOf('в понедельник'), 3],
    'свой срок задачи важнее общего, приоритет из уточнения остаётся');
  assert.deepEqual(one('Добавь на завтра срочную задачу сдать отчёт'), ['Сдать отчёт', dueOf('завтра'), 3]);
  assert.deepEqual(one('Не забудь завтра купить хлеб').slice(0, 2), ['Купить хлеб', dueOf('завтра')]);
  assert.deepEqual(one('Напомни про встречу в пятницу').slice(0, 2), ['Не забыть про встречу', dueOf('в пятницу')]);
  assert.equal(one('Добавь в список дел купить хлеб')[0], 'Купить хлеб');
  assert.equal(one('Добавь дело: вынести мусор')[0], 'Вынести мусор');
  assert.deepEqual(planner.parseCommand('Сделай задачу сдать отчёт срочной', {}), { kind: 'priority', target: 'сдать отчёт', priority: 3 }, 'смена приоритета — по-прежнему');
});

test('Заметки: двоеточие и номер внутри названия в кавычках — не начало содержимого', () => {
  const a = notes.parseCommand('Создай заметку «Конспект: JavaScript»: замыкание хранит переменные; промисы описывают результат', {});
  assert.equal(a.title, 'Конспект: JavaScript');
  assert.equal(a.specs.map((s) => s.text || (s.items || []).join(' ')).join(' ').includes('JavaScript»'), false);
  const b = notes.parseCommand('Создай заметку «План выпуска 1.0»: проверить сборку на Linux, обновить README', {});
  assert.equal(b.title, 'План выпуска 1.0');
  assert.ok(!b.specs.some((s) => s.type === 'ol'), '«1.0» из названия — не нумерованный список');
});

test('Заметки: удаление голосом', () => {
  assert.deepEqual(notes.parseCommand('Удали заметку «Покупки»', {}), { kind: 'delete', target: 'Покупки' });
  assert.deepEqual(notes.parseCommand('Удали заметку про отпуск', {}), { kind: 'delete', target: 'отпуск' });
  assert.deepEqual(notes.parseCommand('Удали эту заметку', { noteOpen: true }), { kind: 'delete', target: '' });
  assert.equal(notes.parseCommand('Удали эту заметку', {}), null, 'без открытой заметки удалять нечего');
  assert.equal(notes.parseCommand('Удали из заметки последнюю строку', { noteOpen: true }), null);
});

test('Заметки: только название, если содержание не просили', () => {
  const c = (s) => { const r = notes.parseCommand(s, {}); return r && { kind: r.kind, title: r.title, write: r.write }; };
  // «просто сделай заметку X» — модель ничего не дописывает (write: false)
  assert.deepEqual(c('Сделай заметку дифференциация'), { kind: 'create', title: 'Дифференциация', write: false });
  assert.deepEqual(c('Сделай заметку про дифференциацию'), { kind: 'create', title: 'Дифференциация', write: false });
  assert.deepEqual(c('Создай заметку «Дифференциация»'), { kind: 'create', title: 'Дифференциация', write: false });
  assert.deepEqual(c('Создай заметку на тему рецепта борща'), { kind: 'create', title: 'Рецепт борща', write: false });
  // просят написать: «что такое», «опиши», «подробно»
  assert.deepEqual(c('Сделай заметку по поводу, что такое дифференциация'), { kind: 'create', title: 'Дифференциация', write: true });
  assert.deepEqual(c('Сделай заметку о том, что такое дифференциация'), { kind: 'create', title: 'Дифференциация', write: true });
  assert.deepEqual(c('Создай заметку про дифференциацию и подробно опиши её'), { kind: 'create', title: 'Дифференциация', write: true });
  assert.deepEqual(c('Создай заметку и опиши производную'), { kind: 'create', title: 'Производная', write: true });
  // «со списком задач» — список задач (беглая «о»: «списком»)
  assert.deepEqual(notes.parseCommand('Создай заметку со списком задач', {}).specs.map((s) => s.type), ['todo']);
});

test('Заметки: доработка недавней заметки', () => {
  const f = (s, o = {}) => notes.parseCommand(s, { focus: true, ...o });
  for (const s of ['Сделай, чтоб побольше информации было', 'Сделай подробнее', 'А можно поподробнее?', 'Добавь больше информации',
    'Дополни её примерами', 'Сделай её короче', 'Исправь определение: производная — это предел отношения приращений', 'Сделай заметку подробнее']) {
    assert.deepEqual(f(s), { kind: 'refine', target: '', raw: s }, `«${s}»`);
  }
  // без недавней заметки — это разговор с моделью
  assert.equal(notes.parseCommand('Сделай подробнее', {}), null);
  // новая тема или свой текст — вопрос модели, а не правка заметки
  assert.equal(f('Объясни подробнее, что такое интеграл'), null);
  assert.equal(f('Исправь ошибку в этом коде: for i in range(10) print(i)'), null);
  assert.equal(f('Сократи этот текст: длинный текст'), null);
  assert.equal(f('Добавь в список дел купить хлеб'), null, 'дела — Планам');
  // названная заметка — и без недавней
  assert.deepEqual(notes.parseCommand('Распиши подробнее заметку про дифференциацию', {}), { kind: 'refine', target: 'дифференциацию', raw: 'Распиши подробнее заметку про дифференциацию' });
  assert.equal(notes.parseCommand('Дополни заметку «Дифференциация»: добавь примеры', {}).target, 'Дифференциация');
  // «сделай заметку про X подробнее» о готовой заметке X — доработка, о новой — создание
  const known = { knownNote: (t) => /дифференц/i.test(t) };
  assert.equal(notes.parseCommand('Сделай заметку про дифференциацию подробнее', known).kind, 'refine');
  assert.equal(notes.parseCommand('Сделай заметку про интегралы подробнее', known).kind, 'create');
  // «добавь туда …» после недавней заметки — в неё
  assert.equal(f('Добавь туда список задач: купить, продать').kind, 'append');
  assert.equal(f('Добавь туда пример с производной').kind, 'append');
});

test('Планы: действия с задачей', () => {
  const p = (s) => planner.parseCommand(s, {});
  assert.deepEqual(p('Отметь задачу позвонить Ивану выполненной'), { kind: 'status', target: 'позвонить Ивану', to: 'done' });
  assert.deepEqual(p('Перенеси задачу сдать отчёт в работу'), { kind: 'status', target: 'сдать отчёт', to: 'doing' });
  assert.deepEqual(p('Сделай задачу сдать отчёт срочной'), { kind: 'priority', target: 'сдать отчёт', priority: 3 });
  assert.deepEqual(p('Переименуй задачу сдать отчёт в «Сдать годовой отчёт»'), { kind: 'rename', target: 'сдать отчёт', title: 'Сдать годовой отчёт' });
  assert.deepEqual(p('Разбей задачу по разработке бэкенда на подзадачи'), { kind: 'split', target: 'разработке бэкенда', count: 0 });
  const d = p('Перенеси срок задачи сдать отчёт на понедельник');
  assert.deepEqual([d.kind, d.target, d.date], ['due', 'сдать отчёт', dueOf('на понедельник')]);
  assert.equal(p('Покажи задачи на сегодня').due, 'today');
  assert.equal(p('Что у меня просрочено?').due, 'late');
  assert.deepEqual(p('Создай проект Сайт'), { kind: 'project-create', name: 'Сайт' });
});

test('Статистика: старт таймера', () => {
  const p = (s) => stats.parseCommand(s, {});
  const pick = (r) => r && { kind: r.kind, name: r.name, project: r.project, limit: r.limit, at: r.at };
  assert.deepEqual(pick(p('Я начал программировать')), { kind: 'start', name: 'Программирование', project: '', limit: 0, at: null });
  assert.deepEqual(pick(p('Включи таймер для работы над OmniArchive')), { kind: 'start', name: 'Работа', project: 'OmniArchive', limit: 0, at: null });
  assert.deepEqual(pick(p('Поставь таймер на 25 минут на учёбу')), { kind: 'start', name: 'Учёба', project: '', limit: 25 * MIN, at: null });
  assert.equal(p('Сел за курсовую').name, 'Курсовая');
  assert.equal(p('Засеки время, я сел учить английский').name, 'Английский');
  assert.equal(p('Переключись на дизайн').switch, true);
  assert.equal(p('Запусти помодоро').limit, 25 * MIN);
  assert.deepEqual(pick(p('Поставь помодоро на английский')), { kind: 'start', name: 'Английский', project: '', limit: 25 * MIN, at: null });
  assert.equal(p('Помидоры в холодильник'), null, 'не таймер');
  // время начала — до или после глагола
  assert.deepEqual(p('Я начал работать час назад').at, { ago: HOUR });
  assert.deepEqual(p('Я час назад начал работать').at, { ago: HOUR });
  assert.deepEqual(p('Я с 9 утра программирую').at, { h: 9, m: 0 });
  assert.deepEqual(p('В 14:00 я сел за учёбу').at, { h: 14, m: 0 });
  // рассказ о себе — не команда
  assert.equal(p('Я в университете учусь'), null);
  assert.equal(p('Я с детства учусь музыке'), null);
});

test('Статистика: остановка, запись, отчёт', () => {
  const p = (s) => stats.parseCommand(s, {});
  assert.equal(p('Стоп').kind, 'stop');
  assert.equal(p('Я закончил, сохрани сессию').kind, 'stop');
  assert.deepEqual(p('Сбрось таймер'), { kind: 'discard' });
  assert.deepEqual(p('Продолжи таймер'), { kind: 'resume' });
  assert.deepEqual(p('Что сейчас идёт?'), { kind: 'status' });
  const log = p('Добавь сессию программирования вчера с 14 до 16');
  assert.deepEqual([log.kind, log.name, log.range], ['log', 'Программирование', { from: { h: 14, m: 0 }, to: { h: 16, m: 0 } }]);
  const y = p('Вчера я учился 3 часа');
  assert.deepEqual([y.kind, y.name, y.dur], ['log', 'Учёба', 3 * HOUR]);
  const rep = p('Сколько времени я сегодня потратил на учёбу?');
  assert.deepEqual([rep.kind, rep.period.kind, rep.target.name], ['report', 'day', 'Учёба']);
  assert.equal(p('Покажи статистику за неделю').period.kind, 'week');
  assert.deepEqual(p('Создай занятие Английский'), { kind: 'create-activity', name: 'Английский' });
  assert.deepEqual(p('Открой таймлайн'), { kind: 'open', view: 'timeline', period: null });
});

test('Заметки: короткую диктовку раскладывают правила, длинную оформляет модель', () => {
  const short = notes.parseCommand('Создай заметку Поход: море, горы, палатка, котелок');
  assert.equal(notes.dictatedWords(short), 4);
  assert.ok(notes.dictatedWords(short) < notes.FORMAT_WORDS, 'список из четырёх слов — сразу правилами');
  const words = Array.from({ length: 45 }, (_, i) => `слово${i}`).join(' ');
  const long = notes.parseCommand(`Создай заметку Мысли: ${words}`);
  assert.ok(notes.dictatedWords(long) >= notes.FORMAT_WORDS, 'длинная диктовка — модели');
  assert.equal(notes.dictatedWords(null), 0);
  assert.equal(notes.dictatedWords({ specs: [{ type: 'todo', items: ['купить хлеб', 'позвонить маме'] }] }), 4);
});
