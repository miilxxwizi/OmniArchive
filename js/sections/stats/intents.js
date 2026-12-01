/* OmniArchive · Статистика — команды ИИ-панели для тайм-трекера.
 *
 * «Я начал программировать», «Включи таймер для работы над OmniArchive», «Сел за учёбу», «Переключись
 * на дизайн», «Я закончил, сохрани сессию», «Стоп», «Сбрось таймер», «Продолжи таймер», «Что сейчас
 * идёт?», «Сколько времени я сегодня потратил на учёбу?», «Сколько я программировал на этой неделе?»,
 * «Покажи статистику за месяц», «Добавь сессию программирования вчера с 14 до 16», «Вчера я учился
 * 3 часа», «Создай занятие Английский», «Открой таймлайн».
 * Разбор простыми правилами — работает без модели и прощает надиктованную речь. Утверждения («Я начал
 * …», «Я закончил») берутся, только если сообщение и есть команда: без вопроса, просьбы к модели
 * («подскажи», «объясни»…) и слов других разделов (задачи, заметки, архив, проводник).
 * isStatsCommand(text) — для других разделов: такие сообщения они пропускают (см. docs/DEVELOPMENT.md).
 */
import { norm, cap, cleanName, cleanNote, MIN, HOUR } from './model.js';
import { parseDuration, parseRange, parseClock, parseAgo, parseDay, parsePeriod } from './when.js';

const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');

/** Отчёт о своём времени: «я», «мой», «трекер», «потратил»… Отчёт о неизвестном занятии без этих
 *  слов («Покажи статистику продаж Apple») — вопрос модели (index.js, cmdReport). */
export const PERSONAL = /(?<![\p{L}\d])(?:я|меня|мне|мой|моя|мои|мою|моего|моих|моей|трекер\p{L}*|тайм-?трекер\p{L}*|таймер\p{L}*|потратил\p{L}*|занимал\p{L}*|учил\p{L}*|работал\p{L}*)(?![\p{L}\d])/iu;

/** Слова, по которым понятно, что речь о тайм-трекере. */
const STATS_NOUN = W('таймер|тайм-?трекер|трекер|секундомер|засек|статистик|учет\\s+времени|сесси(?:я|ю|и|ей|й|ям|ями|ях)?(?![\\p{L}])');
/** Слова других разделов: без слов трекера такие сообщения не наши. */
const FOREIGN = W('задач|подзадач|заметк|записк|архив(?:е|у|а|ом|ы)?(?![\\p{L}\\d])|архивир|проводник|хранилищ|термин|словар|дедлайн|канбан|файл|документ|чат(?:а|у|ом|е|ы|ов)?(?![\\p{L}])|диалог|выжимк|групп[аеуы]');
/** Просьбы к модели — утверждения с ними не команды трекеру. */
const REQUEST = W('помоги|подскажи|расскажи|объясни|напиши|придумай|составь|посоветуй|скажи|переведи|исправь|проверь|найди|почему|зачем|как(?![\\p{L}])|что\\s+такое|сравни|сгенерируй|покажи\\s+пример|можешь|могу\\s+ли|стоит\\s+ли|сюда|туда');
/** Будущее и долженствование: «сколько времени нужно…» — вопрос модели, а не отчёт. */
const MODAL = W('нужн|надо|займ[её]т|займут|потребу|понадоб|уйд[её]т|должен|должна|должны|буду|будет|осталось|остается|до\\s+конца|в\\s+(?:москве|токио|лондоне|нью|китае|америке)');

// вступление: «Ну всё, я сейчас …»
const PRE = '^(?:(?:ну|так|вот|ладно|ок|окей|итак|короче|слушай|эй|хорошо|отлично|все|всё)[,!.\\s]+)*(?:я\\s+)?(?:(?:сейчас|теперь|уже|снова|опять|вот|тут|только\\s+что)\\s+)*';

// ───────── название занятия из слов команды ─────────
/** Окончания: косвенный падеж → именительный (прилагательные и существительные). */
const ADJ_END = {
  acc: [['ую', 'ая'], ['юю', 'яя']],
  gen: [['ого', 'ый'], ['его', 'ий'], ['ой', 'ая'], ['ей', 'яя']],
  dat: [['ому', 'ый'], ['ему', 'ий'], ['ой', 'ая'], ['ей', 'яя']],
  ins: [['ым', 'ый'], ['им', 'ий'], ['ой', 'ая'], ['ей', 'яя']],
  prep: [['ом', 'ый'], ['ем', 'ий'], ['ой', 'ая'], ['ей', 'яя']],
};
const NOUN_END = {
  acc: [['ью', 'ья'], ['у', 'а'], ['ю', 'я']],
  gen: [['ия', 'ие'], ['ии', 'ия'], ['ы', 'а'], ['и', '*и'], ['а', ''], ['я', '*я']],
  dat: [['ию', 'ие'], ['ии', 'ия'], ['е', 'а'], ['у', ''], ['ю', '*я']],
  ins: [['ием', 'ие'], ['ией', 'ия'], ['ой', 'а'], ['ей', 'я'], ['ом', ''], ['ем', 'ь']],
  prep: [['ии', 'ия'], ['е', 'а']],
};
const VELAR = /[гкхжшчщ]$/;
const PREPS = new Set('над под по для в во на с со к ко о об от до из за при про без у'.split(' '));
const isAdj = (w) => /(?:ую|юю|ого|его|ому|ему|ым|им|ой|ей|ом|ем|ий|ый|ая|яя|ое|ее)$/.test(w) && w.length > 4;
// окончания, которые бывают только у прилагательных («курсовую», «английским») — даже без существительного
const onlyAdj = (w) => /(?:ую|юю|ого|его|ому|ему|ым|им)$/.test(w) && w.length > 4;

