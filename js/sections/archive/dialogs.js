/* OmniArchive · Архив — окна: «Добавить в архив» / «Изменить» и окно с одним полем (группы, выжимки). */
import { esc, html, formatBytes } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { openDialog } from '../../shell/ui.js';
import { LANGS, parseTags, detectLang, displayTitle } from './model.js';
import { normalizeUrl } from './web.js';
import { mediaExt, MAX_MEDIA } from './store.js';

/** Окно с одним полем. multiline — многострочное. → Promise<string | null>. */
export function promptDialog({ title, subtitle = '', label = '', value = '', placeholder = '', ok = 'Сохранить', multiline = false, validate = () => '' }) {
  return new Promise((resolve) => {
    let result = null;
    const field = multiline
      ? `<textarea class="ad-input ad-area" rows="6" placeholder="${esc(placeholder)}">${esc(value)}</textarea>`
      : `<input class="ad-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="200" spellcheck="false">`;
    const body = html(`<div class="ad-form">${label ? `<label class="ad-label">${esc(label)}</label>` : ''}${field}<p class="ad-err" hidden></p></div>`);
    const foot = html(`<div><button type="button" class="btn btn-quiet" data-a="no">Отмена</button><button type="button" class="btn btn-primary" data-a="ok">${esc(ok)}</button></div>`);
    const dlg = openDialog({ title, subtitle, body, footer: foot, width: multiline ? 560 : 440, className: 'archive-dlg', onClose: () => resolve(result) });
    const input = body.querySelector('.ad-input');
    const err = body.querySelector('.ad-err');
    const submit = () => {
      const v = input.value.trim();
      const problem = validate(v);
      if (problem) { err.textContent = problem; err.hidden = false; input.focus(); return; }
      result = v;
      dlg.close();
    };
    foot.addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      if (b.dataset.a === 'ok') submit(); else dlg.close();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });
    input.addEventListener('input', () => { err.hidden = true; });
    setTimeout(() => { input.focus(); if (!multiline) input.select(); }, 30);
  });
}

const TABS = [
  ['link', 'link', 'Ссылка'], ['code', 'code', 'Код'], ['prompt', 'wand', 'Промпт'],
  ['quote', 'quote', 'Цитата'], ['note', 'text', 'Текст'], ['file', 'image', 'Файл'],
];
const TEXT_KINDS = ['code', 'prompt', 'quote', 'note'];

/**
 * «Добавить в архив» (без item) или «Изменить» (с item).
 * opts: { groups, groupId, item, kind, files, text, aiReady, newGroup() → Promise<группа|null> }
 * → Promise<null | { groupId, drafts, ai }> (добавление) | Promise<null | { groupId, patch }> (правка).
 */
