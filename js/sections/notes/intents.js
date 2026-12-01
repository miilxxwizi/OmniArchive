/* OmniArchive · Заметки — команды из ИИ-панели.
 *
 * «Создай новую заметку на тему архитектуры проекта и добавь туда список задач: …»,
 * «Сделай из этого заметку» (с фото или документом), «Добавь сюда таблицу», «Найди заметку про
 * релиз», «Найди все термины, связанные с Python, и выведи список», «Термин API — это …»,
 * «Обнови значение термина кэш: …», «Что такое замыкание?», «Удали термин …».
 * Разбор простыми правилами — работает без модели и прощает надиктованную речь.
 */

import { isStatsCommand } from '../stats/intents.js';

const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');

const NOTE = W('заметк|записк|страничк|конспект');
const CREATE = W('созда|сдела|завед|нач(?:ни|ать|ну)|оформ|составь|состав|напиш|набросай|подготов|запиш[иу] (?:новую|в новую)');
const FROM = W('из (?:этого|этих|него|неё|нее|них|вложени|файл|фото|документ|картин|скрин|снимк|материал|прикрепл)|по (?:этому|этим) (?:файл|фото|документ)');
const APPEND = W('добав|допиш|дополн|вставь|внеси|занеси|запиши|прибав');
const HERE = W('сюда|туда|в (?:эту|текущую|открытую|мою|ту) заметку|в заметку|в неё|в нее|к заметке|в конец');
const FIND = W('найд|найт|поищ|ищи|покаж|открой|выведи|перечисл|какие|список');
const TERMS = W('термин|словар|понят|определени');
const DEFINE = W('что такое|что значит|что означает|значение (?:термина|слова)|определение (?:термина|слова)|напомни,? что');
const DELETE = W('удали|убери|сотри|вычеркни');
// «Удали заметку Покупки» — группа 2 — название; «Удали эту заметку» — открытая (группа 1)
// (после «заметку» распознавание речи ставит запятую: «Удали заметку, заметка для Бахи»)
const NOTE_DELETE = /^(?:(?:пожалуйста|а|ну)[,\s]+)?(?:удали|удалить|сотри|выкинь)\s+(?:мне\s+)?(эт[уи]\s+|текущ\p{L}*\s+|открыт\p{L}*\s+)?заметк[уи](?:[\s,:—–-]+(?:котор\p{L}*\s+называ\p{L}*|с\s+названием|под\s+названием|про|о|об))?(?:[\s,:—–-]+(.+?))?\s*[.!]*$/iu;
// просьбы к Архиву («добавь в архив …», «…в категорию Статьи») — не наши, если не про заметку
const ARCHIVE = W('архив(?:е|у|а|ом)?(?![\\p{L}\\d])|архивир|в (?:групп|категори)');
// просьбы к Планам («добавь задачу …», «разбей задачу на подзадачи») — не наши, если не про заметку
// и не «добавь сюда задачи» в открытой заметке
const PLANNER = W('задач|подзадач|дедлайн|канбан|планировщик|(?:в|во)\\s+план(?:ы|ах)?(?![\\p{L}])|на доск[уе](?![\\p{L}])');
const HERE_ONLY = W('сюда(?![\\p{L}])|в (?:эту|текущую|открытую) заметку');
// после недавней заметки «добавь туда список задач» — тоже в неё
const HERE_FOCUS = W('сюда(?![\\p{L}])|туда(?![\\p{L}])|в\\s+н[её]е(?![\\p{L}])|в\\s+н[её]й(?![\\p{L}])|в (?:эту|текущую|открытую) заметку');

// Просят написать содержание, а не только завести заметку: «опиши», «объясни», «что такое …»,
// «подробно», «с примерами». Без этого заметка создаётся только с названием (и тем, что продиктовали).
const CONTENT = W('опиш|описан|объясн|расскаж|распиш|изложи|поясн|растолку|напиши\\s+(?:о|об|про|что|как|текст|статью|подробн|кратко|немного|пару)(?![\\p{L}])|что\\s+такое|что\\s+значит|что\\s+означает|как\\s+работает|в\\s+ч[её]м\\s+(?:суть|смысл)|почему|зачем|чем\\s+отлича|о\\s+том,?\\s+(?:что|как|почему|зачем)|подробн|детальн|развернут|развёрнут|с\\s+(?:описанием|определением|объяснением|примерами|формулами|пояснени)|определени|основн\\p{L}*\\s+(?:понят|иде|мысл|формул|правил|свойств|тезис)|шпаргалк|реферат|конспект\\s+(?:по|о|об|про)');