function wordToNom(w, gov, adj) {
  const lw = norm(w);
  if (!/^[а-я-]+$/.test(lw) || lw.length < 3) return w;
  for (const [end, to] of (adj ? ADJ_END : NOUN_END)[gov] || []) {
    if (!lw.endsWith(end) || lw.length - end.length < 2) continue;
    const base = w.slice(0, w.length - end.length);
    if (to === '*и') return base + (VELAR.test(norm(base)) ? 'а' : 'ь');
    // «чая» → «чай», «словаря» → «словарь»
    if (to === '*я') return base + (/[аеиоуыэюя]$/.test(norm(base)) ? 'й' : 'ь');
    if (adj && to === 'ый' && VELAR.test(norm(base))) return base + 'ий';
    return base + to;
  }
  return w;
}

/** «работы над OmniArchive» (gen) → «работа над OmniArchive»: первые прилагательные и существительное. */
export function toNom(phrase, gov = 'nom') {
  const words = String(phrase || '').trim().split(/\s+/).filter(Boolean);
  if (gov === 'nom' || gov === 'inf' || !words.length) return words.join(' ');
  for (let i = 0; i < Math.min(words.length, 3); i++) {
    const lw = norm(words[i]);
    if (PREPS.has(lw) || !/^[а-я-]+$/.test(lw)) break;
    const next = i < words.length - 1 ? norm(words[i + 1]) : '';
    const adj = next && !PREPS.has(next) ? isAdj(lw) : onlyAdj(lw);
    words[i] = wordToNom(words[i], gov, adj);
    if (!adj) break;
  }
  return words.join(' ');
}

// словарь: глаголы и слова → занятие. Формы: инфинитив, «я делаю», «я делал», существительное.
const D = (src) => new RegExp(`^(?:${src})(?![\\p{L}])`, 'iu');
const DICT = [
  [D('программир\\p{L}*|кодинг\\p{L}*|код(?:ить|ил|ила|или|ю|им)|кожу|прогаю|прогать|прогал\\p{L}*|(?:писать|пишу|писал\\p{L}*)\\s+код\\p{L}*|разработк\\p{L}*\\s+по|разраб\\p{L}*\\s+код'), 'Программирование'],
  [D('разрабатыва\\p{L}*|разработк\\p{L}*'), 'Разработка'],
  [D('уч(?:иться|усь|ится|ился|илась|ились|имся|ебу|еба|ебы|ебе|ебой)|обучени\\p{L}*|домашк\\p{L}*|домашн\\p{L}*\\s+задани\\p{L}*|домашн\\p{L}*\\s+работ\\p{L}*|урок(?:и|ами|ам)|пары|лекци(?:и|ям)'), 'Учёба'],
  [D('чита(?:ть|ю|ешь|ет|ем|л|ла|ли)|чтени\\p{L}*'), 'Чтение'],
  [D('рис(?:овать|ую|ует|уем|овал\\p{L}*|овани\\p{L}*)'), 'Рисование'],
  [D('дизайн(?:ить|ю|ил\\p{L}*|а|у|ом|е)?|дизайнерск\\p{L}*\\s+работ\\p{L}*'), 'Дизайн'],
  [D('в[её]рст(?:ать|аю|ал\\p{L}*|ка|ку|ки|кой)'), 'Вёрстка'],
  [D('тестир\\p{L}*'), 'Тестирование'],
  [D('отлажива\\p{L}*|отладк\\p{L}*|дебаж\\p{L}*|дебаг\\p{L}*'), 'Отладка'],
  [D('трениру\\p{L}*|тренирова\\p{L}*|тренировк\\p{L}*|качаюсь|качался|качалась|(?:в\\s+)?(?:спорт)?зал(?:е)?|фитнес\\p{L}*'), 'Тренировка'],
  [D('бега(?:ть|ю|л|ла)|бег|пробежк\\p{L}*'), 'Бег'],
  [D('спорт(?:ом|а|у)?'), 'Спорт'],
  [D('медитир\\p{L}*|медитаци\\p{L}*'), 'Медитация'],
  [D('гуля(?:ть|ю|л|ла|ли)|прогулк\\p{L}*'), 'Прогулка'],
  [D('убира(?:ться|юсь|лся|лась)|уборк\\p{L}*'), 'Уборка'],
  [D('готов(?:ить|лю|ил|ила)(?!\\s+к)|готовк\\p{L}*'), 'Готовка'],
  [D('спать|сплю|спал|спала|сон|сна'), 'Сон'],
  [D('английск\\p{L}*'), 'Английский'],
  [D('музык\\p{L}*'), 'Музыка'],
  [D('работ(?:ать|аю|аем|ал|ала|али|а|у|ы|е|ой)|поработа\\p{L}*'), 'Работа'],
];
// глагол + дополнение: «работаю над X», «изучаю X», «занимаюсь X-ом», «готовлюсь к X», «играю на X»
const COMPOSITE = [
  [D('(?:по)?работ(?:ать|аю|аем|ал|ала|али|а|у|ы|е|ой)\\s+над'), 'Работа', 'project-ins'],
  [D('(?:из)?уч(?:ать|аю|ал|ала|али|ить|у|ил|ила|или)|изучени\\p{L}*|повторя(?:ть|ю|л|ла)|зубр(?:ить|ю|ил|ила)'), null, 'acc'],
  [D('(?:сижу|сидел[аи]?|засел[аи]?|засиделся|засиделась)\\s+(?:за|над)'), null, 'ins'],
  [D('занима(?:ться|юсь|емся|лся|лась|лись)|заня(?:лся|лась|лись|ться)|займусь'), null, 'ins'],
  [D('готов(?:иться|люсь|ился|илась)\\s+к|подготовк\\p{L}*\\s+к'), 'Подготовка к', 'keep'],
  [D('игра(?:ть|ю|л|ла)\\s+на'), null, 'prep'],
  [D('игра(?:ть|ю|л|ла)\\s+в'), null, 'acc'],
  [D('пи(?:сать|шу|сал|сала)|дописыва\\p{L}*|дописа\\p{L}*'), null, 'acc'],
  [D('дел(?:ать|аю|ал|ала)|доделыва\\p{L}*|доделать'), null, 'acc'],
  [D('смотр(?:еть|ю|ел|ела)|просматрива\\p{L}*'), null, 'acc'],
  [D('практик(?:овать|ую|овал\\p{L}*)'), null, 'acc'],
];
// неизвестный глагол-инфинитив: «вязать» → «Вязание», «плавать» → «Плавание»
function verbToNoun(w) {
  const lw = norm(w);
  if (/(?:ировать|овать|евать)$/.test(lw)) return w.slice(0, -2) + 'ние';
  if (/[ая]ть$/.test(lw) && lw.length > 5) return w.slice(0, -2) + 'ние';
  return null;
}
const isInfinitive = (w) => /(?:ть|ться|чь|чься|ти|тись)$/.test(norm(w));

