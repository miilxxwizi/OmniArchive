/* OmniArchive · Проводник (раздел 1) — встроенное локальное хранилище файлов.
 *
 * Файлы из системного проводника можно бросить на главное меню, боковую панель или в сам
 * раздел: они копируются в хранилище этого пользователя (src-tauri/src/explorer.rs) и
 * раскладываются по разделам по типу. ИИ-панель понимает «сохрани это в проводник», «найди
 * последний файл с кодом», «кратко объясни, что внутри этого документа» (intents.js).
 * Приём файлов и команды работают с запуска приложения — их включает init, до открытия раздела.
 */
import { esc, html, formatBytes, plural } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog, confirmDialog } from '../../shell/ui.js';
import { createStore } from './store.js';
import { takeDropped } from './drop.js';
import { analyze } from './brief.js';
import { parseCommand, matchTerms } from './intents.js';
import { category, GROUPS, typeLabel, isRunnable, extOf, categoryOf } from './types.js';
import { briefHtml, placePath } from './details.js';
import { fileIcon, shortDate, glyphOf } from './look.js';

let svc = null;

export default {
  styles: ['css/sections/explorer.css'],

  init(ctx) {
    svc = createService(ctx);
    ctx.share(svc.links);       // файлы для вложений задач в Планах
    ctx.acceptDrops({
      zones: ['home', 'sidebar', 'explorer'],
      icon: 'folder',
      title: 'Отпустите, чтобы сохранить в Проводник',
      text: 'Файлы скопируются в локальное хранилище и сами разложатся по типам',
      onDrop: (dt) => svc.importDropped(dt),
    });
    // команды из ИИ-панели в любом разделе (в открытом Проводнике их получает onSubmit)
    ctx.on('submit', (p) => {
      if (!p.handled && p.section !== 'explorer' && svc.command(p, false)) p.handled = true;
    });
    svc.refresh(true);
  },

  // окно раздела — отдельным модулем: при запуске работают только службы (init),
  // а ui.js каркас подгружает в простое (preload) или при первом открытии
  preload: () => import('./ui.js'),

  async mount(root, ctx) {
    const { createView } = await import('./ui.js');
    const view = createView(root, ctx, svc);
    svc.bindView(view);
    return {
      show() { view.show(); svc.refresh(); },
      hide() { view.hide(); },
      onSubmit: (p) => svc.command(p, true),
    };
  },
};

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', avif: 'image/avif', pdf: 'application/pdf', txt: 'text/plain' };
const errText = (e) => {
  if (e && e.name === 'NotFoundError') return 'это папка или файл больше недоступен';
  if (e && e.name === 'NotReadableError') return 'файл не читается — возможно, он открыт в другой программе';
  return String((e && e.message) || e || 'неизвестная ошибка');
};
const filesWord = (n) => `${n} ${plural(n, 'файл', 'файла', 'файлов')}`;

