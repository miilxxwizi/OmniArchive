/* OmniArchive · Проводник — картинки, звук, видео, PDF, шрифты, архивы и программы в окне просмотра.
 *
 * Картинку можно приближать колесом, кнопками и клавишами + − 0, перетаскивать мышью. Форматы, которых
 * браузер не знает (TIFF, HEIC, RAW), в приложении переводит в PNG сама Windows (explorer_image),
 * а запасной путь — свои разборщики: PSD и TIFF, встроенное JPEG-превью RAW-снимков. AIFF
 * переводится в WAV, MIDI показывается нотной лентой и играется простым синтезатором.
 */
import { esc, html, formatBytes, plural, clamp } from '../../core/util.js';
import { icon } from '../../core/icons.js';
import { typeLabel } from './types.js';
import { fileIcon } from './look.js';
import { briefHtml } from './details.js';
import { readAll } from './fmt-core.js';
import { openArchive } from './fmt-archives.js';
import { decodePsd, decodeTiff, largestJpeg, aiffToWav, parseMidi } from './fmt-media.js';
import { peIcon, peImports } from './fmt-bin.js';

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  ico: 'image/x-icon', svg: 'image/svg+xml', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  pdf: 'application/pdf', html: 'text/html', htm: 'text/html', txt: 'text/plain', json: 'application/json',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
};
/** Тип содержимого по имени файла ('' — неизвестен). */
export const mimeOf = (name) => MIME[String(name || '').split('.').pop().toLowerCase()] || '';

async function urlOf(src, env, type = mimeOf(src.name)) {
  return src.url || env.url(await readAll(src), type);
}

// ───────── картинка с масштабом ─────────
/** Показать картинку по адресу: по размеру окна, колесо и + − 0 — масштаб, перетаскивание — сдвиг. */
export function picture(env, url) {
  env.stage.classList.add('vw-stage-pic');
  env.stage.innerHTML = `<div class="vw-pic fit" tabindex="0"><img alt="" draggable="false" src="${esc(url)}"></div>`;
  const box = env.stage.querySelector('.vw-pic'), img = box.querySelector('img');
  let zoom = 0;                                         // 0 — «по размеру окна»
  const out = env.tool('minus', 'Мельче', () => zoomBy(1 / 1.25));
  const label = env.tool('expand', 'По размеру окна', () => { zoom = zoom ? 0 : 1; apply(); });
  const inn = env.tool('plus', 'Крупнее', () => zoomBy(1.25));
  out.querySelector('span').remove(); inn.querySelector('span').remove();
  out.setAttribute('aria-label', 'Мельче'); inn.setAttribute('aria-label', 'Крупнее');
  out.dataset.tip = 'Мельче'; out.dataset.kbd = '−'; inn.dataset.tip = 'Крупнее'; inn.dataset.kbd = '+';
  const fitScale = () => Math.min(1, box.clientWidth / (img.naturalWidth || 1), box.clientHeight / (img.naturalHeight || 1));
  function apply() {
    box.classList.toggle('fit', !zoom);
    img.style.width = zoom ? `${Math.round(img.naturalWidth * zoom)}px` : '';
    label.querySelector('span').textContent = zoom ? `${Math.round(zoom * 100)} %` : 'По размеру окна';
  }
  function zoomBy(k, cx, cy) {
    const r = box.getBoundingClientRect();
    const px = cx == null ? r.width / 2 : cx - r.left, py = cy == null ? r.height / 2 : cy - r.top;
    const before = img.getBoundingClientRect();
    const fx = (r.left + px - before.left) / (before.width || 1), fy = (r.top + py - before.top) / (before.height || 1);
    zoom = clamp((zoom || fitScale()) * k, 0.05, 16);
    apply();
    const after = img.getBoundingClientRect();
    box.scrollLeft += after.left + fx * after.width - (r.left + px);
    box.scrollTop += after.top + fy * after.height - (r.top + py);
  }
  box.addEventListener('wheel', (ev) => { ev.preventDefault(); zoomBy(ev.deltaY < 0 ? 1.15 : 1 / 1.15, ev.clientX, ev.clientY); }, { passive: false });
  box.addEventListener('dblclick', (ev) => { if (zoom) { zoom = 0; apply(); } else zoomBy(1 / fitScale(), ev.clientX, ev.clientY); });
  let drag = null;
  box.addEventListener('pointerdown', (ev) => { if (!zoom || ev.button !== 0) return; drag = { x: ev.clientX, y: ev.clientY, l: box.scrollLeft, t: box.scrollTop }; box.setPointerCapture(ev.pointerId); box.classList.add('grab'); });
  box.addEventListener('pointermove', (ev) => { if (!drag) return; box.scrollLeft = drag.l - (ev.clientX - drag.x); box.scrollTop = drag.t - (ev.clientY - drag.y); });
  const end = () => { drag = null; box.classList.remove('grab'); };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
  const keys = (ev) => {
    if (!env.alive() || (ev.target.closest && ev.target.closest('input, textarea'))) return;
    if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomBy(1.25); }
    else if (ev.key === '-' || ev.key === '_') { ev.preventDefault(); zoomBy(1 / 1.25); }
    else if (ev.key === '0') { ev.preventDefault(); zoom = 0; apply(); }
  };
  document.addEventListener('keydown', keys);
  env.later(() => document.removeEventListener('keydown', keys));
  return new Promise((ok, fail) => {
    const done = () => { env.sub(`${img.naturalWidth.toLocaleString('ru-RU')} × ${img.naturalHeight.toLocaleString('ru-RU')} пикс.`); box.focus({ preventScroll: true }); ok(); };
    if (img.complete && img.naturalWidth) done();
    else { img.onload = done; img.onerror = () => fail(new Error('картинка не открылась — файл повреждён или формат не поддерживается')); }
  });
}