/** Хвост после занятия: «над OmniArchive», «для проекта Сайт» → проект, остальное → описание. */
function splitTail(rest) {
  const m = /^(?:над|для|по)\s+(.+)$/iu.exec(rest);
  if (m) return { project: projName(toNom(m[1], /^над/i.test(rest) ? 'ins' : /^для/i.test(rest) ? 'gen' : 'dat')), note: '' };
  return { project: '', note: cleanNote(rest) };
}

/**
 * Занятие из слов после глагола команды. gov — падеж: 'inf' (инфинитив или вин. после «начал»), 'acc',
 * 'gen', 'dat', 'ins', 'prep', 'nom', 'pres' (глагол настоящего/прошедшего времени).
 * → { name, query, project, note, dict } | null; dict — слово из словаря (уверенное распознавание).
 */
export function activityOf(rest, gov = 'nom') {
  const src = cleanText(rest);
  if (!src) return null;
  const n = norm(src);
  for (const [re, name, how] of COMPOSITE) {
    const m = re.exec(n);
    if (!m) continue;
    const tail = src.slice(m[0].length).trim();
    if (how === 'project-ins') {
      if (!tail) break;
      return { name, query: src, project: projName(toNom(tail, 'ins')), note: '', dict: true };
    }
    if (!tail) { if (name) return { name: name.replace(/\s+к$/, ''), query: src, project: '', note: '', dict: true }; continue; }
    if (how === 'keep') return { name: cleanName(`${name} ${tail}`), query: src, project: '', note: '', dict: true };
    // дополнение может само быть из словаря: «занимаюсь программированием» → «Программирование»
    const inner = activityOf(toNom(tail, how), 'nom');
    if (inner) return { ...inner, query: src, dict: true };
    return null;
  }
  for (const [re, name] of DICT) {
    const m = re.exec(n);
    if (!m) continue;
    const tail = src.slice(m[0].length).trim();
    const t = tail ? splitTail(tail) : { project: '', note: '' };
    return { name, query: src, project: t.project, note: t.note, dict: true };
  }
  if (gov === 'pres') return null;
  // не из словаря: инфинитив → существительное, иначе — слова в именительном падеже
  const words = src.split(/\s+/);
  if (gov === 'inf' && isInfinitive(words[0])) {
    const noun = verbToNoun(words[0]);
    const name = noun ? cleanName([noun, ...words.slice(1)].join(' ')) : cleanName(src);
    return { name: cap(name), query: src, project: '', note: '', dict: false };
  }
  const name = cleanName(toNom(src, gov === 'inf' ? 'acc' : gov));
  if (!name) return null;
  // «работы над OmniArchive» → занятие «Работа» и проект; «дизайна сайта» — целиком
  const over = /^(\S+)\s+(над|для)\s+(.+)$/iu.exec(name);
  if (over && norm(over[1]).length > 2) {
    const head = activityOf(over[1], 'nom');
    if (head && head.dict) return { name: head.name, query: src, project: projName(toNom(over[3], over[2].toLowerCase() === 'над' ? 'ins' : 'gen')), note: '', dict: true };
  }
  return { name: cap(name), query: src, project: '', note: '', dict: false };
}

const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[\s,.;:—–-]+|[\s,.;!?—–-]+$/g, '').trim();
const projName = (s) => cap(cleanName(s));

// ───────── части команды: проект, описание, время ─────────
/** Вырезать кусок [a, b) из строки. */
const cut = (s, [a, b]) => `${s.slice(0, a)} ${s.slice(b)}`.replace(/\s{2,}/g, ' ').trim();

