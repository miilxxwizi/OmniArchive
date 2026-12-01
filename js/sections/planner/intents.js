/* OmniArchive · Планы и задачи — команды из ИИ-панели.
 *
 * «Добавь задачу: доделать вёрстку главного меню до пятницы и привяжи к ней файл стилей»,
 * «Задачи: купить билеты; позвонить Пете завтра в 15:00», «Разбей задачу по разработке бэкенда на
 * подзадачи», «Прикрепи к задаче про релиз заметку о релизе», «Отметь задачу X выполненной»,
 * «Перенеси задачу X в работу», «Перенеси срок задачи X на понедельник», «Сделай задачу X срочной»,
 * «Покажи задачи на сегодня», «Что у меня просрочено?», «Создай проект Сайт», «Удали задачу X».
 * Разбор простыми правилами — работает без модели и прощает надиктованную речь. Вне Планов
 * команда должна говорить о задачах (задача, подзадачи, дедлайн, канбан, «в планы») — просьбы к
 * другим разделам («…заметку», «…в архив», «…в проводник», термины) не перехватываются.
 */
import { parseCommand as parseFileQuery } from '../explorer/intents.js';
import { isStatsCommand } from '../stats/intents.js';
import { splitItems } from '../notes/intents.js';
import { parseDue, cutSpans } from './dates.js';
import { norm, cap, cleanName, cleanText, queryWords, scoreTask, MAX_TITLE } from './model.js';