/** Пиксели (rgba) → PNG → картинка с масштабом. */
async function pixels(env, { width, height, rgba }) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  c.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0);
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  if (!blob) throw new Error('не удалось нарисовать картинку');
  return picture(env, env.url(blob));
}

/** Картинку переводит в PNG сама Windows (WIC) — TIFF, HEIC, RAW, JPEG XR…; на Linux такой команды
 *  нет (null) — тогда в дело идут свои разборщики. */
async function nativePng(env) {
  const desk = env.ctx && env.ctx.desktop;
  if (!env.entry || !desk) return null;
  try {
    const r = await desk.invoke('explorer_image', { id: env.entry.id, max: 6000 });
    const buf = r instanceof ArrayBuffer ? r : new Uint8Array(r).buffer;
    return buf.byteLength ? env.url(new Uint8Array(buf), 'image/png') : null;
  } catch (e) { return null; }
}

async function viewImage(src, env) { await picture(env, await urlOf(src, env)); }

async function viewPsd(src, env) {
  const img = decodePsd(await readAll(src));
  if (!img) throw new Error('в этом PSD нет сведённого изображения — сохраните его с «Максимальной совместимостью»');
  if (img.original.width !== img.width) env.note(`Показано уменьшенным: ${img.original.width} × ${img.original.height} пикс.`);
  await pixels(env, img);
}

async function viewTiff(src, env) {
  const url = await nativePng(env);
  if (url) { await picture(env, url); return; }
  await pixels(env, await decodeTiff(await readAll(src)));
}

async function viewRaw(src, env) {
  const url = await nativePng(env);
  if (url) { await picture(env, url); return; }
  const jpg = largestJpeg(await readAll(src));
  if (!jpg) throw new Error('в снимке нет встроенного превью — откройте его в программе для RAW');
  env.note('Показано превью, которое камера сохранила внутри снимка');
  await picture(env, env.url(jpg, 'image/jpeg'));
}

async function viewHeic(src, env) {
  const url = await nativePng(env);
  if (url) { await picture(env, url); return; }
  throw new Error(/windows/i.test(navigator.userAgent)
    ? 'Windows не смогла открыть HEIC — установите «Расширения для изображений HEIF» из Microsoft Store'
    : 'фото HEIC здесь не показывается — откройте его в программе для фотографий');
}