/** «… по проекту Сайт», «… в проекте «Ремонт»», «…, проект OmniArchive» → { project, text }. */
function takeProject(text) {
  const m = /(?:^|[\s,])(?:(?:по|в|во|для|из)\s+)?проект\p{L}*\s+(?:[«"“„]([^»"”“„]{1,60})[»"”“]|([\p{L}\d][\p{L}\d+#.\- ]{0,40}?))(?=$|[,.;:!?]|\s+(?:с|со|в|во|на|по|для|и|а|до|час|минут|вчера|сегодня|позавчера)(?:\s|$))/iu.exec(text);
  if (!m) return { project: '', text };
  return { project: projName(m[1] || m[2]), text: cut(text, [m.index, m.index + m[0].length]) };
}

/** Описание после «описание:», «комментарий:» или двоеточия/тире после занятия → { note, text }. */
function takeNote(text, { colon = true } = {}) {
  let m = /(?:[,;.]\s*|\s+)(?:описание|комментари\p{L}*|подробност\p{L}*|что\s+делаю)\s*[:—–-]\s*(.+)$/iu.exec(text);
  if (m) return { note: cleanNote(m[1]), text: text.slice(0, m.index).trim() };
  if (!colon) return { note: '', text };
  m = /\s*(?::|\s[—–-]\s)\s*(.+)$/u.exec(text);
  if (m) return { note: cleanNote(m[1]), text: text.slice(0, m.index).trim(), head: text.slice(0, m.index).trim(), after: m[1].trim() };
  return { note: '', text };
}

/** «Я час назад начал работать» → «Я начал работать час назад»: время в начале фразы — в конец. */
function timeLast(text) {
  const a = parseAgo(text);
  const span = a ? a.span : (parseClock(text, 'в|во|с|со|около|от') || {}).span;
  if (!span || wordCount(text.slice(0, span[0])) > 0) return text;
  return `${text.slice(0, span[0])}${text.slice(span[1])} ${text.slice(span[0], span[1])}`.replace(/\s+/g, ' ').trim();
}

/** Начало «час назад», «в 14:00», «с 9 утра» → { at: { ago } | { h, m }, text }. */
function takeStartTime(text) {
  const a = parseAgo(text);
  if (a) return { at: { ago: a.ms }, text: cut(text, a.span) };
  const c = parseClock(text, 'в|во|с|со|около|от');
  if (c) return { at: { h: c.h, m: c.m }, text: cut(text, c.span) };
  return { at: null, text };
}

// ───────── разбор ─────────
const START_VERB = 'начал[аи]?|начинаю|начинаем|начну|приступ(?:ил[аи]?|аю|аем|лю)|сел[аи]?|сажусь|садимся|засел[аи]?|взял(?:ся|ась|ись)|берусь|беремся|принял(?:ся|ась|ись)|принимаюсь|займусь|занялся|занялась|иду|пошел|пошла|ушел\\s+в|ушла\\s+в';
const WEAK_VERB = /^(?:иду|пошел|пошла|ушел\s+в|ушла\s+в)$/u;
const TIMER_VERB = 'запусти|запускай|запустить|включи|включай|включить|вруби|начни|начать|стартуй|стартани|старт(?:уем)?|поставь|заведи|активируй|засеки|засекай|засечь|трекай|затрекай|отслеживай|отмечай|считай|веди';
const TIMER_NOUN = 'таймер|трекер|тайм-?трекер|отсчет|секундомер|учет\\s+времени|время|запись\\s+времени';
const STOP_WORD = 'закончил[аи]?|заканчиваю|закончили|заканчиваем|закончу|завершил[аи]?|завершаю|освободил(?:ся|ась)|отработал[аи]?|все\\s+на\\s+сегодня|на\\s+сегодня\\s+(?:все|хватит|закончил[аи]?)|хватит|стоп|stop|финиш|баста|отбой|перерыв|пауза|ухожу\\s+на\\s+перерыв|ухожу|отдыхаю|отдохну|устал[аи]?|отвлекся|отвлеклась|сделал[аи]?\\s+перерыв|делаю\\s+перерыв|вс[её]\\s*,?\\s*сохрани';
const STOP_VERB = 'останови|остановить|выключи|выключить|стопни|стопай|заверши|завершить|закончи|закончить|сохрани|сохранить|запиши|записать|зафиксируй|прекрати|выруби|отключи|заканчивай|тормозни';
const STOP_NOUN = 'таймер|трекер|отсчет|секундомер|сесси\\p{L}*|запись\\s+времени|учет\\s+времени|время';
const DISCARD = new RegExp(`(?:^|\\s)(?:отмени|отменить|сбрось|сбросить|удали|удалить|выкинь|убери|обнули|аннулируй|не\\s+сохраняй|не\\s+записывай|не\\s+надо\\s+сохранять|забудь)\\s+(?:мне\\s+)?(?:текущ\\p{L}*\\s+|эт\\p{L}*\\s+|идущ\\p{L}*\\s+)?(?:таймер|сесси\\p{L}*|запись|отсчет)|таймер\\s+(?:включился|запустился)\\s+(?:случайно|по\\s+ошибке)|(?:случайно|по\\s+ошибке)\\s+(?:включил[аи]?|запустил[аи]?)\\s+таймер`, 'iu');
const DELETE_LAST = /(?:удали|убери|сотри|выкинь)\s+(?:мне\s+)?(?:последн\p{L}*|предыдущ\p{L}*)\s+(?:сесси\p{L}*|запись|отрез\p{L}*)/iu;
const RESUME = new RegExp(`${PRE}(?:(?:продолж(?:и|ай|аю|им|ить)|возобнов(?:и|ляю|им|ить)|верни)\\s+(?:мне\\s+)?(?:${TIMER_NOUN}|последн\\p{L}*\\s+(?:занятие|сесси\\p{L}*)|сесси\\p{L}*|отсчет)|(?:снова|опять)\\s+за\\s+работу|вернул(?:ся|ась|ись)(?:\\s+к\\s+работе)?|я\\s+вернул(?:ся|ась))[.!]*$`, 'iu');
const RESUME_WITH = new RegExp(`${PRE}(?:продолж(?:и|ай|аю|им)|возобнов(?:и|ляю|им))\\s+(.+)$`, 'iu');
const STATUS = /^(?:а\s+)?(?:(?:что|какой\s+таймер|какое\s+занятие|какая\s+сесси\p{L}*)\s+(?:у\s+меня\s+)?(?:сейчас\s+)?(?:идет|запущен\p{L}*|тикает|включен\p{L}*|засекается|трекается|записывается|отслеживается)(?:\s+(?:у\s+меня|сейчас|в\s+трекере|на\s+таймере))?|сколько\s+(?:уже\s+)?(?:идет|тикает|работает)\s+(?:мой\s+)?(?:таймер|сесси\p{L}*|отсчет)|(?:таймер|трекер)\s+(?:идет|запущен|включен|работает)|сколько\s+(?:я\s+)?уже\s+(?:сижу|работаю|программирую|учусь|занимаюсь|читаю|рисую|тренируюсь|кожу)(?:\s+\S+){0,3})\s*[?!.]*$/iu;
const REPORT_NOUN = W('статистик|отчет|аналитик|сводк|итог');
const TRACK_PAST = W('потрат|провел|провела|провели|затрат|ушло|уходит|ушел|ушла|занимал|заним|работал|отработал|наработал|поработал|учил|изучал|программир|кодил|читал|рисовал|тренировал|сидел|трекал|натрекал|набрал|накопил|практиков|делал|писал|верстал|тестировал|гулял|медитировал|бегал|играл|смотрел|готовил|потрачено|посвятил|отдал');
const LOG_VERB = 'добавь|добавить|запиши|записать|внеси|внести|отметь|отметить|учти|зафиксируй|занеси|допиши|впиши|залогируй|логни|засчитай';
const PAST_ACT = 'программировал\\p{L}*|кодил[аи]?|учил(?:ся|ась|ись)|изучал[аи]?|читал[аи]?|рисовал[аи]?|работал[аи]?|поработал[аи]?|занимал(?:ся|ась|ись)|тренировал(?:ся|ась|ись)|бегал[аи]?|гулял[аи]?|медитировал[аи]?|писал[аи]?|делал[аи]?|готовил(?:ся|ась|ись)|играл[аи]?|смотрел[аи]?|верстал[аи]?|тестировал[аи]?|практиковал[аи]?|дизайнил[аи]?|сидел[аи]?\\s+(?:за|над)|отлаживал[аи]?|спал[аи]?|убирал(?:ся|ась)';

/** Сколько значимых слов (без «я» и вступления). */
const wordCount = (s) => (norm(s).match(/[\p{L}\d]+/gu) || []).filter((w) => !/^(?:я|ну|так|вот|а|и|же|ведь|уже|сейчас|теперь)$/.test(w)).length;

/**
 * Разбор сообщения. ctx: { inStats — раздел открыт }.
 * → null (не наше) | { kind, … } — см. switch в index.js.
 */
export function parseCommand(raw, { inStats = false } = {}) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 300) return null;
  const t = norm(text);
  const question = /\?\s*$/.test(text);
  const statsNoun = STATS_NOUN.test(t);
  const foreign = FOREIGN.test(t) && !statsNoun;
  const request = REQUEST.test(t);
  const plain = !question && !request && !foreign && wordCount(text) <= 14;
  let m;

  // ───── сброс и удаление ─────
  if (!foreign && DELETE_LAST.test(t)) return { kind: 'delete-last' };
  if (!foreign && DISCARD.test(t) && !question) return { kind: 'discard' };

  // ───── занятие или проект в трекере ─────
  m = /(?:^|\s)(?:созда\p{L}*|добав\p{L}*|заведи|завести|сделай|нов(?:ое|ый|ая))\s+(?:мне\s+)?(?:нов\p{L}*\s+)?(занятие|навык|вид\s+деятельности|категори\p{L}*|проект)\s+(.+)$/iu.exec(text);
  if (m && !question) {
    let name = m[2].replace(/\s+(?:в|для)\s+(?:трекер\p{L}*|тайм-?трекер\p{L}*|статистик\p{L}*|таймер\p{L}*|учет\p{L}*\s+времени)\s*$/iu, '');
    const context = name !== m[2] || inStats;
    name = cleanName(name.replace(/^(?:с\s+названием|под\s+названием|называется)\s+/iu, ''));
    const what = norm(m[1]);
    if (name && !foreign) {
      if (/^проект/.test(what) && context) return { kind: 'create-project', name };
      if (/^(?:занятие|навык|вид)/.test(what) || (/^категори/.test(what) && context)) return { kind: 'create-activity', name: cap(name) };
    }
  }

  // ───── что идёт ─────
  if (STATUS.test(t) && !foreign) return { kind: 'status' };

  // ───── отчёт ─────
  const period = parsePeriod(text);
  const report = reportOf(text, t, { question, period, foreign });
  if (report) return report;

  // ───── открыть раздел ─────
  m = /(?:^|\s)(?:открой|открыть|перейди\s+(?:в|к|на)|покажи(?:\s+мне)?|переключись\s+на|запусти)\s+(?:мою\s+|мой\s+|раздел\s+)?(статистик\p{L}*|тайм-?трекер\p{L}*|трекер\p{L}*|таймлайн\p{L}*|хронологи\p{L}*|журнал\p{L}*\s+(?:сессий|времени|таймера)|историю\s+(?:сессий|таймера))/iu.exec(text);
  if (m && !foreign) {
    const w = norm(m[1]);
    const view = /^(?:таймлайн|хронолог)/.test(w) ? 'timeline' : /^(?:журнал|истори)/.test(w) ? 'journal' : 'overview';
    return { kind: 'open', view, period };
  }

  // ───── добавить забытую сессию ─────
  const log = logOf(text, t, { plain, foreign, statsNoun, question });
  if (log) return log;

  // ───── остановить ─────
  m = new RegExp(`(?:^|\\s)(?:${STOP_VERB})\\s+(?:мне\\s+)?(?:текущ\\p{L}*\\s+|эт\\p{L}*\\s+|мо\\p{L}+\\s+|идущ\\p{L}*\\s+)?(?:${STOP_NOUN})(?![\\p{L}])`, 'iu').exec(t);
  const stopSaid = new RegExp(`${PRE}(?:${STOP_WORD})(?![\\p{L}])`, 'iu').exec(t);
  if ((m && !foreign && !question) || (stopSaid && plain && wordCount(text) <= 9)) {
    const r = { kind: 'stop', at: null, note: '' };
    const a = parseAgo(text);
    if (a) r.at = { ago: a.ms };
    else {
      const c = parseClock(text, 'в|во|около');
      if (c) r.at = { h: c.h, m: c.m };
    }
    const n = /(?:описание|комментари\p{L}*)\s*[:—–-]\s*(.+)$/iu.exec(text);
    if (n) r.note = cleanNote(n[1]);
    // «Хватит на сегодня, переключись на учёбу» — это уже переключение
    const sw = /(?:переключи\p{L}*|перехожу|переходим)\s+(?:на|к)\s+(.+)$/iu.exec(text);
    if (!sw) return r;
  }

  // ───── продолжить ─────
  if (RESUME.test(t) && !question) return { kind: 'resume' };
  if (!foreign && !question && !request && (m = RESUME_WITH.exec(text))) {
    const act = activityOf(cleanTail(m[1]), 'inf');
    if (act && !/^(?:писать|ответ|генерац|текст|мысль|список|код)/iu.test(m[1])) return { kind: 'start', ...act, at: null, switch: true, needMatch: !act.dict };
  }

  // ───── запустить ─────
  return startOf(text, t, { plain, foreign, statsNoun, question, request, inStats });
}

