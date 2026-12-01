/* OmniArchive · Архив (раздел 4) — веб-архив и копилка: полезные ссылки, статьи, фрагменты кода,
 * удачные промпты для нейросетей, скриншоты-референсы и цитаты, разложенные по группам ленты.
 *
 * Ссылка на статью сохраняется вместе с офлайн-копией (текст и картинки) — её можно читать без
 * интернета. У каждой группы — общая выжимка: её вписывают вручную или пишет локальная модель по
 * всем элементам группы; у элементов — краткая выжимка и теги (без модели — правилами по тексту).
 * Поиск — по содержимому и #тегам во всех группах.
 * ИИ-панель понимает «Закинь это в архив в категорию Статьи» (со ссылкой, кодом или картинкой),
 * «Проанализируй все элементы в группе "Программирование" и обнови общую выжимку», поиск и
 * создание групп (intents.js). Приём команд и файлов работает с запуска приложения — его включает init.
 */
import { createBus, plural, clamp } from '../../core/util.js';
import { confirmDialog } from '../../shell/ui.js';
import { takeDropped } from '../explorer/drop.js';
import { analyze } from '../explorer/brief.js';
import { extOf, categoryOf } from '../explorer/types.js';
import { createStore, mediaExt, MAX_MEDIA, IMAGE_EXT } from './store.js';
import { createArchiveAI } from './ai.js';
import { parseCommand, findGroup } from './intents.js';
import { savePage, findUrls, siteName, decodeHtml } from './web.js';
import {
  newGroup, newItem, cleanName, displayTitle, mergeTags, autoSummary, autoTags, titleFor, titleFromFileName, detectLang,
  looksLikeCode, fencedCode, langFromExt, groupSig, itemsWord, parseQuery, matchItem, fromLegacy, TEXT_LIMIT,
  kindIcon, kindLabel,
} from './model.js';

let svc = null;