// ───────── видео и звук ─────────
function mediaFail(env, src, el, what) {
  el.addEventListener('error', () => {
    if (!env.alive()) return;
    env.stage.innerHTML = `<div class="vw-info-card">${fileIcon({ name: src.name, cat: src.cat }, 'lg')}<h3>${esc(src.name)}</h3>` +
      `<p class="vw-reason">Этот формат ${what} не воспроизводится в приложении (${esc(typeLabel(src.name))}). Откройте файл в программе — кнопка внизу.</p></div>`;
  }, { once: true });
}

async function viewVideo(src, env) {
  env.stage.classList.add('vw-stage-pic');
  env.stage.innerHTML = `<video class="vw-video" controls autoplay preload="metadata" src="${esc(await urlOf(src, env))}"></video>`;
  const v = env.stage.querySelector('video');
  mediaFail(env, src, v, 'видео');
  v.addEventListener('loadedmetadata', () => {
    const d = Math.round(v.duration || 0);
    env.sub(`${v.videoWidth} × ${v.videoHeight}${d ? ` · ${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}` : ''}`);
  });
  env.later(() => { v.pause(); v.removeAttribute('src'); v.load(); });
}

async function audioCard(src, env, url) {
  env.stage.innerHTML = `<div class="vw-audio">${fileIcon({ name: src.name, cat: 'audio' }, 'lg')}
    <div class="vw-audio-meta"><h3>${esc(src.name)}</h3><p class="vw-dim vw-audio-lead">${esc(typeLabel(src.name))}</p></div>
    <audio controls autoplay preload="metadata" src="${esc(url)}"></audio></div>`;
  const a = env.stage.querySelector('audio');
  mediaFail(env, src, a, 'звука');
  env.later(() => { a.pause(); a.removeAttribute('src'); a.load(); });
  env.brief().then((b) => { const lead = env.stage.querySelector('.vw-audio-lead'); if (lead && env.alive()) lead.textContent = b.lead; }).catch(() => {});
}

async function viewAudio(src, env) { await audioCard(src, env, await urlOf(src, env)); }

async function viewAiff(src, env) {
  const r = aiffToWav(await readAll(src));
  if (!r) throw new Error('этот вариант AIFF (сжатый) не воспроизводится в приложении');
  await audioCard(src, env, env.url(r.wav, 'audio/wav'));
  env.sub(`${r.channels === 1 ? 'моно' : 'стерео'} · ${r.rate} Гц · ${r.bits} бит`);
}