/** Хвост команды без знаков в конце. */
const cleanTail = (s) => cleanText(String(s || '').replace(/[.!]+$/, ''));

function startOf(text, t, { plain, foreign, statsNoun, question, request }) {
  if (question) return null;
  let m;
  // «Включи таймер для работы над OmniArchive», «Засеки время на учёбу», «Таймер на чтение»
  m = new RegExp(`(?:^|\\s)(?:(?:${TIMER_VERB})(?:\\s+мне)?\\s+(?:${TIMER_NOUN})|засеки|засекай)(?:\\s*[:—–,-])?(?:\\s+(для|на|по|под|в))?(?:\\s+(.*))?$`, 'iu').exec(t) ||
    new RegExp(`^(?:${TIMER_NOUN})\\s*(?:[:—–-]\\s*|\\s+(для|на|по|под)\\s+)(.+)$`, 'iu').exec(t) ||
    /^(?:старт|start)(?:\s*[:—–-]\s*|\s+(для|на|по))?(?:\s*(.+))?$/iu.exec(t);
  if (m && !foreign) {
    const at = m.index + m[0].length - (m[2] ? m[2].length : 0);
    const tail = m[2] ? text.slice(at) : '';
    // «Засеки время, я сел учить английский» — после «засеки» целая фраза о начале занятия
    if (tail && !m[1] && new RegExp(`${PRE}(?:${START_VERB})(?![\\p{L}])`, 'iu').test(norm(tail))) {
      const inner = startOf(tail, norm(tail), { plain: true, foreign: false, statsNoun: false, question: false, request: false });
      if (inner) return inner;
    }
    const gov = m[1] ? ({ для: 'gen', на: 'acc', по: 'dat', под: 'acc', в: 'acc' })[norm(m[1])] : 'nom';
    return buildStart(text.slice(m[2] ? at : text.length), gov, { explicit: true });
  }
  // «Помодоро на английский» — таймер на 25 минут
  // («помидорка» — так тоже зовут помодоро; просто «помидоры …» — не таймер)
  m = /^(?:(?:запусти|запускай|включи|начни|давай|поставь|заведи|стартуй)\s+)?(?:помодоро|помидорк[аиуе])(?:\s+(для|на|по))?(?:\s+(.+))?$/iu.exec(t);
  if (m && !foreign) {
    const r = buildStart(m[2] ? text.slice(m.index + m[0].length - m[2].length) : '', m[1] ? ({ для: 'gen', на: 'acc', по: 'dat' })[norm(m[1])] : 'acc', { explicit: true });
    return r && { ...r, limit: r.limit || 25 * MIN };
  }
  // «Переключись на дизайн», «Перехожу к учёбе»
  m = /(?:^|\s)(?:переключи(?:сь)?|переключаю(?:сь)?|переключился|переключилась|переходи|перехожу|перешел|перешла|переходим|смени\s+(?:занятие|таймер)|меняй\s+(?:занятие|таймер))\s+(?:таймер\s+|занятие\s+)?(на|к|ко)\s+(.+)$/iu.exec(t);
  if (m && !foreign && !request) {
    const at = m.index + m[0].length - m[2].length;
    return buildStart(text.slice(at), m[1] === 'на' ? 'acc' : 'dat', { explicit: true, switch: true });
  }
  if (!plain) return null;
  // «Я час назад начал работать», «Я с 9 утра программирую» — время перед глаголом переносим в конец
  text = timeLast(text);
  t = norm(text);
  // «Я начал программировать», «Сел за учёбу», «Приступил к дизайну»
  m = new RegExp(`${PRE}(${START_VERB})(?:\\s+(за|к|ко|в))?\\s+(.+)$`, 'iu').exec(t);
  if (m) {
    const at = m.index + m[0].length - m[3].length;
    const prep = m[2] ? norm(m[2]) : '';
    const gov = prep === 'за' || prep === 'в' ? 'acc' : prep ? 'dat' : 'inf';
    const r = buildStart(text.slice(at), gov, { explicit: !WEAK_VERB.test(m[1]), weak: WEAK_VERB.test(m[1]) });
    if (r && (!WEAK_VERB.test(m[1]) || r.dict)) return r;
    return null;
  }
  // «Начал работу» без дополнения → «Работа»
  m = new RegExp(`${PRE}(?:начал[аи]?|начинаю|приступил[аи]?|приступаю)\\s*[.!]*$`, 'iu').exec(t);
  if (m) return { kind: 'start', name: '', query: '', project: '', note: '', dict: false, at: null, ask: true };
  // «Я сейчас занимаюсь дизайном», «Программирую», «Работаю над OmniArchive»
  m = new RegExp(`${PRE}(.+)$`, 'iu').exec(t);
  if (m) {
    // без «сейчас», «теперь» — только короткое «Программирую», «Работаю над OmniArchive»:
    // «Я учусь в университете» — рассказ о себе, а не команда
    const now = /(?:^|\s)(?:сейчас|теперь|уже|снова|опять|вот)\s/iu.test(t + ' ');
    if (!now && wordCount(takeStartTime(text).text) > 3) return null;
    const at = m.index + m[0].length - m[1].length;
    const r = buildStart(text.slice(at), 'pres', { explicit: false });
    if (r && r.dict && (now || !r.note)) return r;
  }
  // «Теперь учёба», «Теперь английский» — если такое занятие есть (решает служба)
  m = /^(?:а\s+)?теперь\s+(.+)$/iu.exec(t);
  if (m) {
    const r = buildStart(text.slice(m.index + m[0].length - m[1].length), 'nom', { explicit: false });
    if (r) return { ...r, needMatch: !r.dict, switch: true };
  }
  return null;
}

