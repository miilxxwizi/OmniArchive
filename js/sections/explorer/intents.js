/* OmniArchive · Проводник — команды из ИИ-панели.
 *
 * «Сохрани это в проводник», «найди мне последний файл с кодом», «кратко объясни, что внутри
 * этого документа», «добавь в избранное». Разбор простыми правилами: работает без модели
 * и прощает свободную, в том числе надиктованную, речь.
 */
import { CATEGORIES } from './types.js';
import { isStatsCommand } from '../stats/intents.js';

// начало слова (основа) и слово целиком; \b в JS не работает с кириллицей
const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');
const WORD = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})(?![\\p{L}\\d])`, 'iu');

const SAVE = W('сохран|закин|кинь|скин|полож|добав|загруз|импорт|перенес|перемест|запиш|зали[вт]|скопир|копир|сложи|разлож|распредел|спрячь|прими');
const EXPLORER = W('проводник|хранилищ|мои файлы');
const FIND = W('найд|найт|поищ|ищи|ищу|искать|покаж|показ|отыщ|открой|открыть|выведи|где лежит|где мо|где хран|какой у меня|какие у меня|подбери');
const EXPLAIN = W('объясн|обьясн|расскаж|перескаж|опиши|описан|кратко|вкратце|суть|о ч[её]м|про что|что (?:там|в нем|в ней|внутри|в этом|в этой|в файле|в документе|содерж|за файл|это за)|содержан|содержим|резюм|проанализ|разбер|изучи|summar');
const FAVORITE = W('избранн|закладк');
// «Открой последний PDF», «открой договор» — найденный файл сразу открывается в окне просмотра
const OPEN = W('открой|открыть|откро');
const TO_FAVORITE = W('добав|отметь|помест|закинь|кинь|сохрани|перенеси|убери|удали|сними');
const UNFAVORITE = W('убери из избранн|удали из избранн|сними с избранн|убрать из избранн|удалить из избранн');
const LATEST = W('последн|свеж|новейш|самы[йе] нов|недавн|только что|сегодняшн');
const OLDEST = W('самы[йе] стар|старейш|перв(?:ый|ые|ого) добавл');
const BIGGEST = W('самы[йе] больш|самы[йе] тяж|крупнейш|самы[йе] объ[её]мн');
const THIS = WORD('эт(?:от|о|а|у|ого|ой|им|их|и|ом)|данн(?:ый|ого|ую|ой|ом)|выбранн\\p{L}*|выделенн\\p{L}*|прикрепл[её]нн\\p{L}*|вложени\\p{L}*');
const PLURAL = W('файлы|все(?![\\p{L}])|последние|недавние|свежие|список|какие');
// просьбы к другим разделам («найди термины про Python», «сохрани в заметку», «закинь в архив в
// категорию Статьи», «обнови выжимку группы») — не наши; «найди последний архив» (zip) — наше
const OTHER = W('заметк|термин|словар|выжимк|сводк|групп[аеуыо]|категори|(?:в|во|из|к)\\s+архив(?:е|у|а)?(?![\\p{L}\\d])|архивир');
// «Открой архив», «Покажи мой архив» — раздел «Архив», а не zip-файлы («последний архив», «все архивы»)
const ARCHIVE_SECTION = /^(?:(?:а|ну|пожалуйста)[,\s]+)?(?:покажи|открой|открыть|перейди\s+в|зайди\s+в|переключись\s+на)\s+(?:мне\s+)?(?:мой\s+|наш\s+)?архив\s*[.!]*$/iu;
// просьбы к Планам («добавь задачу … и прикрепи файл из проводника», «найди задачу») — не наши,
// если Проводник не назван местом сохранения («сохрани в проводник файл задач.txt»)
const PLANNER = W('задач|подзадач|дедлайн|канбан|планировщик|(?:в|во)\\s+план(?:ы|ах)?(?![\\p{L}])|на доск[уе](?![\\p{L}])');
const TO_EXPLORER = W('(?:в|во)\\s+(?:проводник|хранилищ)');
// явная речь о файлах: без неё «объясни…», «покажи пример…», «подбери…» — вопросы модели, а не нам
const FILE_REF = W('файл|документ|вложени|проводник|хранилищ|мои файлы|папк');
const FILE_NAME = /[\p{L}\d_()-]+\.(?:[a-z][a-z0-9]{0,5})(?![\p{L}\d])/iu;
const WHERE = W('где (?:лежит|лежат|хран|мо[йиеяю])');
// просьба написать или объяснить что-то (не найти файл): «пример функции на Python», «ошибку в коде»
const ASK = W('пример|ошибк|напиш|исправ|синоним|рецепт|совет|иде[яиюей]|почему|зачем|что такое|что значит|чем отлича|как (?:сделать|написать|работает|устроен|приготов|исправить)|переведи|сочини');

// слово → разделы (несколько разделов — без своего пункта в меню, ищем во «Всех файлах»)
const CODE = CATEGORIES.filter((c) => c.group === 'code').map((c) => c.id);
const WORDS = [
  [['html'], W('html?(?![\\p{L}])|хтмл|штмл|веб-?страниц|в[её]рстк|разметк')],
  [['css'], W('css|scss|sass|цсс|стил(?:и|ей|ями|ь)(?![\\p{L}])|таблиц\\p{L}* стил')],
  [['js'], W('javascript|js(?![\\p{L}])|джава ?скрипт|джс(?![\\p{L}])|typescript|ts(?![\\p{L}])|тайп ?скрипт')],
  [['python'], W('python|питон|пайтон|py(?![\\p{L}])')],
  [CODE, W('код(?!ировк)|скрипт|исходник|сорс|программн\\p{L}* код')],
  [['image'], W('картин|изображ|фото|фотк|снимк|скрин|рисун|иконк|аватар|png|jpe?g|gif|svg|webp')],
  [['pdf'], W('pdf|пдф|пэдээф')],
  [['document', 'pdf'], W('документ')],
  [['document'], W('текстов|ворд|word|docx?(?![\\p{L}])|txt(?![\\p{L}])')],
  [['sheet'], W('таблиц(?!\\p{L}* стил)|эксел|excel|xlsx?|csv')],
  [['slides'], W('презентац|слайд|powerpoint|pptx?(?![\\p{L}])')],
  [['app'], W('программ(?!н)|экзешник|экзе(?![\\p{L}])|exe(?![\\p{L}])|установщик|инсталлятор|приложени|msi(?![\\p{L}])')],
  [['archive'], W('архив|zip|rar|7z|зип')],
  [['audio'], W('аудио|музык|песн|трек|звук|mp3|wav|запис\\p{L}* голос|голосов\\p{L}* запис')],
  [['video'], W('видео|ролик|фильм|клип|mp4|mkv')],
  [['font'], W('шрифт|font|ttf|otf')],
];

// служебные слова — не часть имени файла
const FILLER = new Set(('мне меня мой моя мое мои моих мою пожалуйста плиз срочно быстро файл файла файлы файлов файлик файлом файле ' +
  'все всё весь вся тот та те который которая которые там тут здесь у в во на по с со за о об про для и или а же ли бы ' +
  'это этот эта эти этого этой этих то как что где лежит лежат хранится хранятся есть был была было были из к от до ' +
  'проводник проводнике проводника хранилище хранилища называется называются названием название имя именем имени под ' +
  'самый самая самые самое один одну одна одно ну давай ка-ка можешь можно надо нужно хочу').split(' '));

const ENDINGS = ['ами', 'ями', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ах', 'ях', 'ов', 'ев', 'ей', 'ой', 'ий', 'ый', 'ая', 'яя', 'ое', 'ее', 'ом', 'ем', 'ам', 'ям', 'ую', 'юю', 'а', 'я', 'ы', 'и', 'у', 'ю', 'е', 'о', 'ь'];

/** Грубая основа русского слова: «договоры» → «договор», «октябрь» → «октябр», «моря» → «мор». */
export function stemWord(w) {
  if (!/[а-я]/.test(w) || w.length <= 3) return w;
  for (const e of ENDINGS) if (w.endsWith(e) && w.length - e.length >= 3) return w.slice(0, -e.length);
  return w;
}

/** Разбор сообщения. hasFiles — к сообщению прикреплены файлы. */
export function parseCommand(text, { hasFiles = false } = {}) {
  const raw = String(text || '').trim();
  const t = raw.toLowerCase().replace(/ё/g, 'е');
  const r = {
    raw, save: false, find: false, open: false, explain: false, favorite: false, unfavorite: false,
    latest: LATEST.test(t), oldest: OLDEST.test(t), biggest: BIGGEST.test(t), plural: PLURAL.test(t), self: THIS.test(t),
    inFavorites: false, cats: [], place: null, terms: [],
  };
  if (!t) return r;
  if ((OTHER.test(t) || ARCHIVE_SECTION.test(t)) && !EXPLORER.test(t)) return r;
  if (PLANNER.test(t) && !TO_EXPLORER.test(t)) return r;
  // тайм-трекер («Я начал программировать», «Покажи статистику за неделю») — Статистике
  if (isStatsCommand(raw) && !EXPLORER.test(t)) return r;

  const saveVerb = SAVE.test(t), fav = FAVORITE.test(t);
  r.explain = EXPLAIN.test(t);
  r.find = FIND.test(t);
  r.unfavorite = fav && UNFAVORITE.test(t);
  r.favorite = fav && !r.unfavorite && TO_FAVORITE.test(t) && !r.find;
  // «сохрани это», «закинь в проводник», просто «в проводник» — когда есть что сохранять;
  // без вложений «сохрани в проводник» тоже команда (подскажем прикрепить файлы)
  r.save = (hasFiles && (saveVerb || EXPLORER.test(t)) && !(r.find && !saveVerb) && !(fav && !saveVerb))
    || (!hasFiles && saveVerb && EXPLORER.test(t));
  r.inFavorites = fav && !r.favorite && !r.unfavorite;

  for (const [cats, re] of WORDS) if (re.test(t)) for (const c of cats) if (!r.cats.includes(c)) r.cats.push(c);
  // «программный код» — это код, а не программы
  if (r.cats.includes('app') && /программн\p{L}* код/u.test(t)) r.cats = r.cats.filter((c) => c !== 'app');
  if (r.cats.length === 1) r.place = r.cats[0];
  else if (r.cats.length && r.cats.every((c) => CODE.includes(c)) && CODE.every((c) => r.cats.includes(c))) r.place = 'group:code';

  r.terms = nameTerms(raw);
  // «последний файл с кодом» без глагола — тоже поиск
  if (!r.find && !r.explain && !r.save && !r.favorite && (r.latest || r.oldest || r.biggest) && (r.cats.length || r.terms.length)) r.find = true;

  // «Объясни, что такое замыкание», «Покажи пример функции на Python», «Подбери синонимы» — вопросы
  // модели. Разбираем и ищем файлы, только когда речь явно о них: вложения, «файл», «документ», имя
  // с расширением, тип файла («фото», «презентация»), «последний», «где лежит».
  const fileish = hasFiles || FILE_REF.test(t) || FILE_NAME.test(raw);
  const sorted = r.latest || r.oldest || r.biggest;
  if (r.explain && !fileish && !(sorted && r.cats.length)) r.explain = false;
  if (r.find && !fileish && !sorted && !WHERE.test(t)) {
    // тип файла назван: картинки, документы, таблицы — это файлы; «код», «python» — чаще вопрос о
    // программировании, поэтому только в короткой просьбе без «пример», «ошибка» и т. п.
    const strong = r.cats.some((c) => !CODE.includes(c));
    if (!(r.cats.length && !ASK.test(t) && (strong || t.length <= 60))) r.find = false;
  }
  r.open = r.find && OPEN.test(t);
  return r;
}

/** Части имени файла из запроса: «…» в кавычках, «с названием X», имя с расширением или оставшиеся слова. */
function nameTerms(raw) {
  const quoted = raw.match(/[«"“„']([^»"”“'„]{1,100})[»"”“']/);
  if (quoted) return quoted[1].trim().toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean);
  const file = raw.match(/[\p{L}\d_()-]+(?:[._-][\p{L}\d_()-]+)*\.[a-z0-9]{1,6}(?![\p{L}\d])/iu);
  if (file) return [file[0].toLowerCase().replace(/ё/g, 'е')];
  const named = raw.match(/(?:назыв\p{L}*|названи\p{L}*|под именем|с именем|по имени)\s+(.+)$/iu);
  const src = (named ? named[1] : raw).toLowerCase().replace(/ё/g, 'е');
  const out = [];
  for (const m of src.matchAll(/[\p{L}\d][\p{L}\d_-]*/gu)) {
    const w = m[0];
    if (w.length < 3 && !/\d/.test(w)) continue;
    if (FILLER.has(w)) continue;
    if (!named && [SAVE, EXPLORER, FIND, EXPLAIN, FAVORITE, LATEST, OLDEST, BIGGEST, THIS, PLURAL, ...WORDS.map((x) => x[1])].some((re) => re.test(w))) continue;
    if (!named && /^(кратко|вкратце|внутри|самый|самые|новый|новые|старый|старые|большой|тяжелый|добавленный|сохраненный)$/.test(w)) continue;
    out.push(stemWord(w));
  }
  return out.slice(0, 5);
}

/** Подходит ли имя под части запроса (все части должны встретиться). */
export function matchTerms(name, terms) {
  if (!terms.length) return true;
  const n = name.toLowerCase().replace(/ё/g, 'е');
  return terms.every((t) => n.includes(t));
}