// Доработать уже созданную заметку: «сделай подробнее», «добавь больше информации», «распиши»,
// «дополни её», «перепиши проще», «сократи», «исправь ошибки», «добавь примеры». Без слова «заметка»
// это относится к открытой или только что созданной заметке (focus в parseCommand).
const REFINE = W('подробн|поподробн|детальн|детальнее|развернут|развёрнут|побольше|больше\\s+(?:информац|подробност|детал|текст|пример|сведени|фактов|материал)|дополн|распиш|расширь|развей|углуби|доработ|перепиш|переделай|переформулир|сократи|укороти|короче|покороче|кратче|упрости|проще|понятнее|яснее|исправь|поправь|отредактир|улучши|оформи\\s+(?:красив|аккуратн|лучше|получше|нормально|понятн)|добавь\\s+(?:пример|формул|определени|объяснени|пояснени|вывод|итог|раздел|абзац|подробност|детал)|допиши|продолжи\\s+(?:е[её]|заметку)');
// явная ссылка на заметку: «её», «эту», «туда», «в ней»
const NOTE_REF = /(?<![\p{L}\d])(?:е[её]|ее|эту|этой|эта|это|туда|сюда|там|в\s+н[её]й|в\s+нее|в\s+неё)(?![\p{L}\d])|заметк/iu;
// новая тема или чужой текст — вопрос модели, а не правка заметки: «объясни подробнее, что такое интеграл»,
// «сократи этот текст: …»
const NEW_TOPIC = /(?<![\p{L}\d])(?:что\s+такое|что\s+значит|что\s+означает|почему|зачем|сколько|кто)(?![\p{L}\d])|(?:^|\s)(?:про|о|об)\s+(?!н[её]й|не[её]|нее|ней|этом|эту|том)[\p{L}\d]/iu;
const FOREIGN_OBJ = /(?<![\p{L}\d])эт(?:от|ом|и|у|ой|им)\s+(?:код|текст|предложени|письм|сообщени|абзац|файл|документ|стать|ссылк|ответ|список|перевод)/iu;
// «подробнее», «короче» — сравнение с тем, что уже есть: «Сделай заметку про X подробнее» о готовой заметке X
const MORE = /(?<![\p{L}])(?:подробнее|поподробнее|детальнее|побольше|больше\s+(?:информац|подробност|детал|текст|пример)|короче|покороче|проще|понятнее|яснее)/iu;