/** Таймер с занятием из хвоста команды: время начала, проект и описание вырезаются. */
function buildStart(tail, gov, { explicit = false, switch: sw = false, weak = false } = {}) {
  let s = cleanTail(tail);
  const time = takeStartTime(s);
  s = time.text;
  const lim = explicit ? takeLimit(s) : { limit: 0, text: s };
  s = lim.text;
  // после длительности снова предлог: «таймер на 25 минут на учёбу»
  const p = /^(для|на|по|за|к|ко)\s+/iu.exec(s);
  if (p && lim.limit) { s = s.slice(p[0].length); gov = ({ для: 'gen', на: 'acc', по: 'dat', за: 'acc', к: 'dat', ко: 'dat' })[norm(p[1])]; }
  const proj = takeProject(s);
  s = proj.text;
  // «Старт: программирование» — до двоеточия ничего нет; «Программирую: исправляю баг» — описание
  const nt = takeNote(s);
  let note = nt.note;
  if (nt.head !== undefined && !activityOf(nt.head, gov)) { s = nt.after; note = ''; } else s = nt.text;
  s = cleanTail(s.replace(/^(?:мне|пожалуйста)\s+/iu, ''));
  const act = s ? activityOf(s, gov) : null;
  if (!act) {
    if (!explicit) return null;
    return { kind: 'start', name: '', query: '', project: proj.project, note, dict: false, at: time.at, limit: lim.limit, switch: sw, ask: true };
  }
  return {
    kind: 'start', name: act.name, query: act.query, project: proj.project || act.project, note: note || act.note,
    dict: act.dict, at: time.at, limit: lim.limit, switch: sw, weak,
  };
}