// ───────── MIDI ─────────
async function viewMidi(src, env) {
  const m = parseMidi(await readAll(src, 16 << 20));
  if (!m || !m.notes.length) throw new Error('в файле MIDI нет нот');
  const lo = Math.min(...m.notes.map((n) => n.note)), hi = Math.max(...m.notes.map((n) => n.note));
  env.stage.innerHTML = `<div class="vw-midi"><canvas class="vw-roll"></canvas>
    <p class="vw-dim">${m.instruments.length ? esc(m.instruments.join(', ')) : 'Инструменты не указаны'}${m.tracks.length ? ` · дорожки: ${esc(m.tracks.slice(0, 6).join(', '))}` : ''}</p></div>`;
  const canvas = env.stage.querySelector('canvas');
  const draw = (pos = -1) => {
    const w = canvas.clientWidth || 800, h = canvas.clientHeight || 300, d = window.devicePixelRatio || 1;
    canvas.width = w * d; canvas.height = h * d;
    const g = canvas.getContext('2d');
    g.scale(d, d);
    const css = getComputedStyle(canvas);
    g.fillStyle = css.getPropertyValue('--roll-note').trim() || '#a0a0a0';
    const span = Math.max(1, hi - lo + 1), rowH = h / span;
    for (const n of m.notes) {
      g.globalAlpha = 0.35 + (n.vel / 127) * 0.65;
      g.fillRect((n.t / m.duration) * w, h - (n.note - lo + 1) * rowH, Math.max(1.5, (n.d / m.duration) * w), Math.max(1.5, rowH - 0.5));
    }
    if (pos >= 0) { g.globalAlpha = 1; g.fillStyle = css.getPropertyValue('--roll-head').trim() || '#ececec'; g.fillRect((pos / m.duration) * w, 0, 1.5, h); }
  };
  requestAnimationFrame(() => draw());
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);
  env.later(() => ro.disconnect());
  const t = Math.round(m.duration);
  env.sub(`${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} · ${m.notes.length.toLocaleString('ru-RU')} ${plural(m.notes.length, 'нота', 'ноты', 'нот')}`);

  let ac = null, timer = 0;
  const stop = () => { clearInterval(timer); if (ac) { ac.close().catch(() => {}); ac = null; } btn.querySelector('span').textContent = 'Играть'; draw(); };
  const btn = env.tool('play', 'Играть', () => {
    if (ac) { stop(); return; }
    ac = new AudioContext();
    const master = ac.createGain();
    master.gain.value = 0.25;
    master.connect(ac.destination);
    const noise = ac.createBuffer(1, ac.sampleRate * 0.2, ac.sampleRate);
    const ch = noise.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const t0 = ac.currentTime + 0.1;
    let next = 0;
    const schedule = () => {
      if (!ac) return;
      const until = ac.currentTime - t0 + 1.5;
      for (; next < m.notes.length && m.notes[next].t < until; next++) {
        const n = m.notes[next], at = t0 + n.t, vol = (n.vel / 127) * 0.6;
        const env2 = ac.createGain();
        env2.connect(master);
        if (n.ch === 9) {                                  // ударные — короткий шум
          const s = ac.createBufferSource();
          s.buffer = noise;
          s.connect(env2);
          env2.gain.setValueAtTime(vol, at);
          env2.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
          s.start(at); s.stop(at + 0.15);
        } else {
          const o = ac.createOscillator();
          o.type = 'triangle';
          o.frequency.value = 440 * 2 ** ((n.note - 69) / 12);
          o.connect(env2);
          env2.gain.setValueAtTime(0, at);
          env2.gain.linearRampToValueAtTime(vol, at + 0.01);
          env2.gain.setTargetAtTime(vol * 0.5, at + 0.02, 0.15);
          env2.gain.setTargetAtTime(0, at + n.d, 0.05);
          o.start(at); o.stop(at + n.d + 0.3);
        }
      }
      const pos = ac.currentTime - t0;
      draw(pos);
      if (pos > m.duration + 0.5) stop();
    };
    schedule();
    timer = setInterval(schedule, 120);
    btn.querySelector('span').textContent = 'Стоп';
  }, { primary: true });
  env.later(stop);
}

// ───────── PDF ─────────
async function viewPdf(src, env) {
  env.stage.classList.add('vw-stage-frame');
  env.stage.innerHTML = `<iframe class="vw-frame vw-pdf" title="${esc(src.name)}" src="${esc(await urlOf(src, env, 'application/pdf'))}"></iframe>`;
}