export function itemDialog(opts) {
  const { groups, item = null, aiReady = false } = opts;
  const editing = !!item;
  let kind = editing ? (item.kind === 'article' ? 'link' : ['image', 'file'].includes(item.kind) ? 'file' : item.kind) : (opts.kind || 'link');
  let files = [...(opts.files || [])];
  const allowed = editing ? (TEXT_KINDS.includes(kind) ? TEXT_KINDS : [kind]) : TABS.map((t) => t[0]);

  return new Promise((resolve) => {
    let result = null;
    const v = (k) => esc(item ? (item[k] || '') : '');
    const tabs = TABS.filter(([k]) => allowed.includes(k)).map(([k, ic, l]) =>
      `<button type="button" class="ad-tab" data-kind="${k}" role="tab">${icon(ic)}<span>${l}</span></button>`).join('');
    const langOpts = `<option value="">Определить автоматически</option>${LANGS.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}`;
    const groupOpts = () => groups().map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('') + '<option value="__new">＋ Новая группа…</option>';

    const body = html(`<div class="ad-form">
      ${allowed.length > 1 ? `<div class="ad-tabs" role="tablist">${tabs}</div>` : ''}
      <section class="ad-pane" data-pane="link">
        <label class="ad-label">Адрес страницы</label>
        <input class="ad-input" data-f="url" type="url" placeholder="https://…" value="${v('url')}" spellcheck="false" ${editing ? '' : 'autofocus'}>
        <label class="ad-label">Название <i>необязательно — возьмётся со страницы</i></label>
        <input class="ad-input" data-f="title" type="text" maxlength="200" value="${v('title')}">
        ${editing ? '' : `<label class="ad-check"><input type="checkbox" data-f="offline" checked><span>Сохранить офлайн-копию — текст и картинки страницы, чтобы читать без интернета</span></label>`}
      </section>
      <section class="ad-pane" data-pane="code">
        <div class="ad-row">
          <div class="ad-col"><label class="ad-label">Название <i>необязательно</i></label><input class="ad-input" data-f="title" type="text" maxlength="200" value="${v('title')}"></div>
          <div class="ad-col ad-col-s"><label class="ad-label">Язык</label><select class="ad-input" data-f="lang">${langOpts}</select></div>
        </div>
        <label class="ad-label">Код</label>
        <textarea class="ad-input ad-area ad-mono" data-f="text" rows="10" spellcheck="false" placeholder="Вставьте фрагмент кода">${v('text')}</textarea>
      </section>
      <section class="ad-pane" data-pane="prompt">
        <div class="ad-row">
          <div class="ad-col"><label class="ad-label">Название <i>необязательно</i></label><input class="ad-input" data-f="title" type="text" maxlength="200" value="${v('title')}"></div>
          <div class="ad-col ad-col-s"><label class="ad-label">Для модели <i>необязательно</i></label><input class="ad-input" data-f="model" type="text" maxlength="40" placeholder="ChatGPT, Midjourney…" value="${v('model')}"></div>
        </div>
        <label class="ad-label">Промпт <i>подстановки пишите в фигурных скобках: {тема}</i></label>
        <textarea class="ad-input ad-area" data-f="text" rows="9" placeholder="Ты — опытный редактор. Сократи текст до {N} слов, сохранив смысл…">${v('text')}</textarea>
      </section>
      <section class="ad-pane" data-pane="quote">
        <label class="ad-label">Цитата</label>
        <textarea class="ad-input ad-area" data-f="text" rows="5" placeholder="Текст цитаты">${v('text')}</textarea>
        <div class="ad-row">
          <div class="ad-col"><label class="ad-label">Автор</label><input class="ad-input" data-f="author" type="text" maxlength="120" value="${v('author')}"></div>
          <div class="ad-col"><label class="ad-label">Источник <i>книга, фильм или ссылка</i></label><input class="ad-input" data-f="origin" type="text" maxlength="300" value="${esc(item ? (item.origin || item.url || '') : '')}"></div>
        </div>
      </section>
      <section class="ad-pane" data-pane="note">
        <label class="ad-label">Название <i>необязательно</i></label>
        <input class="ad-input" data-f="title" type="text" maxlength="200" value="${v('title')}">
        <label class="ad-label">Текст <i>поддерживается Markdown</i></label>
        <textarea class="ad-input ad-area" data-f="text" rows="10" placeholder="Мысль, конспект, инструкция…">${v('text')}</textarea>
      </section>
      <section class="ad-pane" data-pane="file">
        ${editing ? `<p class="ad-hint">${icon(item.kind === 'image' ? 'image' : 'file')}${esc(displayTitle(item))}</p>` : `
        <button type="button" class="ad-drop" data-a="pick">${icon('upload')}<b>Выберите файлы</b><span>или перетащите их сюда — картинки, скриншоты, PDF, видео, звук, документы и код</span></button>
        <div class="ad-files"></div>`}
        <label class="ad-label">Название <i>необязательно</i></label>
        <input class="ad-input" data-f="title" type="text" maxlength="200" value="${v('title')}">
        <label class="ad-label">Подпись или описание <i>необязательно</i></label>
        <textarea class="ad-input ad-area" data-f="caption" rows="3" placeholder="Что на картинке, чем полезен референс">${editing && item.kind === 'image' ? v('text') : ''}</textarea>
      </section>
      <div class="ad-row ad-common">
        <div class="ad-col"><label class="ad-label">Группа</label><select class="ad-input" data-f="group">${groupOpts()}</select></div>
        <div class="ad-col"><label class="ad-label">Теги <i>через запятую</i></label><input class="ad-input" data-f="tags" type="text" maxlength="300" placeholder="rust, async, референс" value="${esc(item ? (item.tags || []).join(', ') : '')}"></div>
      </div>
      <p class="ad-err" hidden></p>
      <input type="file" multiple hidden data-f="picker">
    </div>`);

    const foot = html(`<div>
      ${editing ? '<span class="ad-foot-note"></span>' : aiReady
        ? '<label class="ad-check ad-foot-check"><input type="checkbox" data-f="ai" checked><span>Выжимка и теги от модели</span></label>'
        : '<span class="ad-foot-note">Без модели выжимка и теги составятся по тексту</span>'}
      <button type="button" class="btn btn-quiet" data-a="cancel">Отмена</button>
      <button type="button" class="btn btn-primary" data-a="save">${editing ? 'Сохранить' : `${icon('plus')}Добавить`}</button>
    </div>`);

    const dlg = openDialog({
      title: editing ? 'Изменить элемент' : 'Добавить в архив',
      subtitle: editing ? '' : 'Ссылки, статьи, код, промпты, картинки и цитаты — всё хранится на этом компьютере',
      body, footer: foot, width: 660, className: 'archive-dlg', onClose: () => resolve(result),
    });

    const pane = () => body.querySelector(`[data-pane="${kind}"]`);
    const f = (name, scope = pane()) => scope && scope.querySelector(`[data-f="${name}"]`);
    const err = body.querySelector('.ad-err');
    const groupSel = body.querySelector('[data-f="group"]');
    let lastGroup = opts.groupId || (groups()[0] && groups()[0].id) || '';
    groupSel.value = lastGroup;
    if (editing && item.kind === 'code') f('lang', body.querySelector('[data-pane="code"]')).value = item.lang || '';

    function setKind(k) {
      // текст и название переносятся между вкладками текстовых видов
      const prev = pane();
      const carry = prev ? { text: (f('text', prev) || {}).value, title: (f('title', prev) || {}).value } : {};
      kind = k;
      for (const p of body.querySelectorAll('.ad-pane')) p.hidden = p.dataset.pane !== k;
      for (const t of body.querySelectorAll('.ad-tab')) t.setAttribute('aria-selected', String(t.dataset.kind === k));
      const now = pane();
      if (carry.text && f('text', now) && !f('text', now).value) f('text', now).value = carry.text;
      if (carry.title && f('title', now) && !f('title', now).value) f('title', now).value = carry.title;
      err.hidden = true;
      const first = now.querySelector('input:not([type=checkbox]), textarea');
      if (first && !(k === 'file' && !editing)) setTimeout(() => first.focus(), 20);
    }

    function renderFiles() {
      const box = body.querySelector('.ad-files');
      if (!box) return;
      box.innerHTML = files.map((file, i) => `<div class="ad-file">${icon(/^image\//.test(file.type) ? 'image' : 'file')}<span class="ad-file-name">${esc(file.name)}</span>` +
        `<span class="ad-file-size">${formatBytes(file.size)}</span><button type="button" class="icon-btn" data-a="unfile" data-i="${i}" aria-label="Убрать">${icon('x')}</button></div>`).join('');
    }
    function addFiles(list) {
      for (const file of list) if (!files.some((x) => x.name === file.name && x.size === file.size)) files.push(file);
      files = files.slice(0, 20);
      renderFiles();
      err.hidden = true;
    }

    // начальное содержимое (вставка из буфера, текст из ИИ-панели)
    if (opts.text && !editing) {
      const t = String(opts.text);
      if (kind === 'link') f('url').value = t;
      else if (f('text')) f('text').value = t;
    }
    setKind(kind);
    renderFiles();

    body.addEventListener('click', (e) => {
      const tab = e.target.closest('.ad-tab');
      if (tab) { setKind(tab.dataset.kind); return; }
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'pick') body.querySelector('[data-f="picker"]').click();
      else if (a.dataset.a === 'unfile') { files.splice(Number(a.dataset.i), 1); renderFiles(); }
    });
    const picker = body.querySelector('[data-f="picker"]');
    picker.addEventListener('change', () => { addFiles([...picker.files]); picker.value = ''; });
    // файлы, брошенные на окно, — во вкладку «Файл» (ИИ-панель их не перехватывает)
    const drop = body.querySelector('.ad-drop');
    if (!editing) {
      body.setAttribute('data-dropzone', '');
      const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
      body.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); if (drop) drop.classList.add('over'); });
      body.addEventListener('dragleave', (e) => { if (drop && !body.contains(e.relatedTarget)) drop.classList.remove('over'); });
      body.addEventListener('drop', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        if (drop) drop.classList.remove('over');
        if (kind !== 'file' && allowed.includes('file')) setKind('file');
        addFiles([...e.dataTransfer.files]);
      });
    }
    groupSel.addEventListener('change', async () => {
      if (groupSel.value !== '__new') { lastGroup = groupSel.value; return; }
      const g = await opts.newGroup();
      groupSel.innerHTML = groupOpts();
      groupSel.value = g ? g.id : lastGroup;
      if (g) lastGroup = g.id;
    });
    body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
      else if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); save(); }
    });
    foot.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'save') save(); else dlg.close();
    });

    function fail(text, el) {
      err.textContent = text;
      err.hidden = false;
      if (el) el.focus();
    }

    function save() {
      const groupId = groupSel.value && groupSel.value !== '__new' ? groupSel.value : lastGroup;
      if (!groupId) return fail('Сначала создайте группу — выберите «＋ Новая группа…»', groupSel);
      const tags = parseTags(body.querySelector('[data-f="tags"]').value);
      const title = (f('title') ? f('title').value : '').trim();
      const draft = { kind, title, tags };
      if (kind === 'link') {
        const url = normalizeUrl(f('url').value);
        if (!url) return fail('Введите адрес страницы, например https://habr.com/…', f('url'));
        draft.url = url;
        draft.offline = editing ? undefined : f('offline').checked;
      } else if (kind === 'file') {
        if (!editing) {
          if (!files.length) return fail('Выберите хотя бы один файл');
          const big = files.find((x) => x.size > MAX_MEDIA && mediaExt(x));
          if (big) return fail(`«${big.name}» больше 64 МБ — такие файлы лучше хранить в Проводнике`);
        }
        draft.caption = f('caption').value.trim();
      } else {
        const text = f('text').value.replace(/\s+$/, '');
        if (!text.trim()) return fail(kind === 'code' ? 'Вставьте код' : kind === 'quote' ? 'Введите текст цитаты' : 'Введите текст', f('text'));
        draft.text = text;
        if (kind === 'code') draft.lang = f('lang').value || detectLang(text);
        if (kind === 'prompt') draft.model = f('model').value.trim();
        if (kind === 'quote') {
          draft.author = f('author').value.trim();
          const origin = f('origin').value.trim();
          const url = /^(https?:\/\/|www\.)/i.test(origin) ? normalizeUrl(origin) : '';
          draft.url = url;
          draft.origin = url ? '' : origin;
        }
      }
      if (editing) {
        const patch = { kind: item.kind === 'article' || item.kind === 'link' || item.kind === 'image' || item.kind === 'file' ? item.kind : kind, tags, title };
        if (title !== (item.title || '')) patch.titleBy = title ? 'user' : '';
        for (const k of ['url', 'text', 'lang', 'model', 'author', 'origin']) if (k in draft) patch[k] = draft[k];
        if (kind === 'file' && item.kind === 'image') patch.text = draft.caption;
        result = { groupId, patch };
      } else {
        const ai = aiReady && !!(foot.querySelector('[data-f="ai"]') || {}).checked;
        const drafts = kind === 'file' ? files.map((file) => ({ kind: 'file', file, title: files.length === 1 ? title : '', caption: draft.caption, tags })) : [draft];
        result = { groupId, drafts, ai };
      }
      dlg.close();
    }
  });
}