/** Длительность таймера: «на 25 минут», «на час», «помодоро» → { limit (мс), text }. */
function takeLimit(text) {
  const m = /(?:^|\s)(?:помодоро|помидор\p{L}*)(?![\p{L}])/iu.exec(text);
  if (m) return { limit: 25 * MIN, text: cut(text, [m.index, m.index + m[0].length]) };
  const d = parseDuration(text);
  if (!d || d.ms < MIN) return { limit: 0, text };
  let a = d.span[0];
  const pre = /(?:^|\s)(?:на|в\s+течение|длительностью)\s+$/iu.exec(text.slice(0, a));
  if (pre) a -= pre[0].length;
  return { limit: Math.min(d.ms, 12 * HOUR), text: cut(text, [a, d.span[1]]) };
}

// ───────── отчёт ─────────
function reportOf(text, t, { question, period, foreign }) {
  if (MODAL.test(t)) return null;
  let ok = false, top = false;
  const startsHow = /^(?:а\s+|и\s+|так\s+)?сколько(?![\p{L}])/iu.test(t);
  const unit = W('времени|часов|часа|минут|ч(?![\\p{L}])').test(t);
  const me = W('я|меня|мне|мой|моя|мои|мою|моего').test(t);
  if (startsHow && (TRACK_PAST.test(t) || (unit && (me || period)) || REPORT_NOUN.test(t))) ok = true;
  if (/(?:^|\s)(?:покажи|выведи|дай|сформируй|составь|расскажи|какая|какой|какие)\s+(?:мне\s+)?(?:мою\s+|мой\s+|мои\s+)?(?:статистик\p{L}*|отчет\p{L}*|аналитик\p{L}*|итог\p{L}*)/iu.test(t) && !/групп|категори/iu.test(t)) ok = true;
  if (/(?:^|\s)что\s+(?:я\s+)?(?:делал[аи]?|успел[аи]?\s+сделать)\s+/iu.test(t) && period) ok = true;
  if (/^(?:статистика|отчет|аналитика|итоги|сводка)(?![\p{L}])/iu.test(t) && !/групп|категори/iu.test(t)) ok = true;
  if (/(?:^|\s)на\s+что\s+(?:я\s+)?(?:потратил\p{L}*|ушло|уходит|трачу|тратил\p{L}*|ушел|ушла)/iu.test(t)) { ok = true; top = true; }
  if (/(?:^|\s)чем\s+(?:я\s+)?(?:занимал(?:ся|ась|ись)|был[аи]?\s+занят)/iu.test(t)) ok = true;
  if (/(?:^|\s)(?:больше|меньше)\s+всего\s+(?:времени\s+)?(?:я\s+)?(?:потратил|ушло|занимался|провел)/iu.test(t)) { ok = true; top = true; }
  if (!ok) return null;
  // «на что» без статистики и вопроса — не отчёт
  if (foreign && !REPORT_NOUN.test(t) && !TRACK_PAST.test(t)) return null;
  // что считать: «на учёбу», «над OmniArchive», «по проекту Сайт», «программировал»
  let s = text;
  if (period) s = cut(s, period.span);
  const proj = takeProject(s);
  s = proj.text;
  let target = null;
  let m;
  if (!top) {
    if ((m = /(?:^|\s)(?:на|над|по|для)\s+(.+?)\s*[?!.]*$/iu.exec(s)) && !/^(?:это|то|него|нее|них)$/iu.test(m[1])) {
      const prep = norm(s.slice(m.index).trim().split(/\s+/)[0]);
      const gov = prep === 'над' ? 'ins' : prep === 'по' ? 'dat' : prep === 'для' ? 'gen' : 'acc';
      const phrase = cleanTail(m[1].replace(/^(?:мою|мое|мой|свою|свое|свой)\s+/iu, ''));
      if (phrase && !/^(?:сегодня|вчера|неделе|неделю|месяц\p{L}*|все|всё|это)$/iu.test(phrase)) {
        const act = prep === 'над' ? { name: '', query: phrase, project: projName(toNom(phrase, 'ins')), dict: false } : activityOf(phrase, gov);
        if (act) target = act;
        if (prep === 'над') {
          const before = activityOf(cleanTail(s.slice(0, m.index).replace(/^.*?(?:я\s+|сколько\s+)/iu, '')), 'pres');
          if (before) target = { ...target, name: before.name };
        }
      }
    }
    if (!target) {
      m = new RegExp(`(?:^|\\s)(?:я\\s+)?(${PAST_ACT})(?:\\s+(.+?))?\\s*[?!.]*$`, 'iu').exec(s);
      if (m) {
        const act = activityOf(cleanTail(s.slice(m.index).replace(/^\s*я\s+/iu, '')), 'pres');
        if (act) target = act;
      }
    }
    if (!target) {
      // «статистика программирования», «отчёт по учёбе»
      m = /(?:статистик\p{L}*|отчет\p{L}*|аналитик\p{L}*|итог\p{L}*)\s+(?:по\s+|для\s+)?(?!за\s|на\s|в\s)(.+?)\s*[?!.]*$/iu.exec(s);
      if (m && !/^(?:мою|моя|мой|меня|мне|мои|все|всё|за|мой)$/iu.test(m[1])) {
        const gov = /(?:статистик\p{L}*|отчет\p{L}*|аналитик\p{L}*|итог\p{L}*)\s+по\s/iu.test(s) ? 'dat' : 'gen';
        const phrase = cleanTail(m[1].replace(/^(?:моей|моего|моих)\s+/iu, ''));
        if (phrase) target = activityOf(phrase, gov);
      }
    }
  }
  return {
    kind: 'report', period, top,
    target: target ? { name: target.name || '', query: target.query || '', project: target.project || '' } : null,
    project: proj.project,
  };
}

