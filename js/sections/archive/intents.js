/* OmniArchive · Архив — команды из ИИ-панели.
 *
 * «Закинь это в архив в категорию Статьи» (со ссылкой, кодом или картинкой), «Сохрани в архив
 * промпт: …», «Проанализируй все элементы в группе "Программирование" и обнови общую выжимку»,
 * «Сделай выжимку этой статьи», «Найди в архиве статьи про Rust», «Покажи в архиве #async»,
 * «Создай в архиве группу Дизайн», «Открой в архиве Цитаты».
 * Разбор простыми правилами — работает без модели и прощает надиктованную речь. Вне Архива
 * команда должна упоминать архив или существующую группу (вместе с выжимкой или сохранением) —
 * просьбы к другим разделам («…в проводник», «…заметку») не перехватываются.
 */
import { findUrls } from './web.js';
import { norm, cleanName, parseTags } from './model.js';
import { isStatsCommand } from '../stats/intents.js';

const W = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})`, 'iu');
const WORD = (src) => new RegExp(`(?<![\\p{L}\\d])(?:${src})(?![\\p{L}\\d])`, 'iu');

/** «архив», «в архиве», «архивируй»; «архивы» (zip-файлы Проводника) — нет. */
export const ARCHIVE = /(?<![\p{L}\d])(?:архив(?:е|у|а|ом)?|архивир\p{L}*)(?![\p{L}\d])/iu;
const EXPLORER = W('проводник|хранилищ|мои файлы');
const FOREIGN = W('заметк|термин|словар');
// просьбы к Планам («добавь задачу … и приложи статью из архива») — не наши, если архив не место
// сохранения («сохрани список задач в архив»)
const PLANNER = W('задач|подзадач|дедлайн|канбан|планировщик|(?:в|во)\\s+план(?:ы|ах)?(?![\\p{L}])|на доск[уе](?![\\p{L}])');
const TO_ARCHIVE = /(?:^|\s)(?:в|во)\s+архив(?![\p{L}\d])/iu;
// «найди последний архив», «открой скачанный zip-архив» — файл Проводника, а не раздел
const ARCHIVE_FILE = /(?<![\p{L}\d])(?:последн|нов|свеж|стар|больш|маленьк|скачан|zip|rar|7z|tar)[\p{L}-]*\s+(?:zip-?|rar-?)?архив(?![\p{L}\d])/iu;
const IN_ARCHIVE = /(?:^|\s)(?:в|во|из)\s+архив/iu;
const GROUP_WORDS = 'групп|категори|рубрик|коллекци|подборк|полк';
const GROUP = W(GROUP_WORDS);
const SAVE = W('сохран|закин|кинь|скин|кидай|полож|добав|запиш|занес|отправ|перенес|перемест|архивир|прибер|сунь|засун|отлож|пополн|запомн|зали[вт]|сложи|прикрепи');
const SUMMARY = W('выжимк|сводк|резюм|обобщ|суммариз|саммари|summary|проанализ|анализ|обзор');
const FIND = W('найд|найт|поищ|ищи|ищу|покаж|выведи|отыщ|подбер|что у меня|что есть|есть ли|где у меня');
const OPEN = W('открой|открыть|перейди|переключи|выбери|покажи');
const CREATE = W('созда|заведи|сделай нов|нов(?:ая|ую|ой|ые)\\s+(?:' + GROUP_WORDS + ')');
const THIS = WORD('эт(?:от|о|а|у|ого|ой|им|ом)|данн(?:ый|ую|ого|ой)|выбранн\\p{L}*|открыт\\p{L}*|текущ\\p{L}*');
const ITEM_WORD = W('стать|ссылк|элемент|материал|код|сниппет|промпт|цитат|картинк|текст|запис');
const KIND_HINTS = [
  ['prompt', W('промпт|prompt|запрос\\p{L}* для (?:нейро|ии|модел|chatgpt|gpt|midjourney|stable)')],
  ['quote', W('цитат|афоризм|высказыван')],
  ['code', W('код(?!ировк)|сниппет|snippet|функци|скрипт|фрагмент кода')],
  ['note', W('заметк|текст(?!ов)|мысл|иде[юяи]|запис')],
];
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"'«»]+/giu;
// служебные слова команды (вместе с глаголами, видами и группами) — не часть содержимого
const FILLER = /^(?:в|во|на|к|ко|из|и|а|как|мне|сюда|туда|пожалуйста|плиз|пж|срочно|ещё|еще|вот|это|эту|этот|эти|эта|этого|следующ\p{L}*|такой|такую|мой|мою|моё|мои|новый|новую|новое|под|с|со|для|тоже|также|свой|свою|ниже|выше|всё|все|ну|давай|можешь|нужно|надо|хочу)$/iu;

/** Слова совпадают с точностью до окончания («Промпты» — «промпт», «Статьи» — «статью»). */
function sameWord(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  const k = Math.max(3, n <= 6 ? n - 1 : n - 2);
  return n >= 3 && Math.abs(a.length - b.length) <= 3 && a.slice(0, k) === b.slice(0, k);
}
const wordsOf = (s) => norm(s).match(/[\p{L}\d+#]+/gu) || [];

/** Группа по названию: точно, с точностью до окончаний или по единственному началу. */
export function findGroup(name, groups) {
  const n = norm(cleanName(name));
  if (!n) return null;
  const exact = groups.find((g) => norm(g.name) === n);
  if (exact) return exact;
  const ws = wordsOf(n);
  const similar = groups.filter((g) => {
    const gw = wordsOf(g.name);
    return gw.length === ws.length && gw.every((w, i) => sameWord(w, ws[i]));
  });
  if (similar.length === 1) return similar[0];
  if (n.length >= 4) {
    const pre = groups.filter((g) => norm(g.name).startsWith(n) || (norm(g.name).length >= 4 && n.startsWith(norm(g.name))));
    if (pre.length === 1) return pre[0];
  }
  return null;
}

/** Существующая группа, названная в тексте без слова «группа» («закинь в архив в Цитаты»). */
function mentionedGroup(text, groups) {
  const words = wordsOf(text);
  const list = [...groups].sort((a, b) => b.name.length - a.name.length);
  for (const g of list) {
    const gw = wordsOf(g.name);
    if (!gw.length || gw.some((w) => /^архив/.test(w))) continue;
    for (let i = 0; i + gw.length <= words.length; i++) {
      if (gw.every((w, k) => sameWord(w, words[i + k]))) return g;
    }
  }
  return null;
}

/** Группа из текста команды → { id?, name, explicit } | null. */
export function groupRef(head, groups) {
  const re = new RegExp(`(?<![\\p{L}\\d])(?:${GROUP_WORDS})\\p{L}*\\s+(?:[«"“„']([^»"”“„']{1,60})[»"”“']|(?!(?:и|а|с|со|в|во|на|по|для|про|о|об|из|у|это|эту|этот|всё|все|всех)\\s)([\\p{L}\\d][\\p{L}\\d+#.\\- ]{0,40}?)(?=\\s+(?:и|а|но|чтобы|где|с|со|по|для|про|из|а также|в|во|на|слева|справа|внизу|вверху|сверху|пожалуйста|тоже|как|под|тег\\p{L}*)(?:\\s|$)|\\s*[.,;:!?)]|\\s*$))`, 'iu');
  let m = re.exec(head);
  let name = m ? (m[1] || m[2] || '') : '';
  if (!name) {
    // «в «Статьи»» — кавычки сразу после «в», если такая группа есть
    m = /(?:^|\s)(?:в|во)\s+[«"“„']([^»"”“„']{1,60})[»"”“']/u.exec(head);
    if (m && findGroup(m[1], groups)) name = m[1];
  }
  const clean = cleanName(name);
  if (clean && !/^архив/i.test(clean)) {
    const g = findGroup(clean, groups);
    return g ? { id: g.id, name: g.name, explicit: true } : { name: clean, explicit: true };
  }
  const hit = mentionedGroup(head, groups);
  return hit ? { id: hit.id, name: hit.name, explicit: false } : null;
}

/** Строка с командой и содержимое: «команда: текст», команда первой или последней строкой. */
function split(text) {
  const t = text.replace(/\r/g, '');
  const isCmd = (s) => ARCHIVE.test(norm(s)) || (SAVE.test(norm(s)) && GROUP.test(norm(s)));
  const lines = t.split('\n');
  if (lines.length > 1 && !isCmd(lines[0]) && isCmd(lines[lines.length - 1])) {
    return { head: lines[lines.length - 1], body: lines.slice(0, -1).join('\n').trim() };
  }
  const cuts = [t.indexOf('\n'), t.indexOf('```')];
  const colon = /:(?=\s|$)/.exec(t);
  if (colon) cuts.push(colon.index);
  const cut = Math.min(...cuts.filter((i) => i >= 0));
  if (!Number.isFinite(cut)) return { head: t, body: '' };
  return { head: t.slice(0, cut), body: t.slice(cut).replace(/^[:\s]+/, '').trim() };
}

/** #теги и «с тегами rust, async». */
function tagsOf(text) {
  const out = [];
  for (const m of text.matchAll(/(?:^|\s)#([\p{L}\d][\p{L}\d_+.-]*)/gu)) out.push(m[1]);
  const m = /(?:с\s+тег(?:ом|ами)|по\s+тег(?:у|ам)|тег(?:и)?\s*[:—-])\s*([\p{L}\d ,#+._-]{2,80})/iu.exec(text);
  if (m) out.push(...parseTags(m[1].split(/\s+(?:и|в|во)\s+/)[0]));
  return parseTags(out.join(','));
}

/** Слово команды (глагол, «архив», вид, группа, служебное). */
function commandWord(w, groupWords) {
  const n = norm(w).replace(/^[^\p{L}\d#]+|[^\p{L}\d]+$/gu, '');
  if (!n) return true;
  return FILLER.test(n) || SAVE.test(n) || ARCHIVE.test(n) || GROUP.test(n) || THIS.test(n) || SUMMARY.test(n) || FIND.test(n) ||
    KIND_HINTS.some(([, re]) => re.test(n)) || /^(ссылк|статью|статья|картинк|скрин|фото|файл|тег)/.test(n) ||
    /^#/.test(n) || groupWords.some((g) => sameWord(g, n));
}

/** Содержимое без двоеточия: всё, что после слов команды в начале (и до них в конце). */
function bodyOf(head, group) {
  const groupWords = group ? wordsOf(group.name) : [];
  const toks = [...head.replace(URL_RE, (u) => ' '.repeat(u.length)).matchAll(/\S+/g)];
  let a = 0, b = toks.length;
  while (a < b && commandWord(toks[a][0], groupWords)) a++;
  while (b > a && commandWord(toks[b - 1][0], groupWords)) b--;
  if (a >= b) return '';
  const body = head.slice(toks[a].index, toks[b - 1].index + toks[b - 1][0].length).trim();
  return body.split(/\s+/).length >= 3 && body.length >= 12 ? body : '';
}

/** Что искать: «…про Rust», «…связанное с async» или оставшиеся слова. */
function queryOf(head, group) {
  const m = /(?:^|\s)(?:про|о|об|обо|по|на тему|связанн\p{L}* с|насч[её]т|касательно|со словом|со словами)\s+(.+)$/iu.exec(head);
  const src = m ? m[1] : head;
  const groupWords = group && group.explicit ? wordsOf(group.name) : [];
  const words = (src.match(/[^\s,.;!?]+/g) || []).filter((w) => {
    const n = norm(w);
    return !(/^#/.test(n) || FILLER.test(n) || FIND.test(n) || ARCHIVE.test(n) || GROUP.test(n) || OPEN.test(n) || /^(мне|меня|у|есть|все|всё|всех|что|какие|какой|какая|элемент\p{L}*|материал\p{L}*|тег\p{L}*)$/u.test(n) ||
      groupWords.some((g) => sameWord(g, n)));
  });
  return words.join(' ').replace(/[«»"“”]/g, '').trim();
}

/**
 * Разбор сообщения. ctx: { hasFiles, inArchive — раздел открыт, groups — группы архива }.
 * → null (не наше) | { kind: 'save', group, itemKind, body, urls, tags }
 *   | { kind: 'summarize', group } | { kind: 'item-summary' } | { kind: 'find', query, group }
 *   | { kind: 'create-group', name } | { kind: 'open-group', group } | { kind: 'open' }
 */
export function parseCommand(raw, { hasFiles = false, inArchive = false, groups = [] } = {}) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const urls = findUrls(text);
  const { head, body: tail } = split(text);
  const h = head.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();
  const hn = norm(h);
  const mentions = ARCHIVE.test(hn);
  if (mentions && !inArchive && ARCHIVE_FILE.test(hn) && !IN_ARCHIVE.test(hn)) return null;
  if (PLANNER.test(norm(text)) && !TO_ARCHIVE.test(hn)) return null;
  // тайм-трекер — Статистике, если архив не назван
  if (!mentions && isStatsCommand(text)) return null;
  if (EXPLORER.test(hn) && !mentions) return null;
  if (FOREIGN.test(hn) && !mentions && !inArchive) return null;
  if (!mentions && !inArchive && !GROUP.test(hn)) return null;

  const group = groupRef(h, groups);
  const hint = (KIND_HINTS.find(([, re]) => re.test(hn)) || [''])[0];
  const tags = tagsOf(text);
  const save = SAVE.test(hn);
  const question = /\?\s*$/.test(text);

  // ───── выжимка ─────
  if (SUMMARY.test(hn) && !urls.length && !hasFiles && !(save && tail)) {
    if (inArchive && !GROUP.test(hn) && !(group && group.explicit) && (THIS.test(hn) || ITEM_WORD.test(hn))) return { kind: 'item-summary' };
    if (!mentions && !inArchive && !(group && group.id)) return null;
    return { kind: 'summarize', group };
  }
  // ───── новая группа ─────
  if (CREATE.test(hn) && GROUP.test(hn) && !urls.length && !hasFiles && (mentions || inArchive)) {
    if (group && group.id) return { kind: 'open-group', group, exists: true };
    return { kind: 'create-group', name: group ? group.name : '' };
  }
  // ───── поиск и переход ─────
  // «Открой группу Статьи» вне Архива — если такая группа есть
  const known = !!(group && group.id && group.explicit);
  if (known && !mentions && !inArchive && (FIND.test(hn) || OPEN.test(hn)) && !save && !urls.length && !hasFiles) {
    const query = queryOf(h, group);
    return query ? { kind: 'find', query, group } : { kind: 'open-group', group };
  }
  if (FIND.test(hn) && !save && (mentions || inArchive)) {
    const query = [queryOf(h, group), ...tags.map((t) => `#${t}`)].filter(Boolean).join(' ');
    const words = query.replace(/#\S+/g, '').trim();
    if (group && group.explicit && group.id && !words) return { kind: 'open-group', group, query: tags.map((t) => `#${t}`).join(' ') };
    return { kind: 'find', query, group: group && group.explicit ? group : null };
  }
  if (OPEN.test(hn) && !save && (mentions || inArchive) && !urls.length && !hasFiles) {
    if (group && group.id) return { kind: 'open-group', group };
    return mentions ? { kind: 'open' } : null;
  }
  // ───── сохранение ─────
  const body = tail || bodyOf(h, group);
  const content = urls.length > 0 || hasFiles || !!body;
  if (mentions) {
    // «как распаковать архив?» — вопрос, а не команда: его получит модель
    if ((save && !question) || urls.length || hasFiles || (body && (save || tail)) || /^(?:в|во)\s+архив/i.test(hn)) {
      return { kind: 'save', group, itemKind: hint, body, urls, tags };
    }
    return null;
  }
  if (inArchive) {
    if ((save && (content || group)) || ((urls.length || hasFiles) && !question)) return { kind: 'save', group, itemKind: hint, body, urls, tags };
    return null;
  }
  // вне архива: «Закинь это в категорию Статьи», если такая группа есть
  if (save && content && group && group.id && group.explicit) return { kind: 'save', group, itemKind: hint, body, urls, tags };
  return null;
}

/** Сообщение — только ссылки (без слов). */
export const onlyUrls = (text) => !String(text || '').replace(URL_RE, '').trim();