function createService(ctx) {
  const store = createStore(ctx.desktop);
  const transfer = createTransfer();
  const briefs = new Map();
  let view = null, pending = null, queue = Promise.resolve(), lastLoad = 0;
  let recent = { ids: [], at: 0 };     // последний импорт — «объясни это» сразу после сохранения

  const picker = html('<input type="file" multiple hidden>');
  document.body.appendChild(picker);
  picker.addEventListener('change', () => {
    const files = [...picker.files];
    picker.value = '';
    if (files.length) importFiles(files, { source: 'picker' });
  });

  /** Открыть Проводник и показать файлы (до первого открытия — запомнить и показать при монтировании). */
  function showInExplorer(opts) {
    if (view) view.reveal(opts); else pending = opts;
    ctx.navigate('explorer');
  }

  // ───────── сохранение ─────────
  function importFiles(files, opts = {}) {
    const run = queue.then(() => doImport(files.filter(Boolean), opts));
    queue = run.catch(() => {});
    return run;
  }

  async function doImport(files, { source = 'drop', favorite = false, then = null, quiet = false } = {}) {
    if (!files.length) return null;
    const job = transfer.start(files);
    const added = [], dupes = [], failed = [];
    let done = 0;
    for (const f of files) {
      if (job.signal.aborted) break;
      job.update(f, done);
      try {
        const r = await store.importFile(f, { source, signal: job.signal, onProgress: (n) => job.update(f, done + n) });
        (r.duplicate ? dupes : added).push(r.entry);
      } catch (e) {
        if (e && e.name === 'AbortError') break;
        failed.push({ name: f.name, error: errText(e) });
      }
      done += f.size;
    }
    job.finish();
    const entries = [...added, ...dupes];
    if (favorite && entries.length) await store.setFavorite(entries.map((e) => e.id), true).catch(() => {});
    if (entries.length) recent = { ids: entries.map((e) => e.id), at: Date.now() };
    // quiet — о результате сообщит тот, кто просил сохранить (например, Планы)
    if (!quiet) report({ added, dupes, failed, favorite, canceled: job.signal.aborted, then, entries });
    return { added, dupes, failed };
  }

  function report({ added, dupes, failed, favorite, canceled, then, entries }) {
    const parts = [];
    if (added.length === 1) parts.push(`Сохранено в «${placePath(added[0].cat)}»: ${added[0].name}`);
    else if (added.length) {
      const by = new Map();
      for (const e of added) by.set(category(e.cat).title, (by.get(category(e.cat).title) || 0) + 1);
      parts.push(`Сохранено ${filesWord(added.length)}: ${[...by].map(([t, n]) => `${t} — ${n}`).join(', ')}`);
    }
    if (dupes.length) parts.push(dupes.length === 1 && !added.length ? `«${dupes[0].name}» уже есть в Проводнике` : `уже были в Проводнике: ${dupes.length}`);
    if (failed.length) parts.push(failed.length === 1 ? `не удалось сохранить «${failed[0].name}»: ${failed[0].error}` : `не удалось сохранить ${filesWord(failed.length)}`);
    if (canceled) parts.push('сохранение остановлено');
    if (favorite && entries.length) parts.push('добавлено в избранное');
    if (then === 'explain' && entries.length) explainStored(entries[0].id);
    if (!parts.length) return;
    const text = parts.map((p, i) => (i ? p : p[0].toUpperCase() + p.slice(1))).join('. ');
    const ids = entries.map((e) => e.id);
    // открытый Проводник сразу выделяет новые файлы, если они видны в текущем разделе;
    // остальные — по кнопке «Показать»
    const here = then !== 'explain' && view && ctx.isActive() ? view.visible(ids) : [];
    if (here.length) view.reveal({ select: here, flash: true, keepPlace: true });
    ctx.toast(text, ids.length > here.length && then !== 'explain'
      ? { action: 'Показать', onAction: () => showInExplorer({ place: ids.length === 1 ? entries[0].cat : 'recent', query: '', select: ids, flash: true }) }
      : {});
  }

  function importDropped(dt, opts = {}) {
    takeDropped(dt).then((r) => {
      if (r.truncated) ctx.toast(`Из папок взяты первые ${r.files.length} файлов`);
      if (!r.files.length) { if (r.folders) ctx.toast('В папке нет файлов для сохранения'); return; }
      importFiles(r.files, { source: 'drop', ...opts });
    });
  }

  // ───────── действия с файлами ─────────
  /** Открыть файл прямо в приложении — окном просмотра поверх любого раздела (окно грузится по запросу). */
  async function viewFile(id, list = null) {
    const e = store.get(id);
    if (!e) return;
    const { openViewer } = await import('./viewer.js');
    const pool = list && list.some((x) => x.id === id) ? list : [e];
    openViewer({ store, svc: api, ctx, list: pool, index: pool.findIndex((x) => x.id === id) });
  }

  /** Открыть программой Windows по умолчанию (в превью — во вкладке браузера). */
  async function open(ids) {
    const list = ids.map((id) => store.get(id)).filter(Boolean);
    if (list.length > 8 && !(await confirmDialog({ title: `Открыть ${filesWord(list.length)}?`, text: 'Каждый файл откроется в своей программе.', ok: 'Открыть' }))) return;
    for (const e of list) {
      if (store.native && isRunnable(e.name)) {
        const ok = await confirmDialog({
          title: `Запустить «${e.name}»?`,
          text: `${typeLabel(e.name)} — файл запустится как программа на этом компьютере. Открывайте только файлы из источников, которым доверяете.`,
          ok: 'Запустить',
        });
        if (!ok) continue;
      }
      try { await store.open(e.id); } catch (err) { ctx.toast(`Не удалось открыть «${e.name}»: ${errText(err)}`); }
    }
  }

  async function favorite(ids, value) {
    if (!ids.length) return;
    try { await store.setFavorite(ids, value); } catch (e) { ctx.toast(`Не удалось изменить избранное: ${errText(e)}`); return; }
    const one = ids.length === 1 ? store.get(ids[0]) : null;
    ctx.toast(value
      ? (one ? `«${one.name}» — в избранном` : `В избранное добавлено: ${ids.length}`)
      : (one ? `«${one.name}» убран из избранного` : `Убрано из избранного: ${ids.length}`));
  }

  async function remove(ids) {
    if (!ids.length) return;
    if (ids.length >= 10 && !(await confirmDialog({ title: `Удалить ${filesWord(ids.length)}?`, text: 'Файлы удалятся из Проводника. Вернуть их можно кнопкой в уведомлении.', ok: 'Удалить' }))) return;
    let r;
    try { r = await store.remove(ids); } catch (e) { ctx.toast(`Не удалось удалить: ${errText(e)}`); return; }
    if (r.removed.length) {
      const back = r.removed.map((e) => e.id);
      ctx.toast(r.removed.length === 1 ? `Удалён «${r.removed[0].name}»` : `Удалено ${filesWord(r.removed.length)}`, {
        action: 'Вернуть',
        timeout: 8000,
        onAction: () => store.restore(back)
          .then((list) => { if (list.length && view) view.reveal({ select: list.map((e) => e.id), flash: true, keepPlace: true }); })
          .catch((e) => ctx.toast(`Не удалось вернуть: ${errText(e)}`)),
      });
    }
    if (r.failed.length) ctx.toast(`Не удалось удалить «${r.failed[0].entry.name}»: ${r.failed[0].error}`);
  }

  async function attach(ids) {
    const files = [];
    for (const id of ids) {
      const e = store.get(id);
      if (!e) continue;
      if (e.size > 64 << 20) { ctx.toast(`«${e.name}» больше 64 МБ — прикрепите его через «+» в ИИ-панели`); continue; }
      try { files.push(new File([await store.read(e, 0, e.size)], e.name, { type: MIME[e.ext] || '', lastModified: e.modified })); }
      catch (err) { ctx.toast(`Не удалось прочитать «${e.name}»: ${errText(err)}`); }
    }
    if (files.length) { ctx.composer.addFiles(files); ctx.composer.focus(); }
  }

  function brief(e) {
    const key = `${e.id}:${e.size}:${e.modified}`;
    if (!briefs.has(key)) {
      if (briefs.size > 200) briefs.clear();
      briefs.set(key, analyze({ name: e.name, size: e.size, ext: e.ext, cat: e.cat, url: store.url(e), read: (o, l) => store.read(e, o, l) }));
    }
    return briefs.get(key);
  }

  // ───────── команды ИИ-панели ─────────
  function find(cmd) {
    let list = store.files;
    if (cmd.inFavorites) list = list.filter((f) => f.favorite);
    if (cmd.cats.length) list = list.filter((f) => cmd.cats.includes(f.cat));
    if (cmd.terms.length) list = list.filter((f) => matchTerms(f.name, cmd.terms));
    const by = cmd.biggest ? (a, b) => b.size - a.size : cmd.oldest ? (a, b) => a.added - b.added : (a, b) => b.added - a.added;
    return [...list].sort(by);
  }

  function describe(cmd) {
    let s = cmd.place === 'group:code' ? GROUPS.code.gen : cmd.cats.length === 1 ? category(cmd.cats[0]).gen : cmd.cats.includes('document') ? 'документов' : 'файлов';
    if (cmd.terms.length) s += ` с «${cmd.terms.join(' ')}» в названии`;
    if (cmd.inFavorites) s += ' в избранном';
    return s;
  }

  function runFind(cmd) {
    const res = find(cmd);
    if (!res.length) {
      ctx.toast(store.files.length ? `Не нашёл ${describe(cmd)} в Проводнике`
        : 'В Проводнике пока нет файлов — перетащите их в окно или прикрепите к ИИ-панели и скажите «Сохрани это в проводник»');
      return;
    }
    const e = res[0];
    const single = cmd.latest || cmd.oldest || cmd.biggest || res.length === 1;
    const place = cmd.inFavorites ? 'favorites' : cmd.place || 'all';
    showInExplorer({ place, query: cmd.terms.join(' '), select: [e.id], flash: true });
    // «Открой последний PDF» — сразу открываем найденный файл в окне просмотра
    if (cmd.open && single) { viewFile(e.id); return; }
    if (single) {
      const type = typeLabel(e.name);
      ctx.toast(`Нашёл: ${e.name} — ${type[0].toLowerCase() + type.slice(1)}, добавлен ${shortDate(e.added)}`, { action: 'Открыть', onAction: () => viewFile(e.id) });
    } else {
      ctx.toast(`Нашёл ${filesWord(res.length)}${cmd.terms.length ? ` по запросу «${cmd.terms.join(' ')}»` : ''}`);
    }
  }

  /** Какой файл имеется в виду: названный или найденный по типу, выделенный, только что сохранённый. */
  function targetOf(cmd) {
    const named = cmd.terms.length || cmd.latest || cmd.oldest || cmd.biggest || (cmd.cats.length && !cmd.self);
    if (named) return find(cmd)[0] || null;
    const sel = view ? view.selection() : [];
    if (sel.length) return store.get(sel[0]);
    if (recent.ids.length && Date.now() - recent.at < 30 * 60e3) return store.get(recent.ids[0]);
    return null;
  }

  function explainStored(id) {
    showInExplorer({ select: [id], brief: true, flash: true });
  }

  /** «Кратко» о прикреплённых к сообщению файлах — без сохранения, в отдельном окне. */
  function explainFiles(files) {
    const list = files.slice(0, 6);
    const urls = [];
    const body = html('<div class="ex-explain"></div>');
    const foot = html(`<div><button type="button" class="btn btn-quiet" data-a="close">Закрыть</button>` +
      `<button type="button" class="btn btn-primary" data-a="save">${icon('upload')}Сохранить в Проводник</button></div>`);
    const dlg = openDialog({
      title: list.length === 1 ? `Кратко о файле «${list[0].name}»` : `Кратко о ${list.length} файлах`,
      subtitle: 'Разобрано без ИИ, прямо на этом компьютере — файлы никуда не отправлялись',
      body, footer: foot, width: 680, className: 'modal-explain',
      onClose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
    });
    for (const f of list) {
      const cat = categoryOf(f.name);
      const sec = html(`<section class="ex-brief" data-state="loading"><div class="ex-explain-head">${fileIcon({ name: f.name, cat })}` +
        `<div class="ex-explain-title"><b>${esc(f.name)}</b><span>${esc(typeLabel(f.name))} · ${formatBytes(f.size)}</span></div></div>` +
        '<div class="ex-brief-wait"><span class="spinner"></span>Разбираем содержимое…</div></section>');
      body.appendChild(sec);
      const url = URL.createObjectURL(f);
      urls.push(url);
      analyze({ name: f.name, size: f.size, ext: extOf(f.name), cat, url, read: (o, l) => f.slice(o, o + l).arrayBuffer() })
        .then((b) => { sec.dataset.state = 'ready'; sec.querySelector('.ex-brief-wait').outerHTML = briefHtml(b); });
    }
    foot.addEventListener('click', (ev) => {
      const a = ev.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'save') importFiles(files, { source: 'ai' });
      dlg.close();
    });
  }

  /** Сообщение ИИ-панели. true — команда принята (поле очистится). */
  function command(p, inExplorer) {
    const files = p.files || [];
    const text = String(p.text || '').trim();
    if (!text) {
      // в открытом Проводнике вложения без текста просто сохраняются
      if (inExplorer && files.length) { importFiles(files, { source: 'ai' }); return true; }
      return false;
    }
    const cmd = parseCommand(text, { hasFiles: files.length > 0 });
    if (cmd.save) {
      if (!files.length) {
        ctx.toast('Нечего сохранять: прикрепите файлы кнопкой «+» или перетащите их на ИИ-панель — и повторите команду');
        return true;
      }
      importFiles(files, { source: 'ai', favorite: cmd.favorite, then: cmd.explain ? 'explain' : null });
      return true;
    }
    if (cmd.explain) {
      if (files.length) { explainFiles(files); return true; }
      const t = targetOf(cmd);
      if (!t) {
        ctx.toast(store.files.length ? 'Какой файл разобрать? Выберите его в Проводнике или прикрепите к сообщению' : 'Прикрепите файл к сообщению — и я кратко расскажу, что внутри');
        return true;
      }
      explainStored(t.id);
      return true;
    }
    if (cmd.favorite || cmd.unfavorite) {
      const t = cmd.terms.length || cmd.cats.length || cmd.latest ? find(cmd)[0] : null;
      const ids = t ? [t.id] : view ? view.selection() : [];
      if (!ids.length) { ctx.toast('Какие файлы? Выберите их в Проводнике или назовите, например: «добавь последний PDF в избранное»'); return true; }
      favorite(ids, !cmd.unfavorite);
      if (t) showInExplorer({ select: ids, flash: true });
      return true;
    }
    if (cmd.find) { runFind(cmd); return true; }
    return false;
  }

  // ───────── файлы для ссылок из других разделов (ctx.share) ─────────
  const fileRef = (e) => ({
    id: e.id, title: e.name, sub: `${typeLabel(e.name)} · ${formatBytes(e.size)}`, icon: glyphOf(e.cat),
    kind: e.cat, at: e.used || e.added || 0, created: e.added || 0, text: e.name,
  });
  const links = {
    title: 'Проводник', icon: 'folder',
    get loaded() { return store.loaded; },
    items: () => [...store.files].sort((a, b) => b.used - a.used).map(fileRef),
    get: (id) => { const e = store.get(id); return e ? fileRef(e) : null; },
    /** Открыть файл прямо в приложении — окном просмотра поверх раздела, откуда его открыли. */
    open: (id) => viewFile(id),
    /** Открыть файл программой по умолчанию (в превью — в новой вкладке). */
    run: (id) => open([id]),
    /** Сохранить файлы в Проводник без своего уведомления → { items, failed: [{ name, error }] }. */
    async save(files, { source = 'link' } = {}) {
      const r = await importFiles(files, { source, quiet: true });
      return { items: r ? [...r.added, ...r.dupes].map(fileRef) : [], failed: r ? r.failed : [] };
    },
    on: (fn) => store.on(fn),
  };

  const api = {
    store, links, view: viewFile,
    bindView(v) {
      view = v;
      if (pending) { const p = pending; pending = null; v.reveal(p); }
    },
    /** Перечитать список (в папку могли положить файлы вручную) — не чаще раза в 4 секунды. */
    refresh(force = false) {
      if (!force && Date.now() - lastLoad < 4000) return;
      lastLoad = Date.now();
      store.load().catch((e) => {
        console.error('проводник', e);
        ctx.toast(`Проводник: не удалось прочитать хранилище — ${errText(e)}`);
      });
    },
    importFiles, importDropped, command, open, favorite, remove, brief, attach,
    rename: (id, name) => store.rename(id, name),
    touch: (id) => store.touch(id),
    /** Показать файл в системном проводнике; без id — открыть папку хранилища. */
    reveal: (id) => store.reveal(id).catch((e) => ctx.toast(errText(e))),
    pick: () => picker.click(),
  };
  return api;
}