// ───────── забытая сессия ─────────
function logOf(text, t, { foreign, statsNoun, question }) {
  if (question || foreign) return null;
  // «…таймер на 25 минут» — это таймер, а не прошедшая сессия
  if (/(?:^|\s)(?:таймер|секундомер|отсчет|помодоро|помидор)/iu.test(t)) return null;
  let m = new RegExp(`${PRE}(?:${LOG_VERB})\\s+(?:мне\\s+)?(?:ещ[её]\\s+)?(.+)$`, 'iu').exec(t);
  let body = null, verbPast = false;
  if (m && !REQUEST.test(t)) {
    body = text.slice(m.index + m[0].length - m[1].length);
  } else {
    // «Я программировал с 9 до 12», «Вчера я учился 3 часа», «Вчера с 10 до 12 рисовал»
    m = new RegExp(`(?:^|\\s)(?:я\\s+)?(?:${PAST_ACT})(?![\\p{L}])`, 'iu').exec(t);
    if (!m || REQUEST.test(t) || wordCount(text) > 12) return null;
    body = text;
    verbPast = true;
  }
  // время: промежуток, начало + длительность или одна длительность
  let s = body;
  const range = parseRange(s);
  if (range) s = cut(s, range.span);
  let at = null;
  if (!range) {
    const c = parseClock(s, 'в|во|с|со|от|начиная\\s+с');
    if (c) { at = { h: c.h, m: c.m }; s = cut(s, c.span); }
  }
  const dur = range ? null : parseDuration(s);
  if (dur) s = cut(s, dur.span);
  const day = parseDay(s);
  if (day) s = cut(s, day.span);
  if (!range && !dur) return null;
  const hasSession = /(?:^|\s)(?:забыт\p{L}*\s+|пропущенн\p{L}*\s+|ручн\p{L}*\s+)?(?:сесси\p{L}*|отрез\p{L}*|время|запис\p{L}*|работ\p{L}*)/iu.test(body) || statsNoun;
  if (!verbPast && !hasSession && !dur) return null;
  // что делал: «сессию программирования», «2 часа учёбы», «дизайн», «учился»
  const proj = takeProject(s);
  s = proj.text;
  const nt = takeNote(s, { colon: false });
  s = nt.text;
  s = s.replace(/^\s*(?:забыт\p{L}*|пропущенн\p{L}*|ручн\p{L}*)\s+/iu, '')
    .replace(/(?:^|\s)(?:сесси\p{L}*|отрез\p{L}*|запис\p{L}*|время)(?=[\s:,.;—–-]|$)/iu, ' ')
    .replace(/^[\s:,—–-]+/, '')
    .replace(/(?:^|\s)(?:за|на|в|во|с|со|до|по|мне|у\s+меня|тоже|еще|ещё|утром|днем|днём|вечером|ночью)(?=\s|$)/giu, ' ');
  s = cleanTail(s.replace(/^\s*я\s+/iu, ''));
  let act = null;
  if (verbPast) {
    const k = new RegExp(`(?:^|\\s)(?:${PAST_ACT})(?![\\p{L}])`, 'iu').exec(s);
    act = activityOf(k ? s.slice(k.index).trim() : s, 'pres');
  }
  if (!act && s) {
    // после длительности или «сессии» — родительный: «2 часа учёбы», «сессию программирования»
    act = activityOf(s, dur && /\S/.test(s) && !/[:,]/.test(body.slice(0, 3)) ? 'gen' : 'gen') || activityOf(s, 'nom');
  }
  return {
    kind: 'log', name: act ? act.name : '', query: act ? act.query : '', project: proj.project || (act && act.project) || '',
    note: nt.note || (act && act.note) || '', dict: act ? act.dict : false,
    date: day ? day.date : null, range: range ? { from: range.from, to: range.to } : null, at, dur: dur ? dur.ms : null,
  };
}

/** Команда для Статистики (её другие разделы пропускают). */
export function isStatsCommand(text) {
  try { return !!parseCommand(text, { inStats: false }); } catch (e) { return false; }
}