const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[\s«"“„'(]+|[\s»"”'.,!?;:)]+$/g, '').trim();
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ───────── название по-русски в именительном падеже (лучшее, что можно без словаря) ─────────
const HARD = /[гкхжшчщ]$/;
function adjNom(w, from) {
  if (from === 'gen') {
    if (w.endsWith('ого')) return { word: w.slice(0, -3) + (HARD.test(w.slice(0, -3)) ? 'ий' : 'ый'), g: 'm' };
    if (w.endsWith('его')) return { word: w.slice(0, -3) + 'ий', g: 'm' };
    if (w.endsWith('ой') && w.length > 4) return { word: w.slice(0, -2) + 'ая', g: 'f' };
    if (w.endsWith('ей') && w.length > 4) return { word: w.slice(0, -2) + 'яя', g: 'f' };
    if (w.endsWith('ых')) return { word: w.slice(0, -2) + 'ые', g: 'p' };
    if (w.endsWith('их') && w.length > 4) return { word: w.slice(0, -2) + 'ие', g: 'p' };
  }
  if (from === 'acc') {
    if (w.endsWith('ую')) return { word: w.slice(0, -2) + 'ая', g: 'f' };
    if (w.endsWith('юю')) return { word: w.slice(0, -2) + 'яя', g: 'f' };
  }
  return null;
}
function nounNom(w, from, g) {
  if (from === 'gen') {
    if (g === 'p' || w.endsWith('ов') || w.endsWith('ев')) {
      if (w.endsWith('ов') || w.endsWith('ев')) return w.slice(0, -2) + (HARD.test(w.slice(0, -2)) ? 'и' : 'ы');
      if (w.endsWith('ий')) return w.slice(0, -2) + 'ии';
      return w;
    }
    if (w.endsWith('ии')) return w.slice(0, -2) + 'ия';
    if (w.endsWith('ы')) return w.slice(0, -1) + 'а';
    if (w.endsWith('и')) return w.slice(0, -1) + (HARD.test(w.slice(0, -1)) ? 'а' : 'ь');
    if (w.endsWith('а') && g !== 'f' && w.length > 3) return w.slice(0, -1);
    if (/[аеиоуыэюя]я$/.test(w)) return w.slice(0, -1) + 'й';
    if (/[рлн]я$/.test(w)) return w.slice(0, -1) + 'ь';
  }
  if (from === 'acc') {
    // «производную», «запятую» — существительные-прилагательные
    if (w.endsWith('ую') && w.length > 4) return w.slice(0, -2) + 'ая';
    if (w.endsWith('юю') && w.length > 4) return w.slice(0, -2) + 'яя';
    if (w.endsWith('у') && w.length > 3) return w.slice(0, -1) + 'а';
    if (w.endsWith('ю') && w.length > 3) return w.slice(0, -1) + 'я';
  }
  return w;
}
const keepCase = (orig, w) => (orig[0] === orig[0].toUpperCase() ? cap(w) : w);

/** «архитектуры проекта» (после «на тему») → «Архитектура проекта». */
export function topicTitle(phrase, from = 'gen') {
  const words = clean(phrase).split(' ').filter(Boolean);
  if (!words.length) return '';
  if (from === 'prep') return cap(words.join(' '));
  let g = null;
  for (let i = 0; i < Math.min(words.length, 4); i++) {
    const w = words[i];
    if (!/^[а-яё-]+$/i.test(w)) break;
    const lw = w.toLowerCase().replace(/ё/g, 'е');
    const a = i < words.length - 1 ? adjNom(lw, from) : null;
    if (a) { words[i] = keepCase(w, a.word); g = a.g; continue; }
    words[i] = keepCase(w, nounNom(lw, from, g));
    break;
  }
  return cap(words.join(' '));
}

// конец темы: союз, «с таблицей …», знак препинания или конец фразы
const STOP = String.raw`(?=\s+(?:и|а также|там|в которой|где|чтобы)\s+|\s+(?:с|со)\s+(?:таблиц|списк|список|задач|график|диаграмм|картинк|фото|чек-?лист|пункт|текст|цитат|код|выноск|описани|определени|пример|формул|пояснени)|[:.;!?,]|$)`;
const topicRe = (head) => new RegExp(`${head}(.+?)${STOP}`, 'iu');
// «… подробно», «… пожалуйста» в конце темы — не часть названия
const tailless = (s) => clean(s).replace(/\s+(?:подробн\p{L}*|поподробн\p{L}*|детальн\p{L}*|кратко|коротко|пожалуйста|плиз|срочно)$/iu, '');
// после «заметку»: служебные слова — не название
const NOT_TITLE = /^(?:и|а|но|про|о|об|обо|на|по|с|со|для|в|во|из|под|что|как|где|которая|котор\p{L}*|мне|пожалуйста|новую|эту|её|ее|туда|сюда|подробн\p{L}*|поподробн\p{L}*)(?![\p{L}\d])/iu;

/** Тема и название из просьбы. → { title, quoted? } */
function titleOf(t) {
  let m = t.match(/[«"“„]([^»"”“„]{1,100})[»"”“]/);
  if (m) return { title: cap(clean(m[1])), quoted: true };
  m = t.match(topicRe(String.raw`(?:с названием|под названием|названием|с заголовком|под заголовком|озаглавь\p{L}*)\s+`));
  if (m) return { title: cap(tailless(m[1])) };
  m = t.match(topicRe(String.raw`(?:на тему|по теме|тема)\s+`));
  if (m) return { title: topicTitle(tailless(m[1]), 'gen') };
  // «по поводу, что такое дифференциация», «насчёт бюджета», «касательно отпуска»
  m = t.match(/(?:по поводу|насч[её]т|касательно|относительно)[\s,]+(?:того[\s,]+)?(?:(что\s+такое|что\s+значит|что\s+означает)\s+)?(.+?)(?=\s+(?:и|а также|там|чтобы)\s+|[:.;!?,]|$)/iu);
  if (m) return { title: m[1] ? cap(tailless(m[2])) : topicTitle(tailless(m[2]), 'gen') };
  // «о том, что такое X», «что такое X» — X уже в именительном падеже
  m = t.match(topicRe(String.raw`(?:(?:о|про)\s+то[мй]?,?\s+)?(?:что\s+такое|что\s+значит|что\s+означает)\s+`));
  if (m) return { title: cap(tailless(m[1])) };
  m = t.match(topicRe(String.raw`(?:^|\s)про\s+`));
  if (m) return { title: topicTitle(tailless(m[1]), 'acc') };
  m = t.match(/(?:^|\s)(об?|обо)\s+(?!том(?![\p{L}]))(.+?)(?=\s+(?:и|а также|там|в которой|где|чтобы)\s+|[:.;!?,]|$)/iu);
  if (m) return { title: cap(`${m[1]} ${tailless(m[2])}`) };
  // «Сделай заметку дифференциация», «Создай заметку Покупки» — слова сразу после «заметку»
  m = t.match(/(?:заметк|записк|страничк|конспект)\p{L}*[\s,]+([^:;.!?,]+?)(?=\s+(?:и|а также|с|со)\s+|[:;.!?,]|$)/iu);
  if (m && !NOT_TITLE.test(m[1].trim()) && !CONTENT.test(m[1]) && !REFINE.test(m[1]) && !SPEC_RES.some(([, re]) => re.test(m[1]))) {
    const words = tailless(m[1]).split(/\s+/);
    if (words.length && words.length <= 6) return { title: cap(words.join(' ')) };
  }
  // «…и опиши дифференциацию», «объясни, что такое …» — тема после глагола
  m = t.match(topicRe(String.raw`(?:опиши|объясни|расскажи|распиши|изложи|поясни)[\s,]+(?:мне\s+)?(?:про\s+|о\s+|об\s+)?`));
  if (m && !NOT_TITLE.test(m[1].trim()) && !/^(?:е[её]|его|их|это)(?![\p{L}])/iu.test(m[1].trim())) return { title: topicTitle(tailless(m[1]), 'acc') };
  return { title: '' };
}

/** Название заметки, о которой просьба: «заметку «X»», «заметку про X», «в заметке X». '' — не названа. */
export function noteTarget(text) {
  const t = String(text || '');
  let m = t.match(/заметк\p{L}*[\s,]+[«"“„]([^»"”“„]{1,100})[»"”“]/iu);
  if (m) return clean(m[1]);
  m = t.match(/заметк\p{L}*\s+(?:(?:про|о|об|обо|с названием|под названием|по теме|на тему)\s+)?([^:;,.!?«»"]+?)(?=\s+(?:и|а также|подробн\p{L}*|поподробн\p{L}*|детальн\p{L}*|побольше|больше|короче|покороче|проще|понятнее)(?![\p{L}])|[:;,.!?]|$)/iu);
  if (!m) return '';
  const name = clean(m[1]);
  if (!name || NOT_TITLE.test(name) || REFINE.test(name) || /^(?:е[её]|ее|эт\p{L}*|текущ\p{L}*|открыт\p{L}*|мою|мо[йя]|последн\p{L}*|новую)$/iu.test(name)) return '';
  return name;
}

/** Правка без названия заметки — к открытой или только что созданной? Нет, если в просьбе новая
 *  тема или чужой текст («объясни подробнее, что такое интеграл», «сократи этот текст: …»). */
function refinesFocus(text) {
  if (FOREIGN_OBJ.test(text) && !/заметк/iu.test(text)) return false;
  if (NOTE_REF.test(text)) return true;
  return !NEW_TOPIC.test(text);
}

// ───────── что положить на страницу ─────────
/** Продиктованного столько слов и больше — заметку оформляет модель; короче («…: море, горы,
 *  палатка») правила раскладывают сами — сразу и ничего не добавляя (index.js, createFromCommand). */
export const FORMAT_WORDS = 40;
const countWords = (s) => (String(s || '').match(/[\p{L}\p{N}]+/gu) || []).length;
/** Сколько слов продиктовано в команде создания заметки: текст и пункты списков. */
export const dictatedWords = (cmd) => ((cmd && cmd.specs) || [])
  .reduce((n, s) => n + countWords(s.text) + (s.items || []).reduce((m, it) => m + countWords(it), 0), 0);

/** Пункты из перечисления: «a, b и c», «a; b», по строкам. */
export function splitItems(s) {
  const t = String(s || '').trim();
  if (!t) return [];
  let parts = /\n/.test(t) ? t.split(/\n+/) : /;/.test(t) ? t.split(/;/) : t.split(/,(?![^(]*\))/);
  if (parts.length === 1) parts = t.split(/\s+(?:и|а также|потом|затем|после этого)\s+/i);
  else {
    const last = parts.pop();
    parts.push(...last.split(/\s+(?:и|а также)\s+(?=\S)/i));
  }
  return parts.map((x) => cap(clean(x.replace(/^[-–—•*\d.)\s]+/, '')))).filter((x) => x && x.length <= 300).slice(0, 60);
}

const SPEC_RES = [
  // «список», «списком», «списка» — беглая «о»
  ['todo', W('спис(?:ок|к\\p{L}*) (?:задач|дел|покупок|todo)|чек-?лист|задачи|задачу|to-?do|туду|дела(?![\\p{L}])')],
  ['ol', W('нумерованн\\p{L}* спис(?:ок|к\\p{L}*)|по шагам|шаги|пошагов\\p{L}*|план(?![\\p{L}])|этапы|порядок действий')],
  ['ul', W('спис(?:ок|к\\p{L}*)|пункты|перечень|тезисы|маркированн\\p{L}*')],
  ['table', W('таблиц')],
  ['chart', W('график|диаграмм')],
  ['quote', W('цитат')],
  ['code', W('код(?!ировк)|фрагмент кода|скрипт')],
  ['callout', W('выноск|важн\\p{L}* (?:замечани|мысл)')],
  ['divider', W('разделител|черту|линию')],
  ['image', W('картинк|фото|изображени|скриншот|снимок|снимки')],
];

/** Части «и добавь туда …» → описания блоков. */
function specsOf(text) {
  const specs = [];
  // всё после двоеточия — содержимое (пункты списка, текст)
  const colon = text.indexOf(':');
  const head = colon >= 0 ? text.slice(0, colon) : text;
  const tail = colon >= 0 ? text.slice(colon + 1).trim() : '';
  for (const [type, re] of SPEC_RES) {
    const m = head.match(re);
    if (!m) continue;
    if (type === 'ul' && specs.some((s) => s.type === 'todo' || s.type === 'ol')) continue;
    if (type === 'code' && /программн\p{L}* код/u.test(head) === false && specs.some((s) => s.type === 'table')) continue;
    const spec = { type, at: m.index };
    if (type === 'table') {
      const cols = head.match(/(?:с колонками|со столбцами|колонки|столбцы|с полями|поля)\s+(.+?)(?=\s+(?:и|на)\s+\d|$)/i);
      spec.cols = cols ? splitItems(cols[1]) : [];
      const rows = head.match(/(\d{1,2})\s*(?:строк|рядов)/i);
      spec.rows = rows ? Math.min(30, Number(rows[1])) : 3;
      const size = head.match(/(\d{1,2})\s*(?:на|x|х|×)\s*(\d{1,2})/i);
      if (size) { spec.rows = Math.min(30, Number(size[1])); spec.width = Math.min(12, Number(size[2])); }
    }
    if (type === 'chart') {
      const what = head.match(/(?:график|диаграмм\p{L}*)\s+(.+?)(?=\s+(?:и|а также)\s+|\s+по (?:месяцам|дням|неделям|годам)|$)/iu);
      spec.title = what ? `График ${clean(what[1]).replace(/^(?:для|о|об)\s+/i, '')}` : '';
      spec.period = /по дням|по неделям/i.test(head) ? (/по дням/i.test(head) ? 'days' : 'weeks') : 'months';
    }
    specs.push(spec);
  }
  specs.sort((a, b) => a.at - b.at);
  // пункты после двоеточия — первому списку; без списка — это текст
  if (tail) {
    const list = specs.find((s) => s.type === 'todo' || s.type === 'ol' || s.type === 'ul');
    const table = specs.find((s) => s.type === 'table');
    if (list) list.items = splitItems(tail);
    else if (table && !table.cols.length) table.cols = splitItems(tail);
    else specs.push({ type: 'text', text: tail, at: 1e9 });
  }
  return specs;
}

/**
 * Разбор сообщения. ctx: { hasFiles, noteOpen — заметка открыта в разделе, focus — есть заметка, о которой
 * только что шла речь (создали, открыли или дополнили, и с тех пор никто другой не отвечал),
 * knownTerm(text) → термин|null }.
 * create: { title, specs, write — просят написать содержание (иначе — только название и продиктованное) };
 * refine: { target — название или '' (открытая / недавняя заметка), raw } — дописать или переделать моделью.
 */
export function parseCommand(raw, { hasFiles = false, noteOpen = false, focus = false, knownTerm = () => null, knownNote = () => false } = {}) {
  const text = String(raw || '').trim();
  const t = text.toLowerCase().replace(/ё/g, 'е');
  if (!text) return null;
  if (ARCHIVE.test(t) && !NOTE.test(t) && !TERMS.test(t)) return null;
  // тайм-трекер («Запиши 2 часа учёбы за вчера», «Я начал программировать») — Статистике, если не «сюда»
  if (!NOTE.test(t) && !HERE.test(t) && isStatsCommand(text)) return null;

  // ───── термины ─────
  let m;
  const setRes = [
    /(?:задай|обнови|измени|поменяй|установи|исправь|перепиши)\s+(?:значение\s+|определение\s+)?(?:у\s+)?термин[ауе]?\s+[«"“]?(.+?)[»"”]?\s*(?:[:—–-]|на|как|значение|теперь)\s+(.+)$/iu,
    /(?:добавь|создай|сохрани|запомни|заведи|запиши)\s+(?:в словарь\s+)?(?:новый\s+)?термин\s+[«"“]?(.+?)[»"”]?\s*(?:[:—–-]|это|значит|означает|со значением|с определением|как)\s+(.+)$/iu,
    /^термин\s+[«"“]?(.+?)[»"”]?\s*(?:[:—–-]|это|значит|означает)\s+(.+)$/iu,
    /^[«"“]?(.+?)[»"”]?\s+(?:—|–|-)\s+это\s+(.+?)[.,;]?\s+(?:запомни|сохрани|добавь)\s+(?:это\s+)?(?:как|в)\s+(?:термин|словарь)\.?$/iu,
  ];
  for (const re of setRes) {
    m = text.match(re);
    if (m && clean(m[1]) && clean(m[2]) && clean(m[1]).length <= 120) {
      return { kind: 'term-set', term: clean(m[1]), meaning: cap(clean(m[2]).replace(/^это\s+/i, '')) };
    }
  }
  if (TERMS.test(t) && DELETE.test(t)) {
    m = text.match(/термин[ауы]?\s+[«"“]?(.+?)[»"”]?\s*$/iu);
    if (m) return { kind: 'term-delete', term: clean(m[1]).replace(/\s+из словаря$/i, '') };
  }
  if (TERMS.test(t) && FIND.test(t) && !DEFINE.test(t)) {
    m = text.match(/(?:связанн\p{L}*\s+с|относящ\p{L}*\s+к|про|по теме|на тему|о|об|для|из области|по)\s+(.+?)(?=\s+(?:и|а также)\s+(?:выведи|покажи|дай|составь)|[.,;!?]|$)/iu)
      || text.match(/[«"“](.+?)[»"”]/);
    const query = m ? clean(m[1]).replace(/^(?:все|всех)\s+/i, '') : '';
    return { kind: 'terms-find', query: /^(?:все|всё|мои|словарь)$/i.test(query) ? '' : query };
  }
  if (DEFINE.test(t)) {
    m = text.match(/(?:что такое|что значит|что означает|значение (?:термина|слова)|определение (?:термина|слова)|напомни,? что (?:такое|значит))\s+(?:термин\s+)?[«"“]?(.+?)[»"”]?\s*\??$/iu);
    const term = m ? clean(m[1]) : '';
    if (term && (knownTerm(term) || TERMS.test(t))) return { kind: 'term-show', term };
  }
  if (TERMS.test(t) && /(?:открой|покажи|перейди)/i.test(t) && /(?:словар|термин(?:ы|ов)\b)/i.test(t)) return { kind: 'terms-open' };

  // ───── заметки ─────
  const mentionsNote = NOTE.test(t);
  // «Добавь задачу … и прикрепи заметку про релиз» — задача названа раньше заметки: это Планам
  const taskFirst = mentionsNote && t.search(/задач/) >= 0 && t.search(/задач/) < t.search(/заметк|записк|страничк|конспект/);
  if (PLANNER.test(t) && (!mentionsNote || taskFirst) && !(noteOpen && HERE_ONLY.test(t)) && !(focus && HERE_FOCUS.test(t))) return null;
  // «Удали заметку Покупки», «Удали эту заметку» (в открытой) — в корзину, вернуть можно из уведомления
  m = NOTE_DELETE.exec(text);
  if (m && (m[2] || noteOpen)) return { kind: 'delete', target: clean(m[2] || '').replace(/^[«"“]|[»"”]$/g, '') };
  if (hasFiles && (FROM.test(t) || (mentionsNote && CREATE.test(t)) || /^(?:в )?заметк/i.test(t))) {
    return { kind: 'create', fromFiles: true, ...titleOf(text), specs: [], raw: text };
  }
  const creating = mentionsNote && CREATE.test(t) && !(FIND.test(t) && !CREATE.test(t.replace(/список/g, '')));
  const topic = creating ? titleOf(text) : { title: '' };
  // «Сделай подробнее», «Добавь больше информации», «Распиши заметку про X подробнее» — доработать
  // готовую заметку; «Сделай заметку подробнее» без новой темы — тоже правка, а не новая заметка
  if (creating && topic.title && MORE.test(t) && !/(?<![\p{L}])нов\p{L}*/iu.test(t) && knownNote(topic.title)) {
    return { kind: 'refine', target: topic.title, raw: text };
  }
  if (REFINE.test(t) && !(creating && (topic.title || /(?<![\p{L}])нов\p{L}*/iu.test(t)))) {
    const target = mentionsNote ? noteTarget(text) : '';
    if (target) return { kind: 'refine', target, raw: text };
    // без названия — только по памяти разговора (focus): открытая заметка в ней, пока после неё
    // не ответила модель или другой раздел — тогда «подробнее» относится уже к их ответу
    if ((mentionsNote || focus) && refinesFocus(text)) return { kind: 'refine', target: '', raw: text };
  }
  if (creating) {
    // всё после «и добавь туда», «с …» — содержимое; название в кавычках — не содержимое, даже если
    // в нём двоеточие («Создай заметку «Конспект: JavaScript»: …»)
    const body = text.replace(/^.*?заметк\p{L}*/iu, '').replace(/^\s*[«"“„][^»"”“„]{1,100}[»"”“]/u, '');
    return { kind: 'create', title: topic.title, specs: specsOf(body), write: CONTENT.test(t), raw: text };
  }
  if (APPEND.test(t) && (HERE.test(t) || (focus && HERE_FOCUS.test(t)) || (mentionsNote && (noteOpen || focus)) || (!mentionsNote && noteOpen && /^(?:добав|допиш|вставь|запиши)/i.test(t)))) {
    const target = mentionsNote ? (text.match(/в заметк\p{L}*\s+(?:про|о|об|с названием|под названием)?\s*[«"“]?(.+?)[»"”]?(?=\s*[:]|\s+(?:список|таблиц|график|текст|задач)|$)/iu) || [])[1] : '';
    const body = text.replace(/^(?:\S+\s+){0,1}?(?:добавь|допиши|дополни|вставь|внеси|занеси|запиши|прибавь)\s*/i, '');
    return { kind: 'append', target: clean(target || ''), specs: specsOf(body), raw: text };
  }
  if (mentionsNote && FIND.test(t)) {
    const { title } = titleOf(text);
    m = text.match(/заметк\p{L}*\s+(?!про|о|об|на|с|под)(.+?)\s*\??$/iu);
    const query = title || (m ? clean(m[1]) : '');
    return { kind: 'find', query: /^(?:все|мои|всё)$/i.test(query) ? '' : query.replace(/^(?:все|мои)\s+/i, '') };
  }
  return null;
}