const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');
const WORD = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})(?![\\p{L}\\d])`, 'iu');

/** Слова о Планах — без них вне раздела команда не наша (см. docs/DEVELOPMENT.md). */
export const PLANNER = W('задач|подзадач|дедлайн|канбан|планировщик|(?:в|во)\\s+план(?:ы|ах)?(?![\\p{L}])|на доск[уе](?![\\p{L}])');
const TASK = W('задач|задачк');
const SUBTASK = W('подзадач|шаг(?:и|ов|ам)?(?![\\p{L}])|этап|пункт|чек-?лист');
const FOREIGN_NOUN = 'заметк|термин|словар|чат|диалог|файл|архив|групп|категори|выжимк';
const FILLER = '(?:(?:пожалуйста|плиз|слушай|так|ну|ок|окей|давай|можешь|можно|быстро|срочно|еще|ещё)[,\\s]+)*';

const CREATE_VERB = 'добав\\p{L}*|созда\\p{L}*|постав\\p{L}*|запиш\\p{L}*|записа\\p{L}*|завед\\p{L}*|внес\\p{L}*|закин\\p{L}*|кин\\p{L}*|занес\\p{L}*|сдела\\p{L}*|оформ\\p{L}*';
// «Добавь задачу …», «Создай в проекте Сайт задачу …», «Поставь мне на завтра задачу …»
// (слова между глаголом и «задачу» — группа 1; «добавь к задаче …» — не новая задача)
const CREATE_HEAD = new RegExp(`^${FILLER}(?:${CREATE_VERB})\\s+((?:(?!(?:${FOREIGN_NOUN}|подзадач))\\S+\\s+){0,3}?)(?:нов(?:ую|ые|ая)\\s+|ещ[её]\\s+одну\\s+)?(?<!(?:^|\\s)(?:к|ко|в|во|у|из|для|по|про|от|о|об|с|со)\\s)(задач(?:у|и|ку|ки)(?![\\p{L}]))`, 'iu');
// «Сделай задачу X срочной», «Отметь задачу X выполненной» — это не новая задача
const MARK_TAIL = /(?:срочн|важн|приоритетн|выполненн|сделанн|готов|завершенн|закрыт)\p{L}*\s*[.!]*$/iu;
const HEAD_FILLER = /^(?:мне|нам|себе|пожалуйста|плиз|новую|новые|новая|еще|ещё|одну|одна|сюда|туда|быстро|тоже|также)$/iu;
const NEW_HEAD = new RegExp(`^${FILLER}(?:нов(?:ая|ую|ые)|ещ[её]\\s+одна)\\s+(задач\\p{L}*)`, 'iu');
// «Задача: …», «Задачи: …», «Задача на завтра: …» — уточнение до двоеточия (группа 2) берётся,
// только если это срок или приоритет: «Задача по физике: …» — вопрос модели
const BARE_HEAD = /^(задач[аи])(?:\s+([^:—–\n]{1,40}?))?\s*[:—–-]\s*/iu;
// «Срочная задача: …», «Важные задачи: …» — новые задачи с высоким приоритетом (а не смена приоритета)
const PRIO_HEAD = /^(?:(?:очень|самая|самые)\s+)?(?:срочн|важн|главн)(?:ая|ую|ые|ое)\s+(задач[аи])\s*[:—–-]\s*/iu;
// «Запланируй созвон на завтра», «Добавь в планы: …», «Закинь на доску …»
// «Добавь в список дел …», «Добавь дело: …» — тоже задача
const PLAN_HEAD = new RegExp(`^${FILLER}(?:запланиру\\p{L}*|(?:${CREATE_VERB})\\s+(?:в\\s+план(?:ы|ах)?|на\\s+доску|в\\s+канбан|в\\s+планировщик|в\\s+(?:список\\s+)?дел(?:а)?|(?:нов(?:ое|ые)\\s+)?дел[оа]\\s*[:—–-])(?![\\p{L}]))`, 'iu');
// «Напомни мне завтра позвонить Ивану», «Напомни в пятницу сдать отчёт» — задача со сроком (работает
// и без модели); «Напомни, как зовут…», «Напомни, что такое…» — вопрос модели, не задача
// («мне», «нам» берутся целиком — (?=(…))\1 без отката, иначе «Напомни мне, кто…» прошло бы проверку)
export const REMIND = new RegExp(`^${FILLER}(?:напомни(?:те)?|не\\s+забудь(?:те)?|не\\s+забыть)(?=((?:[,\\s]+(?:мне|нам|пожалуйста))*))\\1[,\\s]+(?!(?:как|что|кто|где|куда|откуда|когда|почему|зачем|какой|какая|какое|какие|каких|сколько|чем|чей|чья|о\\s+ч[её]м|про\\s+что)(?![\\p{L}]))(?=\\S)`, 'iu');

const SPLIT = W('разбе|разби|раздроб|дроб|декомпоз|распиш|расписа|детализ|разлож|подели|раздели|сгенериру|придума|составь|состав|сдела|предлож|добав|напиш');
const ATTACH = W('прикреп|привяж|привяз|приложи|прицеп|свяж|подключи');
const DONE_WORD = W('выполнен|сделан|готов(?:а|ой|ым|о)?(?![\\p{L}])|заверш[её]н|законч|закрыт');
const DONE_VERB = W('отмет|помет|закрой|закрыть|заверши|завершить|выполни|выполнил|сделал|сделай|закончил|завершил|готово');
const MOVE = W('перенес|перемест|передвин|перевед|верни|отправь|возьми|взять|начни|начать|положи|сдвин');
const DUE_WORD = W('срок|дедлайн');
const PRIO_WORD = W('приоритет|срочн|важн');
const DELETE = W('удали|удалить|убери|сотри|выкин|вычеркни');
const FIND = W('покаж|показ|найд|найт|поищ|ищи|открой|открыть|выведи|какие|какая|что у меня|что на |что горит|сколько|список задач|мои задачи|есть ли');
const QUESTION_OK = W('у меня|на сегодня|на завтра|на неделю|на этой неделе|просроч|горит|горящ|в работе|в планах|на доске|мои задачи|сколько задач|в проекте|по проекту|проекта');
// «Что у меня на сегодня?», «Что у меня просрочено?», «Что мне нужно сделать завтра?» — о своих делах
const MY_PLANS = /^(?:а\s+)?(?:что|какие\s+(?:дела|планы)|сколько\s+дел)\s+(?:у\s+меня|мне\s+(?:нужно|надо)(?:\s+сделать)?)\s+(?:(?:на|за)\s+(?:сегодня|завтра|неделю|этой\s+неделе)|сегодня|завтра|просрочен\p{L}*|горит|в\s+работе)/iu;
const PROJECT_CREATE = new RegExp(`^${FILLER}(?:созда\\p{L}*|завед\\p{L}*|добав\\p{L}*|начни|нача\\p{L}*)\\s+(?:нов\\p{L}*\\s+)?проект\\s+(.+)$`, 'iu');
const THIS_TASK = WORD('эт(?:у|а|ой|им)|е[её]|нее|ней|него|нему|н[её]м|текущ\\p{L}*|открыт\\p{L}*|выбранн\\p{L}*|последн\\p{L}*|только что');

// ───────── вложения ─────────
const KINDS = [
  ['notes', W('заметк|страничк|страниц[уыае]? (?:в|из) заметок|конспект|записк')],
  ['chats', W('чат|диалог|переписк|разговор|сесси|беседу|беседа')],
  ['archive', W('стать[юяи]|ссылк|материал|промпт|цитат|сниппет|закладк|референс|из архива|в архиве|архивн')],
  ['explorer', W('файл|документ|картинк|изображени|фото|скрин|снимок|таблиц|презентац|pdf|пдф|скрипт|код|стил|css|html|js|исходник|макет|видео|аудио|запис[ьи] голоса|из проводника|в проводнике|отчет|договор')],
];
const ARCHIVE_KIND = [
  ['article', W('стать')], ['link', W('ссылк|закладк')], ['prompt', W('промпт')], ['quote', W('цитат')],
  ['code', W('сниппет|код(?!ировк)')], ['image', W('референс|картинк|скрин')],
];
const LATEST = W('последн|свеж|недавн|новейш|только что');
const SELF_FILES = W('эт(?:от|и|о|у) файл|эт(?:от|и|о|у) документ|вложени|прикрепл[её]нн|эт(?:у|и) картин|эт(?:о|и) фото|из сообщения');

/** Пункты вложения: «файл стилей и заметку про релиз» → [{ section, phrase, … }]. */
export function parseAttach(phrase, { hasFiles = false } = {}) {
  const src = cleanText(phrase).replace(/^(?:к\s+(?:ней|нему|задаче|этой задаче)\s+)/iu, '');
  if (!src) return [];
  // делим по «и», «,» — только там, где дальше снова вид вложения
  const kindAt = (s) => KINDS.some(([, re]) => new RegExp(`^(?:${re.source})`, 'iu').test(s.replace(/^(?:ещ[её]|также|и|а|мою|мой|мои|ту|тот|те|эту|этот|эти|последн\p{L}*|свеж\p{L}*)\s+/iu, '')));
  const parts = [];
  let rest = src;
  for (;;) {
    const m = /\s*(?:,\s*(?:и\s+|а также\s+)?|\s+и\s+|\s+а также\s+)/iu.exec(rest);
    if (!m) break;
    const tail = rest.slice(m.index + m[0].length);
    if (!kindAt(tail)) {
      // «и» внутри названия («про релиз и маркетинг») — ищем следующее
      const next = rest.slice(m.index + m[0].length);
      const deeper = /\s*(?:,\s*(?:и\s+)?|\s+и\s+)/iu.exec(next);
      if (!deeper) break;
      const tail2 = next.slice(deeper.index + deeper[0].length);
      if (!kindAt(tail2)) break;
      parts.push(rest.slice(0, m.index + m[0].length + deeper.index));
      rest = tail2;
      continue;
    }
    parts.push(rest.slice(0, m.index));
    rest = tail;
  }
  parts.push(rest);
  const out = [];
  for (const raw of parts) {
    const p = cleanText(raw);
    if (!p) continue;
    const n = norm(p);
    let section = (KINDS.find(([, re]) => re.test(n)) || [null])[0];
    if (/из проводника|в проводнике/.test(n)) section = 'explorer';
    if (/из архива|в архиве/.test(n)) section = 'archive';
    if (/из заметок|в заметках/.test(n)) section = 'notes';
    if (/из чатов|в чатах/.test(n)) section = 'chats';
    const self = hasFiles && (SELF_FILES.test(n) || /^(?:эт(?:о|от|и)|их|его)$/.test(n));
    if (self) { out.push({ section: 'message', phrase: p }); continue; }
    if (!section) continue;
    const spec = { section, phrase: p, latest: LATEST.test(n), query: '' };
    if (section === 'explorer') {
      const q = parseFileQuery(`найди ${p.replace(/(?:из|в)\s+проводник\p{L}*/iu, '')}`);
      spec.cats = q.cats;
      spec.terms = q.terms;
      spec.latest = spec.latest || q.latest;
    } else {
      if (section === 'archive') spec.kind = (ARCHIVE_KIND.find(([, re]) => re.test(n)) || [''])[0];
      spec.query = queryOf(p);
    }
    out.push(spec);
  }
  return out;
}

/** Что искать во вложении: «заметку про релиз» → «релиз», «чат с названием API» → «API». */
function queryOf(p) {
  const q = /[«"“„]([^»"”“„]{1,80})[»"”“]/.exec(p);
  if (q) return q[1];
  const m = /(?:^|\s)(?:про|о|об|обо|по|на тему|с названием|под названием|называется|насч[её]т|связанн\p{L}* с|где)\s+(.+)$/iu.exec(p);
  const src = m ? m[1] : p;
  return src.split(/\s+/).filter((w) => {
    const n = norm(w).replace(/[^\p{L}\d#+.-]/gu, '');
    return n && !KINDS.some(([, re]) => re.test(n)) && !LATEST.test(n) &&
      !/^(мою|мой|мои|ту|тот|те|эту|этот|эти|из|в|во|с|со|на|к|и|а|архива|архиве|заметок|заметках|чатов|чатах|проводника|проводнике|последн\p{L}*|самую|самый)$/u.test(n);
  }).join(' ');
}

// ───────── задача из текста ─────────
const PRIO_RES = [
  [3, W('(?:с|со)\\s+высоким\\s+приоритетом|высок\\p{L}*\\s+приоритет\\p{L}*|приоритет\\p{L}*\\s*[:—–-]?\\s*высок\\p{L}*|очень\\s+срочн\\p{L}*|срочн\\p{L}*|важн\\p{L}*|горящ\\p{L}*|asap|!!+')],
  [2, W('(?:с|со)\\s+средним\\s+приоритетом|средн\\p{L}*\\s+приоритет\\p{L}*|приоритет\\p{L}*\\s*[:—–-]?\\s*средн\\p{L}*')],
  [1, W('(?:с|со)\\s+низким\\s+приоритетом|низк\\p{L}*\\s+приоритет\\p{L}*|приоритет\\p{L}*\\s*[:—–-]?\\s*низк\\p{L}*|не\\s*срочн\\p{L}*|не\\s+важн\\p{L}*|когда-нибудь|когда будет время|на досуге')],
];

/** Приоритет в тексте → { v, span } | null. */
export function parsePriority(text) {
  const t = norm(text);
  // «не срочно» раньше «срочно»
  const order = [PRIO_RES[2], PRIO_RES[0], PRIO_RES[1]];
  for (const [v, rx] of order) {
    const m = new RegExp(rx.source, 'iu').exec(t);
    if (m) return { v, span: [m.index, m.index + m[0].length] };
  }
  return null;
}

const STOP_TAIL = '(?=$|[,.;:!?]|\\s+(?:и|а|с|со|до|к|на|в|во|срок|дедлайн|приоритет|срочно|сегодня|завтра|послезавтра|через)(?:\\s|$))';

/**
 * Поля задачи из свободного текста: название, срок, приоритет, проект, колонка, описание, подзадачи
 * и вложения. → { title, due, time, priority, project, status, desc, subtasks, attach }.
 */
export function parseTaskText(raw, { hasFiles = false } = {}) {
  let text = cleanText(String(raw || '').replace(/\r/g, '').replace(/\n+/g, '; '));
  const r = { title: '', due: '', time: '', priority: null, project: '', status: '', desc: '', subtasks: [], attach: [] };
  let m;
  // описание после «описание:» / «подробности:»
  m = /(?:[,;.]\s*|\s+)(?:описание|подробност\p{L}*|детали|комментари\p{L}*)\s*[:—–-]\s*(.+)$/iu.exec(text);
  if (m) { r.desc = m[1].trim(); text = text.slice(0, m.index); }
  // подзадачи после «подзадачи:», «с шагами: …»
  m = /(?:[,;.]\s*|\s+)(?:(?:и\s+)?(?:с|со)\s+)?(?:подзадач\p{L}*|шаг(?:ами|и)|пункт(?:ами|ы)|чек-?лист\p{L}*)\s*[:—–-]\s*(.+)$/iu.exec(text);
  if (m) { r.subtasks = splitItems(m[1]).slice(0, 30); text = text.slice(0, m.index); }
  // вложения: «… и привяжи к ней файл стилей», «… с файлом report.pdf»
  m = /(?:[,;]\s*|\s+)(?:(?:и|а также|также|а ещ[её])\s+)?(?:привяж\p{L}*|привяз\p{L}*|прикреп\p{L}*|приложи\p{L}*|прицеп\p{L}*|свяж\p{L}*|подключи\p{L}*|добавь\s+к\s+(?:ней|задаче))(?:\s+(?:к|ко)\s+(?:ней|нему|задаче|этой\s+задаче))?\s+(.+)$/iu.exec(text);
  if (m) { r.attach = parseAttach(m[1], { hasFiles }); text = text.slice(0, m.index); }
  else {
    m = /\s+(?:вместе\s+)?(?:с|со)\s+((?:файл(?:ом|ами)|документ(?:ом|ами)|заметк(?:ой|ами)|стать(?:ей|ями)|чат(?:ом|ами)|материал(?:ом|ами)|ссылк(?:ой|ами))(?:\s.+)?)$/iu.exec(text);
    if (m) {
      const p = m[1].replace(/^файл(?:ом|ами)/iu, 'файл').replace(/^документ(?:ом|ами)/iu, 'документ').replace(/^заметк(?:ой|ами)/iu, 'заметку')
        .replace(/^стать(?:ей|ями)/iu, 'статью').replace(/^чат(?:ом|ами)/iu, 'чат').replace(/^материал(?:ом|ами)/iu, 'материал').replace(/^ссылк(?:ой|ами)/iu, 'ссылку');
      r.attach = parseAttach(p, { hasFiles });
      if (r.attach.length) text = text.slice(0, m.index);
    }
  }
  const spans = [];
  // проект: «в проект Сайт», «для проекта «Ремонт»»
  m = new RegExp(`(?:^|\\s)(?:в|во|для|по)\\s+проект(?:е|у|а)?\\s+(?:[«"“„]([^»"”“„]{1,60})[»"”“]|([\\p{L}\\d][\\p{L}\\d+#.\\- ]{0,40}?)${STOP_TAIL})`, 'iu').exec(text);
  if (m) { r.project = cleanName(m[1] || m[2]); spans.push([m.index, m.index + m[0].length]); }
  // колонка: «сразу в работу», «в колонку Ревью»
  m = /(?:^|\s)(?:(?:и\s+)?сразу\s+)?(?:(?:взять|возьми|положи|поставь)\s+)?в\s+работу(?![\p{L}])/iu.exec(text);
  if (m) { r.status = 'doing'; spans.push([m.index, m.index + m[0].length]); }
  m = /(?:^|\s)(?:в|во)\s+(?:колонк\p{L}*|статус\p{L}*|столбец|столбц\p{L}*)\s+[«"“„]?([^»"”“„,.;:!?]{1,40}?)[»"”“]?(?=$|[,.;:!?]|\s+(?:и|с|до|к|на|срок)\s)/iu.exec(text);
  if (m) { r.status = 'name:' + cleanName(m[1]); spans.push([m.index, m.index + m[0].length]); }
  // приоритет
  const pr = parsePriority(text);
  if (pr) { r.priority = pr.v; spans.push(pr.span); }
  // срок
  const due = parseDue(text);
  if (due) { r.due = due.date; r.time = due.time; spans.push(...due.spans); }
  let title = cutSpans(text, spans.filter(([a, b]) => !spans.some(([x, y]) => (x < a && y >= b) || (x <= a && y > b))));
  title = title
    // «не забыть про встречу» — остаётся целиком (иначе название начнётся с «про»)
    .replace(/^(?:о том,?\s+)?(?:что(?:бы)?|чтоб|надо|нужно|необходимо|не забыть(?!\s+(?:про|о|об)\s)|не забудь(?!\s+(?:про|о|об)\s))\s+/iu, '')
    .replace(/^[\s:—–-]+|[\s,;:—–-]+$/g, '')
    .replace(/\s+(?:и|а|но)$/iu, '')
    .replace(/^[«"“„](.+)[»"”“]$/u, '$1')
    .trim();
  r.title = cap(title).slice(0, MAX_TITLE);
  return r;
}