/** Карточка хода сохранения (появляется, если сохранение дольше 0,4 с). */
function createTransfer() {
  return {
    start(files) {
      const total = files.reduce((a, f) => a + f.size, 0);
      const ctrl = new AbortController();
      let el = null, name = '', done = 0, index = 0;
      const paint = () => {
        if (!el) return;
        el.querySelector('.xt-title').textContent = files.length === 1 ? 'Сохраняем в Проводник' : `Сохраняем ${index + 1} из ${files.length}`;
        el.querySelector('.xt-sub').textContent = `${name} · ${formatBytes(done)} из ${formatBytes(total)}`;
        el.querySelector('.xt-bar i').style.width = `${total ? Math.min(100, (done / total) * 100).toFixed(1) : 100}%`;
      };
      const timer = setTimeout(() => {
        el = html(`<div class="explorer-transfer" role="status"><span class="spinner"></span>` +
          '<div class="xt-text"><div class="xt-title"></div><div class="xt-sub"></div><div class="xt-bar"><i></i></div></div>' +
          `<button type="button" class="icon-btn" aria-label="Остановить сохранение" data-tip="Остановить">${icon('x')}</button></div>`);
        el.querySelector('button').addEventListener('click', () => ctrl.abort());
        document.body.appendChild(el);
        paint();
      }, 400);
      return {
        signal: ctrl.signal,
        update(file, bytes) { name = file.name; done = bytes; index = files.indexOf(file); paint(); },
        finish() {
          clearTimeout(timer);
          if (!el) return;
          const node = el;
          el = null;
          node.classList.add('out');
          setTimeout(() => node.remove(), 200);
        },
      };
    },
  };
}