export default {
  styles: ['css/sections/archive.css'],

  init(ctx) {
    svc = createService(ctx);
    ctx.share(svc.links);       // материалы для вложений задач в Планах
    ctx.acceptDrops({
      zones: ['archive'],
      icon: 'archive',
      title: 'Отпустите, чтобы сохранить в архив',
      text: 'Картинки, PDF, видео, документы и код попадут в открытую группу',
      onDrop: (dt) => svc.fromDrop(dt),
    });
    // команды из ИИ-панели в любом разделе (в открытом Архиве их получает onSubmit)
    ctx.on('submit', (p) => {
      if (!p.handled && p.section !== 'archive' && svc.command(p, false)) p.handled = true;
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

const DEFAULT_GROUPS = ['Статьи', 'Программирование', 'Промпты', 'Референсы', 'Цитаты'];
/** Куда класть элемент, если группа не названа: первая существующая группа из списка. */
const KIND_GROUPS = {
  article: ['Статьи', 'Ссылки', 'Закладки', 'Чтение'],
  link: ['Ссылки', 'Статьи', 'Закладки'],
  code: ['Код', 'Программирование', 'Сниппеты', 'Разработка'],
  prompt: ['Промпты', 'Prompts'],
  image: ['Референсы', 'Скриншоты', 'Картинки', 'Изображения'],
  quote: ['Цитаты', 'Афоризмы'],
  note: ['Заметки', 'Тексты', 'Идеи'],
  file: ['Файлы', 'Документы'],
};
const PLAYABLE = ['pdf', 'mp4', 'webm', 'mp3', 'wav', 'ogg', 'm4a'];

const errText = (e) => String((e && e.message) || e || 'неизвестная ошибка').replace(/^Error:\s*/, '');
const imagesWord = (n) => `${n} ${plural(n, 'картинка', 'картинки', 'картинок')}`;

function createService(ctx) {
  const store = createStore(ctx.desktop, { onError: (e) => ctx.toast(`Архив: не удалось сохранить — ${errText(e)}`) });
  const ai = createArchiveAI(ctx);
  const bus = createBus();
  const jobs = new Map();           // id группы → выжимка в работе { ctrl, text, started, auto }
  const failed = new Map();         // id группы → подпись состава, на которой автовыжимка не удалась
  let view = null, pending = [];
  let queue = Promise.resolve();    // элементы сохраняются по очереди (сеть и модель)

  /** Показать в разделе (до первого открытия — запомнить). */
  function reveal(opts) {
    ctx.navigate('archive');
    if (view) view.reveal(opts); else pending.push(opts);
  }
  const openGroupId = () => (view && ctx.isActive() && view.currentGroup() ? view.currentGroup().id : null);

  // ───────── группы ─────────
  function addGroup(name) {
    const clean = cleanName(name);
    const same = store.groups().find((g) => g.name.toLowerCase() === clean.toLowerCase());
    if (same) return same;
    const g = newGroup(clean);
    store.setGroups([...store.groups(), g]);
    return g;
  }

  function renameGroup(id, name) {
    const g = store.group(id);
    if (!g || !cleanName(name)) return;
    g.name = cleanName(name);
    g.updated = Date.now();
    store.saveGroups();
  }

  function moveGroup(id, d) {
    const list = [...store.groups()];
    const i = list.findIndex((g) => g.id === id);
    const j = clamp(i + d, 0, list.length - 1);
    if (i < 0 || i === j) return;
    const [g] = list.splice(i, 1);
    list.splice(j, 0, g);
    store.setGroups(list);
  }

  async function removeGroup(id) {
    const g = store.group(id);
    if (!g) return;
    const items = store.inGroup(id);
    if (items.length && !(await confirmDialog({
      title: `Удалить группу «${g.name}»?`,
      text: `Вместе с ней удалятся ${itemsWord(items.length)}. Вернуть всё можно кнопкой в уведомлении — до перезапуска приложения.`,
      ok: 'Удалить',
    }))) return;
    const index = store.groups().indexOf(g);
    stopSummary(id);
    let removed = [];
    try {
      removed = await store.removeItems(items.map((it) => it.id));
    } catch (e) {
      ctx.toast(`Не удалось удалить группу: ${errText(e)}`);
      return;
    }
    store.setGroups(store.groups().filter((x) => x.id !== id));
    ctx.toast(`Группа «${g.name}» удалена${removed.length ? ` вместе с ${removed.length} ${plural(removed.length, 'элементом', 'элементами', 'элементами')}` : ''}`, {
      action: 'Вернуть', timeout: 9000,
      onAction: async () => {
        const list = [...store.groups()];
        list.splice(Math.min(index, list.length), 0, g);
        store.setGroups(list);
        if (removed.length) await store.restoreItems(removed.map((it) => it.id)).catch((e) => ctx.toast(`Не удалось вернуть элементы: ${errText(e)}`));
        reveal({ groupId: g.id });
      },
    });
  }

  /** Выжимка, вписанная вручную ('' — убрать). */
  function setGroupSummary(id, text) {
    const g = store.group(id);
    if (!g) return;
    g.summary = String(text || '').trim().slice(0, 4000);
    g.summaryBy = g.summary ? 'user' : '';
    g.summaryAt = Date.now();
    g.summarySig = g.summary ? groupSig(store.inGroup(id)) : '';
    g.updated = Date.now();
    failed.delete(id);
    store.saveGroups();
  }

  // ───────── общая выжимка группы ─────────
  const summaryJob = (id) => jobs.get(id) || null;
  function stopSummary(id) {
    const j = jobs.get(id);
    if (j) j.ctrl.abort();
  }

  async function summarizeGroup(id, { announce = false, auto = false } = {}) {
    const g = store.group(id);
    if (!g || jobs.has(id)) return;
    const items = store.inGroup(id);
    if (!items.length) {
      if (announce) ctx.toast(`В группе «${g.name}» пока нет элементов — выжимку писать не по чему`);
      return;
    }
    if (!ctx.ai.ready) {
      if (announce) {
        ctx.toast(`Общую выжимку пишет локальная модель — ${ctx.ai.available ? 'установите движок запуска' : 'выберите модель'}. Пока слева показана сводка по составу и темам группы`,
          { action: 'Модели', onAction: () => ctx.ai.manage(), timeout: 8000 });
      }
      return;
    }
    const job = { ctrl: new AbortController(), text: '', started: false, auto };
    jobs.set(id, job);
    bus.emit('summary', id);
    try {
      const r = await ai.groupSummary(g, items, {
        signal: job.ctrl.signal,
        // автовыжимка открытой группы — в фоне, по просьбе пользователя — сразу
        priority: auto && !announce ? 'background' : 'user',
        onStart: () => { job.started = true; bus.emit('summary', id); },
        onDelta: (t) => { job.text = t; bus.emit('summary', id); },
      });
      const cur = store.group(id);
      if (!cur || r.stopped) return;
      if (!r.text) {
        failed.set(id, groupSig(items));
        if (announce) ctx.toast('Модель не написала выжимку — попробуйте ещё раз');
        return;
      }
      const prev = { summary: cur.summary, summaryBy: cur.summaryBy, summaryAt: cur.summaryAt, summarySig: cur.summarySig };
      Object.assign(cur, { summary: r.text, summaryBy: 'ai', summaryAt: Date.now(), summarySig: groupSig(store.inGroup(id)), updated: Date.now() });
      failed.delete(id);
      store.saveGroups();
      if (announce || prev.summaryBy === 'user') {
        ctx.toast(`Выжимка группы «${cur.name}» обновлена — модель прочитала ${itemsWord(items.length)}`, prev.summary
          ? { action: 'Вернуть прежнюю', timeout: 9000, onAction: () => { Object.assign(cur, prev); store.saveGroups(); } }
          : {});
      }
    } catch (e) {
      failed.set(id, groupSig(items));
      if (!auto || announce) ctx.toast(`Не удалось написать выжимку: ${errText(e)}`);
    } finally {
      jobs.delete(id);
      bus.emit('summary', id);
    }
  }

  /** Открытая группа: модель сама пишет выжимку, если её нет или состав группы изменился
   *  (вписанную вручную не трогает). */
  function maybeAutoSummary(id) {
    if (!store.setting('autoSummary', true) || !ctx.ai.ready || jobs.size || ai.busy) return;
    const g = store.group(id);
    if (!g || g.summaryBy === 'user') return;
    const items = store.inGroup(id);
    if (!items.length || items.some((it) => it._busy)) return;
    const sig = groupSig(items);
    if ((g.summary && g.summarySig === sig) || failed.get(id) === sig) return;
    summarizeGroup(id, { auto: true });
  }

  // ───────── элементы ─────────
  function setBusy(it, v) {
    if (v) it._busy = v; else delete it._busy;
    store.touch(it.id);
  }

  /** Текстовый элемент (код, промпт, цитата, текст) из черновика. */
  function fillText(it, d) {
    let text = String(d.text || '').replace(/\r\n?/g, '\n');
    it.kind = d.kind;
    if (d.kind === 'code') {
      const f = fencedCode(text);
      if (f) { text = f.code; it.lang = d.lang || f.lang; }
    }
    it.text = text.replace(/\s+$/, '').slice(0, TEXT_LIMIT);
    if (it.kind === 'code') it.lang = d.lang || it.lang || detectLang(it.text);
    if (d.model) it.model = d.model;
    if (d.author) it.author = d.author;
    if (d.origin) it.origin = d.origin;
    if (d.url) { it.url = d.url; it.site = siteName(d.url); }
    if (!it.title) { it.title = titleFor(it); it.titleBy = 'auto'; }
  }

  /** Ссылка: страница скачивается и становится статьёй (офлайн-копия), закладкой или файлом. */
  async function fillLink(it, d) {
    if (d.offline === false) { it.kind = 'link'; return; }
    setBusy(it, 'fetching');
    try {
      const r = await savePage(store, it.url);
      it.url = r.url || it.url;
      it.site = r.site || it.site;
      it.kind = r.kind;
      if (it.titleBy !== 'user' && r.title) { it.title = r.title; it.titleBy = 'page'; }
      for (const k of ['author', 'published', 'description']) if (r[k]) it[k] = r[k];
      if (r.media) { it.media = r.media; it.mime = r.mime; }
      if (r.cover) it.cover = r.cover;
      if (r.text) it.text = r.text;
      it.files = [...new Set([...(it.files || []), ...(r.files || [])])];
      if (r.html) { await store.putPage(it.id, r.html); it.page = true; }
      it.offline = r.kind === 'article' ? r.offline : r.kind === 'link' ? { at: Date.now(), short: true } : null;
    } catch (e) {
      it.kind = 'link';
      it.offline = { error: errText(e), at: Date.now() };
    }
  }

  async function extractText(f) {
    if (f.size > MAX_MEDIA) return '';
    const url = URL.createObjectURL(f);
    try {
      const b = await analyze({ name: f.name, size: f.size, ext: extOf(f.name), cat: categoryOf(f.name), url, read: (o, l) => f.slice(o, o + l).arrayBuffer() });
      return String(b.text || '').trim();
    } catch (e) {
      return '';
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Файл: картинка, PDF, видео и звук хранятся как есть; код и документы — текстом. */
  async function fillFile(it, d) {
    const f = d.file;
    const ext = mediaExt(f);
    const cat = categoryOf(f.name);
    if (ext && (IMAGE_EXT.includes(ext) || PLAYABLE.includes(ext))) {
      if (f.size > MAX_MEDIA) throw new Error(`«${f.name}» больше 64 МБ — такие файлы лучше хранить в Проводнике`);
      it.media = await store.putMedia(f, ext);
      it.mime = store.mimeOf(it.media);
      it.files = [it.media];
      it.kind = IMAGE_EXT.includes(ext) ? 'image' : 'file';
      it.origin = f.name;
      if (it.titleBy !== 'user') {
        it.title = titleFromFileName(f.name) || (it.kind === 'image'
          ? `Скриншот ${new Date().toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
          : f.name);
        it.titleBy = 'auto';
      }
      it.text = d.caption || '';
      if (ext === 'pdf') {
        const t = await extractText(f);
        if (t) it.text = [d.caption, t].filter(Boolean).join('\n\n').slice(0, TEXT_LIMIT);
      }
      return;
    }
    if (f.size > 8 << 20 && !['document', 'pdf', 'sheet', 'slides'].includes(cat)) throw new Error(`«${f.name}» — такой файл лучше хранить в Проводнике`);
    const lang = langFromExt(extOf(f.name));
    if (lang || ['html', 'css', 'js', 'python', 'code-other'].includes(cat)) {
      it.kind = 'code';
      it.text = decodeHtml(new Uint8Array(await f.slice(0, 2 << 20).arrayBuffer())).slice(0, TEXT_LIMIT);
      it.lang = lang || detectLang(it.text);
      if (it.titleBy !== 'user') { it.title = f.name; it.titleBy = 'auto'; }
      return;
    }
    const t = await extractText(f);
    if (!t && !d.caption) throw new Error(`в «${f.name}» не нашлось текста — такой файл лучше сохранить в Проводник`);
    it.kind = 'note';
    it.text = [d.caption, t].filter(Boolean).join('\n\n').slice(0, TEXT_LIMIT);
    it.origin = f.name;
    if (it.titleBy !== 'user') { it.title = titleFromFileName(f.name) || f.name; it.titleBy = 'auto'; }
  }

  /** Выжимка и теги: от модели (если она есть и разрешена) или правилами по тексту. priority —
   *  'background' (при сохранении, уступает запросам пользователя) или 'user' (по его просьбе). */
  async function describe(it, { useAi = true, priority = 'background' } = {}) {
    const hasText = (it.text && it.text.trim().length >= 20) || (it.description && it.description.length >= 20);
    if (useAi && ctx.ai.ready && hasText) {
      setBusy(it, 'describing');
      try {
        // своё название модель даёт текстам и промптам; коду — только если у него нет ни
        // комментария в начале, ни имени функции (название вида «Код на Python»)
        const needTitle = !['user', 'page'].includes(it.titleBy) &&
          (['note', 'prompt', 'file'].includes(it.kind) || (it.kind === 'code' && /^(Код на |Фрагмент кода)/.test(it.title || '')));
        const r = await ai.describe(it, { needTitle, priority });
        if (r.summary) { it.summary = r.summary; it.summaryBy = 'ai'; }
        if (r.tags.length) it.tags = mergeTags(it.tags, r.tags);
        if (needTitle && r.title) { it.title = r.title; it.titleBy = 'ai'; }
        if (r.summary) return 'ai';
      } catch (e) {
        console.warn('архив: выжимка от модели', e);
      }
    }
    if (!it.summary) {
      const s = autoSummary(it);
      if (s) { it.summary = s; it.summaryBy = 'auto'; }
    }
    if (!(it.tags || []).length) it.tags = mergeTags(it.tags, autoTags(it));
    return 'auto';
  }

  /**
   * Черновики → элементы группы. Черновик: { kind: 'link', url, offline } | { kind: 'file', file, caption }
   * | { kind: 'code' | 'prompt' | 'quote' | 'note', text, lang, model, author, origin, url } (+ title, tags).
   * opts: { groupId, ai — выжимка и теги от модели, via, select — показать в разделе, announce — сообщить,
   *         tags — общие теги, isNew — группа только что создана } → Promise<элементы>.
   * Элементы появляются в списке сразу и дозаполняются по очереди.
   */
  function addDrafts(drafts, { groupId, ai: useAi = true, via = 'manual', select = false, announce = false, tags = [], isNew = false } = {}) {
    const g = store.group(groupId);
    if (!g || !drafts.length) return Promise.resolve([]);
    const made = drafts.map((d) => {
      const it = newItem(d.kind === 'link' ? 'link' : d.kind === 'file' ? (/^image\//.test(d.file.type) ? 'image' : 'file') : d.kind, { group: g.id, source: via });
      if (d.title && d.title.trim()) { it.title = d.title.trim(); it.titleBy = 'user'; }
      it.tags = mergeTags(d.tags, tags);
      if (d.kind === 'link') { it.url = d.url; it.site = siteName(d.url); if (!it.title) it.title = it.site; }
      else if (d.kind === 'file') { if (!it.title) it.title = titleFromFileName(d.file.name) || d.file.name; }
      else fillText(it, d);
      it._busy = d.kind === 'link' && d.offline !== false ? 'fetching' : 'saving';
      store.putItem(it);
      return { it, d };
    });
    if (select) reveal({ groupId: g.id, itemId: made[made.length - 1].it.id, flash: true });
    const run = queue.then(async () => {
      const done = [], bad = [];
      for (const { it, d } of made) {
        try {
          if (d.kind === 'link') await fillLink(it, d);
          else if (d.kind === 'file') await fillFile(it, d);
          await describe(it, { useAi });
          it.updated = Date.now();
          delete it._busy;
          store.putItem(it);
          done.push(it);
        } catch (e) {
          bad.push(errText(e));
          delete it._busy;
          await store.removeItems([it.id]).catch(() => {});
        }
      }
      const offlineFailed = done.filter((it) => it.offline && it.offline.error);
      if (announce || bad.length || offlineFailed.length) report(done, bad, g, { via, isNew });
      return done;
    });
    queue = run.catch(() => {});
    return run;
  }

  function report(done, bad, g, { via, isNew }) {
    const parts = [];
    const where = `«${g.name}»${isNew ? ' (новая группа)' : ''}`;
    if (done.length === 1) {
      const it = done[0];
      const extra = [];
      if (it.kind === 'article' && it.offline && !it.offline.error) extra.push(`офлайн-копия${it.offline.images ? `, ${imagesWord(it.offline.images)}` : ''}`);
      if (it.offline && it.offline.error) extra.push(`офлайн-копию сохранить не удалось: ${it.offline.error}`);
      if (it.summaryBy === 'ai') extra.push('выжимка и теги от модели');
      parts.push(`Сохранено в ${where}: ${displayTitle(it)}${extra.length ? ` — ${extra.join('; ')}` : ''}`);
    } else if (done.length) {
      const offline = done.filter((it) => it.kind === 'article' && it.offline && !it.offline.error).length;
      const noCopy = done.filter((it) => it.offline && it.offline.error).length;
      parts.push(`Сохранено в ${where}: ${itemsWord(done.length)}${offline ? `, офлайн-копий — ${offline}` : ''}${noCopy ? `, без копии — ${noCopy}` : ''}`);
    }
    if (bad.length) parts.push(bad.length === 1 ? `Не удалось сохранить: ${bad[0]}` : `Не удалось сохранить ${bad.length}: ${bad[0]}`);
    if (!parts.length) return;
    const ids = done.map((it) => it.id);
    const here = openGroupId() === g.id;
    let opts = {};
    if (ids.length && !here) opts = { action: 'Открыть', onAction: () => reveal({ groupId: g.id, itemId: ids[ids.length - 1], flash: true }) };
    else if (ids.length && via === 'paste') opts = { action: 'Отменить', onAction: () => removeItems(ids, { quiet: true }) };
    ctx.toast(parts.join('. '), { ...opts, timeout: 7000 });
  }

  function updateItem(it, patch) {
    const cur = store.item(it.id);
    if (!cur) return;
    Object.assign(cur, patch);
    if ('text' in patch && cur.kind === 'code' && !patch.lang) cur.lang = cur.lang || detectLang(cur.text);
    if ('url' in patch) cur.site = cur.url ? siteName(cur.url) : '';
    if (!cur.title) { cur.title = titleFor(cur) || cur.site; cur.titleBy = 'auto'; }
    cur.updated = Date.now();
    store.putItem(cur);
  }

  function moveItems(ids, groupId) {
    if (!store.group(groupId)) return;
    for (const id of ids) {
      const it = store.item(id);
      if (!it || it.group === groupId) continue;
      it.group = groupId;
      it.updated = Date.now();
      store.putItem(it);
    }
  }

  async function removeItems(ids, { quiet = false } = {}) {
    let list;
    try {
      list = await store.removeItems(ids);
    } catch (e) {
      ctx.toast(`Не удалось удалить: ${errText(e)}`);
      return;
    }
    if (!list.length || quiet) return;
    ctx.toast(list.length === 1 ? `Удалено: ${displayTitle(list[0])}` : `Удалено ${itemsWord(list.length)}`, {
      action: 'Вернуть', timeout: 8000,
      onAction: () => store.restoreItems(list.map((it) => it.id))
        .then((back) => { if (back.length === 1) reveal({ groupId: back[0].group, itemId: back[0].id, flash: true }); })
        .catch((e) => ctx.toast(`Не удалось вернуть: ${errText(e)}`)),
    });
  }

  /** Скачать страницу заново (офлайн-копия). */
  function refetch(id) {
    const it = store.item(id);
    if (!it || it._busy || !it.url) return;
    setBusy(it, 'fetching');
    queue = queue.then(async () => {
      const before = it.kind;
      await fillLink(it, { offline: true });
      if (it.summaryBy !== 'ai' && it.summaryBy !== 'user') { it.summary = ''; await describe(it, { useAi: true }); }
      it.updated = Date.now();
      delete it._busy;
      store.putItem(it);
      if (it.offline && it.offline.error) ctx.toast(`Офлайн-копию сохранить не удалось: ${it.offline.error}`);
      else if (it.kind === 'article') ctx.toast(`Офлайн-копия «${displayTitle(it)}» ${before === 'article' ? 'обновлена' : 'сохранена'}${it.offline.images ? ` — ${imagesWord(it.offline.images)}` : ''}`);
      else ctx.toast('На странице не нашлось статьи — сохранены название, описание и обложка');
    }).catch((e) => { delete it._busy; store.touch(it.id); ctx.toast(errText(e)); });
  }

  /** Выжимка и теги заново — от модели. */
  function redescribe(id, { announce = false } = {}) {
    const it = store.item(id);
    if (!it || it._busy) return;
    if (!ctx.ai.ready) {
      ctx.toast('Выжимку и теги пишет локальная модель — выберите её и установите движок', { action: 'Модели', onAction: () => ctx.ai.manage() });
      return;
    }
    if (String(it.text || '').trim().length < 20 && String(it.description || '').trim().length < 20) {
      ctx.toast(it.kind === 'image' ? 'Модель видит только текст — добавьте к картинке подпись («Изменить»), и она её опишет' : 'Модели нечего описывать: в элементе почти нет текста');
      return;
    }
    setBusy(it, 'describing');
    queue = queue.then(async () => {
      const prevSummary = it.summary;
      it.summary = '';
      const by = await describe(it, { useAi: true, priority: 'user' });   // по просьбе — сразу
      if (by !== 'ai' && prevSummary) it.summary = prevSummary;
      it.updated = Date.now();
      delete it._busy;
      store.putItem(it);
      if (by === 'ai') ctx.toast(announce ? `Выжимка «${displayTitle(it)}»: ${it.summary}` : 'Выжимка и теги обновлены', { timeout: announce ? 12000 : 3000 });
      else ctx.toast('Модель не ответила по форме — выжимка осталась прежней');
    }).catch((e) => { delete it._busy; store.touch(it.id); ctx.toast(errText(e)); });
  }

  /** Группа для элемента, если её не назвали: открытая в Архиве, по виду («Код» для кода) или «Входящие». */
  function targetGroup(ref, first, inArchive) {
    if (ref && ref.id && store.group(ref.id)) return { g: store.group(ref.id), isNew: false };
    if (ref && ref.name && ref.explicit) {
      const had = findGroup(ref.name, store.groups());
      return { g: had || addGroup(ref.name), isNew: !had };
    }
    if (inArchive && view && view.currentGroup()) return { g: view.currentGroup(), isNew: false };
    const kind = !first ? 'note' : first.kind === 'link' ? 'article' : first.kind === 'file' ? (/^image\//.test(first.file.type) ? 'image' : 'file') : first.kind;
    for (const name of KIND_GROUPS[kind] || []) {
      const g = findGroup(name, store.groups());
      if (g) return { g, isNew: false };
    }
    const had = findGroup('Входящие', store.groups());
    return { g: had || addGroup('Входящие'), isNew: !had };
  }

  function addFiles(files, groupId, { via = 'drop' } = {}) {
    const list = files.slice(0, 30);
    if (!list.length) return Promise.resolve([]);
    const gid = groupId || targetGroup(null, { kind: 'file', file: list[0] }, false).g.id;
    return addDrafts(list.map((file) => ({ kind: 'file', file })), { groupId: gid, via, announce: true, select: true });
  }

  /** Черновик текстового элемента по подсказке вида или по содержимому. */
  function textDraft(body, hint = '') {
    const text = String(body || '').trim();
    if (hint === 'prompt') return { kind: 'prompt', text };
    if (hint === 'quote') {
      const m = /^[«"“„]?([\s\S]+?)[»"”]?\s*(?:[—–]\s*([^—–\n]{2,80}))?$/.exec(text);
      return { kind: 'quote', text: m ? m[1].trim() : text, author: m && m[2] ? m[2].trim() : '' };
    }
    if (hint === 'code' || fencedCode(text) || looksLikeCode(text)) return { kind: 'code', text };
    return { kind: 'note', text };
  }

  /** Текст из буфера обмена: ссылки, код или текст. */
  function addText(text, groupId, { via = 'paste' } = {}) {
    const t = String(text || '').trim();
    if (!t) return Promise.resolve([]);
    const urls = findUrls(t);
    const onlyLinks = urls.length && !t.replace(/(?:https?:\/\/|www\.)[^\s<>"'«»]+/giu, '').trim();
    const drafts = onlyLinks ? urls.slice(0, 20).map((url) => ({ kind: 'link', url })) : [textDraft(t)];
    return addDrafts(drafts, { groupId, via, announce: true, select: true });
  }

  // ───────── команды ИИ-панели ─────────
  function saveCommand(cmd, files, inArchive) {
    const drafts = [];
    for (const url of cmd.urls) drafts.push({ kind: 'link', url });
    let body = String(cmd.body || '');
    for (const url of cmd.urls) body = body.split(url).join(' ');
    body = body.replace(/(?:https?:\/\/|www\.)[^\s<>"'«»]+/giu, ' ').replace(/[ \t]+/g, ' ').trim();
    let caption = '';
    if (files.length) {
      // короткая строка при картинках — их подпись, а не отдельный текст
      if (body && body.length <= 160 && !body.includes('\n') && !cmd.itemKind) { caption = body; body = ''; }
      for (const file of files.slice(0, 20)) drafts.push({ kind: 'file', file, caption });
    }
    if (body && (body.length >= 3)) drafts.push(textDraft(body, cmd.itemKind));
    if (!drafts.length) {
      ctx.toast('Что сохранить в архив? Вставьте ссылку или текст после двоеточия, прикрепите картинку или файл — например: «Закинь в архив промпт: …»', { timeout: 8000 });
      return;
    }
    const { g, isNew } = targetGroup(cmd.group, drafts[0], inArchive);
    addDrafts(drafts, { groupId: g.id, via: 'ai', announce: true, select: inArchive, tags: cmd.tags, isNew });
    const fetching = drafts.filter((d) => d.kind === 'link').length;
    if (fetching) ctx.toast(`Сохраняю в «${g.name}»${fetching === 1 ? ' — скачиваю страницу для офлайн-чтения…' : ` ${fetching} ${plural(fetching, 'страницу', 'страницы', 'страниц')} для офлайн-чтения…`}`, { timeout: 3500 });
  }

  function summarizeCommand(cmd, inArchive) {
    let g = cmd.group && cmd.group.id ? store.group(cmd.group.id) : null;
    if (!g && cmd.group && cmd.group.name) {
      const name = cmd.group.name;
      ctx.toast(`В архиве нет группы «${name}»`, { action: 'Создать', onAction: () => { const ng = addGroup(name); reveal({ groupId: ng.id }); } });
      return;
    }
    if (!g && inArchive && view) g = view.currentGroup();
    if (!g) {
      ctx.toast('Какую группу проанализировать? Например: «Обнови выжимку группы Статьи»');
      return;
    }
    reveal({ groupId: g.id });
    summarizeGroup(g.id, { announce: true });
  }

  function findCommand(cmd) {
    const q = parseQuery(cmd.query);
    const n = q.empty ? store.items().length : store.items().filter((it) => matchItem(it, q)).length;
    reveal({ query: cmd.query, groupId: cmd.group && cmd.group.id, jump: true });
    if (q.empty) ctx.toast(`В архиве ${itemsWord(n)} в ${store.groups().length} ${plural(store.groups().length, 'группе', 'группах', 'группах')}`);
    else ctx.toast(n ? `Нашёл в архиве: ${itemsWord(n)} по запросу «${cmd.query}»` : `В архиве ничего не нашлось по запросу «${cmd.query}»`);
  }

  /** Сообщение ИИ-панели. true — принято (поле очистится). */
  function command(p, inArchive) {
    const text = String(p.text || '').trim();
    const files = p.files || [];
    if (!text) {
      // в открытом Архиве вложения без слов просто сохраняются в открытую группу
      if (inArchive && files.length) { addFiles(files, openGroupId(), { via: 'ai' }); return true; }
      return false;
    }
    const cmd = parseCommand(text, { hasFiles: files.length > 0, inArchive, groups: store.groups() });
    if (!cmd) return false;
    switch (cmd.kind) {
      case 'save': saveCommand(cmd, files, inArchive); return true;
      case 'summarize': summarizeCommand(cmd, inArchive); return true;
      case 'item-summary': {
        const it = view && view.currentItem();
        if (!it) { ctx.toast('Какой элемент? Откройте его в архиве — и повторите просьбу'); return true; }
        redescribe(it.id, { announce: true });
        return true;
      }
      case 'find': findCommand(cmd); return true;
      case 'create-group': {
        if (!cmd.name) {
          ctx.navigate('archive');
          if (view) view.newGroup();
          return true;
        }
        const had = findGroup(cmd.name, store.groups());
        const g = had || addGroup(cmd.name);
        reveal({ groupId: g.id });
        ctx.toast(had ? `Группа «${g.name}» уже есть — открыл её` : `Создана группа «${g.name}»`);
        return true;
      }
      case 'open-group': reveal({ groupId: cmd.group.id, query: cmd.query || undefined }); return true;
      case 'open': ctx.navigate('archive'); return true;
      default: return false;
    }
  }

  // ───────── импорт ─────────
  async function importLegacy(file) {
    let data;
    try {
      data = fromLegacy(JSON.parse(await file.text()));
    } catch (e) {
      ctx.toast(`Не удалось прочитать «${file.name}»: ${errText(e)}`);
      return;
    }
    let groups = 0, items = 0;
    for (const lg of data.groups) {
      const had = findGroup(lg.name, store.groups());
      const g = had || addGroup(lg.name);
      if (!had) groups++;
      if (lg.summary && !g.summary) { g.summary = lg.summary; g.summaryBy = 'user'; g.summaryAt = Date.now(); }
      for (const d of lg.items) {
        const it = newItem(d.kind, { group: g.id, source: 'import', title: d.title, titleBy: d.title ? 'user' : '' });
        fillText(it, d);
        it.tags = mergeTags(d.tags, []);
        await describe(it, { useAi: false });
        store.putItem(it, { quiet: true });
        items++;
      }
    }
    store.saveGroups();
    ctx.toast(`Импортировано: ${groups} ${plural(groups, 'группа', 'группы', 'групп')} и ${itemsWord(items)}`);
  }

  // ───────── материалы для ссылок из других разделов (ctx.share) ─────────
  const itemRef = (it) => {
    const g = store.group(it.group);
    return {
      id: it.id, title: displayTitle(it), sub: `${kindLabel(it)}${g ? ` · ${g.name}` : ''}`, icon: kindIcon(it),
      kind: it.kind, at: it.created || 0, created: it.created || 0,
      text: [displayTitle(it), it.summary, (it.tags || []).join(' '), g ? g.name : '', String(it.text || '').slice(0, 3000)].filter(Boolean).join('\n'),
    };
  };
  const links = {
    title: 'Архив', icon: 'archive',
    get loaded() { return store.loaded; },
    items: () => store.items().sort((a, b) => (b.created || 0) - (a.created || 0)).map(itemRef),
    get: (id) => { const it = store.item(id); return it ? itemRef(it) : null; },
    open: (id) => { const it = store.item(id); if (it) reveal({ groupId: it.group, itemId: id, flash: true }); },
    on: (fn) => store.on(fn),
  };

  return {
    store, ai, links,
    on: bus.on,
    async load() {
      try {
        await store.load();
      } catch (e) {
        console.error('архив', e);
        ctx.toast(`Архив: не удалось прочитать хранилище — ${errText(e)}`);
      }
      // первый запуск — несколько групп для начала (удалённые не возвращаются)
      if (!store.groups().length && !store.setting('seeded', false)) {
        store.setGroups(DEFAULT_GROUPS.map((n) => newGroup(n)));
        store.setSetting('seeded', true);
      }
      // элементы без группы (документ групп потерян) — во «Входящие»
      const orphans = store.items().filter((it) => !store.group(it.group));
      if (orphans.length) {
        const g = addGroup('Входящие');
        for (const it of orphans) { it.group = g.id; store.putItem(it, { quiet: true }); }
      }
    },
    bindView(v) {
      view = v;
      const list = pending;
      pending = [];
      for (const o of list) v.reveal(o);
    },
    command,
    fromDrop(dt) {
      takeDropped(dt).then((r) => {
        if (r.truncated) ctx.toast(`Из папок взяты первые ${r.files.length} файлов`);
        if (!r.files.length) { if (r.folders) ctx.toast('В папке нет файлов'); return; }
        addFiles(r.files, openGroupId(), { via: 'drop' });
      });
    },
    addGroup, renameGroup, moveGroup, removeGroup, setGroupSummary,
    summarizeGroup, stopSummary, summaryJob, maybeAutoSummary,
    addDrafts, addFiles, addText, updateItem, moveItems, removeItems, refetch, redescribe,
    importLegacy,
  };
}