// ───────── какая задача имеется в виду ─────────
/** Задача по словам из команды: лучшее совпадение, если оно однозначное. → { task, score } | null */
export function findTask(phrase, tasks, projectName = () => '') {
  const q = /[«"“„]([^»"”“„]{1,120})[»"”“]/.exec(phrase);
  const words = queryWords(q ? q[1] : phrase);
  if (!words.length) return null;
  const exact = tasks.find((t) => norm(t.title) === norm(q ? q[1] : phrase).trim());
  if (exact) return { task: exact, score: 2 };
  let best = null, second = 0;
  for (const t of tasks) {
    const s = scoreTask(t, words, projectName(t));
    if (!best || s > best.score) { second = best ? best.score : 0; best = { task: t, score: s }; }
    else if (s > second) second = s;
  }
  if (!best || best.score < 0.6) return null;
  if (best.score - second < 0.15 && second >= 0.6) {
    // неоднозначно: свежая задача из равных
    const top = tasks.filter((t) => scoreTask(t, words, projectName(t)) >= best.score - 0.01);
    if (top.length > 1) return { task: top.sort((a, b) => b.updated - a.updated)[0], score: best.score, ambiguous: top.length };
  }
  return best;
}

/** Слова, называющие задачу: «задачу по разработке бэкенда на подзадачи» → «разработке бэкенда». */
function taskPhrase(text, { stop = null } = {}) {
  const m = /(?<![\p{L}\d])(?:задач\p{L}*|задачк\p{L}*)\s*(.*)$/iu.exec(text);
  if (!m) return '';
  let s = m[1];
  if (stop) {
    const k = stop.exec(s);
    if (k) s = s.slice(0, k.index);
  }
  // «Удали задачу, купить хлеб» (запятые расставляет распознавание речи), «…задачу «Купить хлеб»»
  return cleanText(s
    .replace(/^[\s,:;—–-]+/u, '')
    .replace(/^(?:с\s+названием|под\s+названием|называется|которая называется|по|про|о|об|обо|насч[её]т|для|номер)\s+/iu, '')
    .replace(/[\s,;:—–?!.-]+$/u, '')
    .replace(/^[«"“„](.+)[»"”“]$/u, '$1'));
}