// ───────── шрифт ─────────
const SAMPLE = 'Съешь же ещё этих мягких французских булок, да выпей чаю. The quick brown fox jumps over the lazy dog.';
async function viewFont(src, env) {
  const bytes = await readAll(src, 64 << 20);
  const family = `omni-font-${Date.now().toString(36)}`;
  const face = new FontFace(family, bytes.slice().buffer);
  await face.load();
  document.fonts.add(face);
  env.later(() => document.fonts.delete(face));
  env.stage.innerHTML = `<div class="vw-font">
    <div class="vw-font-big" style="font-family:'${family}'">Аа Бб Яя Aa Gg</div>
    <label class="vw-font-try"><span>Свой текст</span><input type="text" spellcheck="false" value="${esc(SAMPLE)}"></label>
    <div class="vw-font-rows">${[13, 16, 20, 28, 40, 56].map((s) => `<div class="vw-font-row"><span class="vw-dim">${s}</span><p style="font-family:'${family}';font-size:${s}px">${esc(SAMPLE)}</p></div>`).join('')}</div>
    <div class="vw-font-chars" style="font-family:'${family}'">АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ<br>абвгдеёжзийклмнопрстуфхцчшщъыьэюя<br>ABCDEFGHIJKLMNOPQRSTUVWXYZ<br>abcdefghijklmnopqrstuvwxyz<br>0123456789 .,:;!?«»—()[]{}@#$%&amp;*+=/</div>
  </div>`;
  const input = env.stage.querySelector('input');
  input.addEventListener('input', () => { for (const p of env.stage.querySelectorAll('.vw-font-row p')) p.textContent = input.value || SAMPLE; });
  env.brief().then((b) => { if (env.alive() && b.lead) env.sub(b.lead.replace(/\.$/, '')); }).catch(() => {});
}

// ───────── архивы ─────────
function tree(entries) {
  const dirs = new Map([['', { dirs: new Set(), files: [] }]]);
  const parent = (p) => { const s = p.slice(0, -1); const i = s.lastIndexOf('/'); return i >= 0 ? s.slice(0, i + 1) : ''; };
  const ensure = (p) => {
    if (!dirs.has(p)) { dirs.set(p, { dirs: new Set(), files: [] }); const up = parent(p); ensure(up).dirs.add(p); }
    return dirs.get(p);
  };
  for (const e of entries) {
    const name = String(e.name).replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
    if (!name || name.split('/').includes('..')) continue;
    if (e.dir) { ensure(name.endsWith('/') ? name : `${name}/`); continue; }
    const cut = name.lastIndexOf('/') + 1;
    ensure(name.slice(0, cut)).files.push({ ...e, base: name.slice(cut) });
  }
  return dirs;
}