// ───────── разбор сообщения ─────────
/**
 * ctx: { inPlanner — раздел открыт, hasFiles, columns, projects }.
 * → null (не наше) | { kind, … } — см. switch в index.js.
 */
export function parseCommand(raw, { inPlanner = false, hasFiles = false, columns = [], projects = [] } = {}) {
  const text = cleanText(String(raw || '').replace(/\r/g, ''));
  if (!text) return null;
  const t = norm(text);
  const mentions = PLANNER.test(t) || MY_PLANS.test(text);
  const question = /\?\s*$/.test(text);
  let m;
  // тайм-трекер («Покажи статистику за неделю», «Создай проект Сайт в трекере») — Статистике
  if (!mentions && isStatsCommand(text)) return null;
  // напоминание — новая задача со сроком
  if (!question && REMIND.test(text)) {
    // «Напомни про встречу в пятницу» → «Не забыть про встречу»
    const body = text.replace(REMIND, '').replace(/^(?=(?:про|о|об)\s)/iu, 'не забыть ');
    return createCmd(text, body, { hasFiles });
  }

  // ───── проект ─────
  m = PROJECT_CREATE.exec(text);
  if (m && !W(FOREIGN_NOUN).test(norm(m[1]).split(/\s+/)[0] || '')) {
    const name = cleanName(m[1].replace(/^(?:с\s+названием|под\s+названием|называется)\s+/iu, ''));
    if (name && (inPlanner || !question)) return { kind: 'project-create', name };
  }
  if (!mentions && !inPlanner) {
    if (PLAN_HEAD.test(text)) return createCmd(text, text.replace(PLAN_HEAD, ''), { hasFiles });
    return null;
  }
  // просьбы к другим разделам: термины и словарь — всегда их; «…в архив», «…в проводник» — их,
  // если это место назначения («сохрани список задач в архив»)
  if (/(?<![\p{L}])(?:термин|словар)/iu.test(t)) return null;
  if (/(?:^|\s)(?:в|во)\s+(?:архив|проводник|хранилищ)(?![\p{L}])/iu.test(t) && !ATTACH.test(t)) return null;
  // «создай заметку со списком задач» — заметка, не задача
  const noteAt = t.search(/заметк/), taskAt = t.search(/задач/);
  if (noteAt >= 0 && (taskAt < 0 || noteAt < taskAt) && !ATTACH.test(t.slice(0, noteAt))) return null;

  // ───── новая задача ─────
  const ch = MARK_TAIL.test(text) && /^(?:\S+[,\s]+){0,2}?(?:сдела|пометь|отметь|постав)/iu.test(text) ? null : CREATE_HEAD.exec(text);
  let bare = BARE_HEAD.exec(text);
  if (bare && bare[2] && !parseDue(bare[2]) && !PRIO_WORD.test(bare[2])) bare = null;
  const prio = PRIO_HEAD.exec(text);
  const head = ch || NEW_HEAD.exec(text) || prio || bare || PLAN_HEAD.exec(text);
  if (head && !SUBTASK.test(norm(head[0])) && !(question && !inPlanner)) {
    const body = text.slice(head.index + head[0].length);
    // «Добавь на завтра срочную задачу …», «Задачи на завтра: …» — слова до «задачу» или до двоеточия
    // тоже про неё (срок, приоритет, проект); в списке задач — про каждую
    const common = ch ? ch[1].split(/\s+/).filter((w) => w && !HEAD_FILLER.test(w)).join(' ')
      : head === bare ? bare[2] || '' : head === prio ? 'срочно' : '';
    const word = ch ? ch[2] : head[1] || head[0];
    return createCmd(text, body, { hasFiles, plural: /задачи$/iu.test(word), common });
  }

  // ───── подзадачи: добавить свои или разбить моделью ─────
  if (SUBTASK.test(t) || /(?:разбе|разби|раздроб|декомпоз|распиш|детализ)/iu.test(t)) {
    const colon = text.indexOf(':');
    const items = colon >= 0 ? splitItems(text.slice(colon + 1)) : [];
    const verbAdd = /^(?:\S+\s+)?(?:добав|допиш|внес|запиш|занес)/iu.test(text);
    // «Добавь подзадачу «написать тесты» к задаче бэкенд»
    m = /подзадач\p{L}*\s+[«"“„]([^»"”“„]{1,200})[»"”“]/iu.exec(text);
    if (verbAdd && (items.length || m)) {
      const before = colon >= 0 ? text.slice(0, colon) : text;
      const target = taskPhrase(before.replace(/подзадач\p{L}*(?:\s+[«"“„][^»"”“„]*[»"”“])?/iu, ''), { stop: /\s*(?:подзадач|пункт)/iu });
      return { kind: 'subtask-add', target, items: items.length ? items : [m[1]], self: !target || THIS_TASK.test(norm(before)) };
    }
    if (SPLIT.test(t) && !question) {
      const n = /(?:на|в)\s+(\d{1,2})\s*(?:подзадач|шаг|пункт|этап|част)/iu.exec(text);
      let target = taskPhrase(text, { stop: /\s*(?:на|в)\s+(?:\d{1,2}\s*)?(?:подзадач|шаг|пункт|этап|част|мелк|чек-?лист|более мелк|составн)/iu });
      if (!target) {
        // «Разбей на подзадачи задачу X» / «Составь чек-лист для X»
        m = /(?:для|по)\s+(?!задач)(.+)$/iu.exec(text.replace(/(?:на|в)\s+(?:\d{1,2}\s*)?(?:подзадач|шаг|пункт|этап|част)\p{L}*/iu, ''));
        if (m && !TASK.test(norm(m[1]))) target = cleanText(m[1].replace(/[?!.]+$/, ''));
      }
      if (THIS_TASK.test(norm(target)) && queryWords(target).length <= 1) target = '';
      if (!inPlanner && !mentions) return null;
      return { kind: 'split', target, count: n ? Math.min(12, +n[1]) : 0 };
    }
  }

  // ───── вложения к задаче ─────
  if (ATTACH.test(t) && TASK.test(t) || (ATTACH.test(t) && inPlanner)) {
    // «к задаче X» — где-то в тексте; что прикрепить — остальное
    m = /(?:^|\s)(?:к|ко)\s+((?:этой|текущей|открытой|последней|моей)\s+)?задач\p{L}*/iu.exec(text);
    const verb = new RegExp(`^${FILLER}(?:\\p{L}*(?:прикреп|привяж|привяз|приложи|прицеп|свяж|подключи)\\p{L}*)\\s*`, 'iu');
    let target = '', what = text;
    if (m) {
      const after = text.slice(m.index + m[0].length);
      // название задачи — до первого вида вложения
      const kinds = KINDS.map(([, re]) => re.source).join('|');
      const k = new RegExp(`(?:^|\\s)(?:(?:мою|мой|мои|эту|этот|эти|последн\\p{L}*|свеж\\p{L}*)\\s+)?(?:${kinds})`, 'iu').exec(after);
      target = cleanText(k ? after.slice(0, k.index) : after).replace(/^(?:с\s+названием|под\s+названием|по|про|о|об|для)\s+/iu, '');
      what = cleanText(text.slice(0, m.index) + ' ' + (k ? after.slice(k.index) : ''));
      if (m[1]) target = '';
    } else {
      m = /(?:^|\s)(?:к|ко)\s+(?:ней|нему|этой|ней же)(?![\p{L}])/iu.exec(text);
      if (m) what = cleanText(text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length));
    }
    what = what.replace(verb, '');
    const attach = parseAttach(what, { hasFiles });
    if (attach.length || (hasFiles && inPlanner)) return { kind: 'attach', target, attach: attach.length ? attach : [{ section: 'message', phrase: '' }] };
    if (inPlanner || mentions) return { kind: 'attach', target, attach: [], pick: true };
  }

  // ───── переименовать: «Переименуй задачу X в «Y»», «Назови задачу X: Y» ─────
  // новое название в кавычках — надёжнее: «в» может встретиться и в старом названии
  m = /(?:переименуй|переназови|назови|измени название|поменяй название)\s+(?:у\s+)?задач\p{L}*\s+(.+?)(?:\s+(?:в|на)\s+|\s*[:—–]\s*)[«"“„]([^»"”“„]+)[»"”“]\s*[.!]?$/iu.exec(text) ||
    /(?:переименуй|переназови|назови|измени название|поменяй название)\s+(?:у\s+)?задач\p{L}*\s+(.+?)(?:\s+(?:в|на)\s+|\s*[:—–]\s*)([^«»"”“„]+?)\s*[.!]?$/iu.exec(text);
  if (m && !question) return { kind: 'rename', target: cleanText(m[1].replace(/^[«"“„]|[»"”“]$/g, '')), title: cap(cleanText(m[2])) };

  // ───── удалить ─────
  if (DELETE.test(t) && TASK.test(t) && !/(?:срок|дедлайн|приоритет|вложени|подзадач)/iu.test(t) && !question) {
    return { kind: 'delete', target: taskPhrase(text), done: /(?:выполненн|готов|сделанн|завершенн)\p{L}*\s+задач/iu.test(t) };
  }

  // ───── срок ─────
  const due = parseDue(text);
  if (DUE_WORD.test(t) && /(?:убери|удали|сними|без)\s+(?:срок|дедлайн)/iu.test(t)) {
    return { kind: 'due', target: taskPhrase(text.replace(/(?:убери|удали|сними)\s+(?:срок|дедлайн)\p{L}*\s*(?:у|с|для)?\s*/iu, ''), {}), date: '', time: '' };
  }
  if (due && TASK.test(t) && (DUE_WORD.test(t) || MOVE.test(t) || /(?:постав|назнач|установ|измени|смени|продли)/iu.test(t)) && !/в\s+(?:работу|колонк|статус|готов)/iu.test(t)) {
    const cut = cutSpans(text, due.spans);
    const target = taskPhrase(cut.replace(/(?:срок|дедлайн)\p{L}*\s*(?:у|для|по)?\s*/iu, ''), { stop: /\s+(?:на|до|к)\s*$/iu });
    return { kind: 'due', target, date: due.date, time: due.time };
  }

  // ───── приоритет ─────
  const pr = parsePriority(text);
  if (pr && TASK.test(t) && (PRIO_WORD.test(t) || /(?:сделай|пометь|отметь|постав|назнач)/iu.test(t)) && !question) {
    const cut = cutSpans(text, [pr.span]);
    return { kind: 'priority', target: taskPhrase(cut.replace(/(?:приоритет)\p{L}*/iu, ''), {}), priority: pr.v };
  }

  // ───── статус: выполнена, в работу, в колонку ─────
  if (TASK.test(t) && !question && (DONE_VERB.test(t) && DONE_WORD.test(t) || /(?:закрой|заверши|выполни|готово)/iu.test(t) ||
    /задач\p{L}*\s+.+\s+(?:готова|выполнена|сделана|закрыта)/iu.test(t) || /(?:сделал|выполнил|закончил|завершил|доделал)\p{L}*\s+задач/iu.test(t))) {
    const target = taskPhrase(text, { stop: /\s+(?:как\s+)?(?:выполнен|сделан|готов|заверш|закрыт|законч)\p{L}*/iu });
    return { kind: 'status', target, to: 'done' };
  }
  if (TASK.test(t) && MOVE.test(t) && !question) {
    m = /(?:^|\s)(?:в|во|на)\s+(?:колонк\p{L}*\s+|статус\p{L}*\s+|столб\p{L}*\s+)?[«"“„]?([^»"”“„,.;!?]{2,40}?)[»"”“]?\s*$/iu.exec(text);
    let to = '';
    if (/в\s+работу|возьми|взять|начни|начать/iu.test(t)) to = 'doing';
    else if (/(?:в|во)\s+(?:готов|выполненн|сделанн)/iu.test(t)) to = 'done';
    else if (/(?:в|во)\s+(?:запланирован|план(?:ы|е)?(?![\p{L}])|очередь|бэклог|backlog|к выполнению)/iu.test(t)) to = 'todo';
    else if (m) to = 'name:' + cleanName(m[1]);
    if (to) {
      const target = taskPhrase(text, { stop: /\s+(?:в|во|на)\s+(?:работу|колонк|статус|столб|готов|запланирован|очередь|бэклог|[«"“„])|\s+(?:в|во|на)\s+\S+\s*$/iu });
      return { kind: 'status', target: target.replace(/^(?:в\s+работу)\s*/iu, ''), to };
    }
  }

  // ───── открыть задачу, показать задачи ─────
  const mine = MY_PLANS.test(text);
  if (FIND.test(t) || mine || (question && QUESTION_OK.test(t)) || /^(?:канбан|доска|планы|мои задачи|список задач)$/iu.test(t)) {
    // «Какие задачи решает Kubernetes?» — вопрос модели, а не поиск по задачам
    if (question && !QUESTION_OK.test(t) && !mine) return null;
    const f = { kind: 'find', due: '', query: '', project: '', view: '' };
    if (/канбан|доск/iu.test(t)) f.view = 'board';
    else if (/списк|список/iu.test(t)) f.view = 'list';
    if (/просроч|горит|горящ|опазд|не успе/iu.test(t)) f.due = 'late';
    else if (/(?<![\p{L}])(?:сегодня|сегодняшн)/iu.test(t)) f.due = 'today';
    else if (/(?<![\p{L}])(?:завтра|завтрашн)/iu.test(t)) f.due = 'tomorrow';
    else if (/недел/iu.test(t)) f.due = 'week';
    else if (/без\s+срока/iu.test(t)) f.due = 'none';
    if (/в\s+работе/iu.test(t)) f.status = 'doing';
    else if (/выполненн|сделанн|готов(?:ые|ых)|заверш[её]нн/iu.test(t)) f.status = 'done';
    m = /проект\p{L}*\s+[«"“„]?([^»"”“„,.;!?]{1,40}?)[»"”“]?(?=$|[,.;!?]|\s+(?:на|за|с|и)\s)/iu.exec(text);
    if (m) f.project = cleanName(m[1]);
    m = /(?<![\p{L}\d])(?:про|о|об|по|с названием|связанн\p{L}* с|со словом)\s+(.+?)\s*\??$/iu.exec(text);
    if (m && !/^(?:сегодня|завтра|неделю|этой неделе|проект)/iu.test(m[1])) f.query = cleanText(m[1]);
    // «Открой задачу X» — сразу её
    const one = /(?:открой|покажи|найди)\s+(?:мне\s+)?задачу\s+(.+?)\s*\??$/iu.exec(text);
    if (one && !f.due) { f.open = true; f.query = cleanText(one[1].replace(/^(?:про|о|об|по|с названием)\s+/iu, '')); }
    return f;
  }
  return null;
}

function createCmd(text, body, { hasFiles = false, plural = false, common = '' } = {}) {
  const b = String(body || '').replace(/^\s*[:—–-]\s*/, '').trim();
  // общее уточнение (срок, приоритет, проект) — каждой задаче; если у задачи свой срок,
  // от уточнения берётся всё, кроме срока («на завтра срочную» → «срочную»)
  const withCommon = (s) => {
    if (!common) return s;
    const d = parseDue(common);
    const extra = d && parseDue(s) ? cutSpans(common, d.spans) : common;
    return extra ? `${s} ${extra}` : s;
  };
  // несколько задач: «Задачи: купить билеты; позвонить Пете завтра»
  if (plural) {
    const items = /[;\n]/.test(b) || /,/.test(b) ? splitItems(b) : [];
    if (items.length > 1) return { kind: 'create', tasks: items.map((s) => parseTaskText(withCommon(s), { hasFiles: false })), files: hasFiles };
  }
  const task = parseTaskText(withCommon(b), { hasFiles });
  return { kind: 'create', tasks: [task], files: hasFiles };
}