async function viewArchive(src, env) {
  const memo = env.memo || {};
  const r = memo.archive || (memo.archive = await openArchive(src, src.kind));
  env.note(r.note || '');
  if (r.single) {
    env.stage.innerHTML = `<div class="vw-info-card">${fileIcon({ name: r.single.name, cat: '' }, 'lg')}<h3>${esc(r.single.name)}</h3>` +
      `<p class="vw-dim">Сжатый файл: внутри ${formatBytes(r.single.bytes.length)}</p>` +
      `<div class="vw-actions"><button type="button" class="btn btn-primary btn-sm" data-vw="open">${icon('eye')}Открыть содержимое</button></div></div>`;
    env.stage.querySelector('[data-vw="open"]').addEventListener('click', () => env.open(r.single.name, r.single.bytes));
    return;
  }
  const dirs = tree(r.entries);
  const files = r.entries.filter((e) => !e.dir);
  const total = files.reduce((a, e) => a + (e.size || 0), 0);
  env.sub(`${files.length.toLocaleString('ru-RU')} ${plural(files.length, 'файл', 'файла', 'файлов')}${total ? `, ${formatBytes(total)} после распаковки` : ''}`);
  let cwd = memo.cwd && dirs.has(memo.cwd) ? memo.cwd : '';
  const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
  const render = () => {
    memo.cwd = cwd;
    const d = dirs.get(cwd) || { dirs: new Set(), files: [] };
    const crumbs = [['', src.name], ...cwd.split('/').filter(Boolean).map((part, k, all) => [`${all.slice(0, k + 1).join('/')}/`, part])];
    const folderRows = [...d.dirs].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })).map((p) => {
      const n = p.slice(cwd.length, -1);
      const inside = dirs.get(p);
      return `<button type="button" class="vw-arc-row" data-dir="${esc(p)}"><span class="vw-arc-ic">${icon('folder')}</span><span class="vw-arc-name">${esc(n)}</span>` +
        `<span class="vw-arc-size vw-dim">${inside ? inside.files.length + inside.dirs.size : 0} ${plural(inside ? inside.files.length + inside.dirs.size : 0, 'объект', 'объекта', 'объектов')}</span><span class="vw-arc-date"></span></button>`;
    });
    const fileRows = d.files.sort((a, b) => a.base.localeCompare(b.base, 'ru', { numeric: true })).map((f, k) =>
      `<button type="button" class="vw-arc-row${f.read ? '' : ' off'}" data-file="${k}"${f.read ? '' : ' aria-disabled="true"'}><span class="vw-arc-ic">${fileIcon({ name: f.base, cat: '' }, 'sm')}</span>` +
      `<span class="vw-arc-name">${esc(f.base)}</span><span class="vw-arc-size">${f.size ? formatBytes(f.size) : '—'}</span>` +
      `<span class="vw-arc-date vw-dim">${f.date ? dateFmt.format(new Date(f.date)) : ''}</span></button>`);
    env.stage.innerHTML = `<div class="vw-arc"><nav class="vw-arc-path">${crumbs.map(([p, n], k) => `${k ? `<span class="vw-dim">${icon('right')}</span>` : ''}<button type="button" class="vw-crumb" data-dir="${esc(p)}">${k ? '' : icon('zip')}${esc(n)}</button>`).join('')}</nav>` +
      `<div class="vw-arc-list">${folderRows.join('') + fileRows.join('') || '<p class="vw-dim vw-pad">Пусто</p>'}</div></div>`;
    env.stage.querySelector('.vw-arc-list').addEventListener('click', async (ev) => {
      const dir = ev.target.closest('[data-dir]');
      if (dir) { cwd = dir.dataset.dir; render(); return; }
      const row = ev.target.closest('[data-file]');
      if (!row) return;
      const f = d.files[Number(row.dataset.file)];
      if (!f.read) { env.toast(r.listOnly ? 'Файлы из этого архива распакует WinRAR или 7-Zip — откройте архив в программе' : 'Этот файл защищён паролем'); return; }
      row.classList.add('busy');
      try {
        const bytes = await f.read();
        if (env.alive()) env.open(f.base, bytes);
      } catch (e) {
        row.classList.remove('busy');
        env.toast(`Не удалось распаковать «${f.base}»: ${(e && e.message) || e}`);
      }
    });
    env.stage.querySelector('.vw-arc-path').addEventListener('click', (ev) => { const b = ev.target.closest('[data-dir]'); if (b) { cwd = b.dataset.dir; render(); } });
  };
  render();
}

// ───────── программы ─────────
async function viewProgram(src, env) {
  const [ico, libs, b] = await Promise.all([peIcon(src).catch(() => null), peImports(src).catch(() => []), env.brief()]);
  if (!env.alive()) return;
  const pic = ico ? `<img class="vw-app-icon" alt="" src="${env.url(ico.bytes, ico.type)}">` : fileIcon({ name: src.name, cat: 'app' }, 'lg');
  env.stage.innerHTML = `<div class="vw-info-card vw-app">${pic}<h3>${esc(src.name)}</h3>
    <section class="ex-brief" data-state="ready">${briefHtml(b)}</section>
    ${libs.length ? `<section class="vw-libs"><div class="ex-brief-label">Подключает библиотеки</div><div class="ex-chips mono">${libs.slice(0, 40).map((l) => `<span class="ex-chip">${esc(l)}</span>`).join('')}</div></section>` : ''}
    <p class="vw-reason">${icon('info')}Программа здесь не запускается — только показывается, что это за файл. Запустить её можно кнопкой «Открыть в программе».</p></div>`;
}

export const MEDIA_VIEWS = {
  image: viewImage, psd: viewPsd, tiff: viewTiff, raw: viewRaw, heic: viewHeic, video: viewVideo, audio: viewAudio,
  aiff: viewAiff, midi: viewMidi, pdf: viewPdf, font: viewFont, pe: viewProgram,
  zip: viewArchive, tar: viewArchive, gz: viewArchive, iso: viewArchive, rar: viewArchive, cab: viewArchive,
};
