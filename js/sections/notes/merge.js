/* OmniArchive · Заметки — слияние одновременных правок текста.
 *
 * Разметка текста делится на «знаки»: тег целиком, сущность (&amp;) или символ — так правки
 * не разрезают теги. Разница двух версий ищется алгоритмом Майерса. Три версии (общая основа,
 * чужая и своя) сливаются как в diff3: непересекающиеся правки применяются обе, пересекающиеся —
 * сначала чужая, затем то, что вставил свой автор. Здесь же — перенос позиции курсора через правку.
 */

const TOKEN = /<[^>]*>|&[#\w]+;|[\s\S]/gu;

/** Знаки разметки. */
export function tokens(html) {
  return String(html || '').match(TOKEN) || [];
}

/** Сколько символов текста даёт знак (как в DOM: <br> — один, другие теги — ноль). */
export function tokenText(t) {
  if (t[0] === '<') return /^<br\b/i.test(t) ? 1 : 0;
  if (t[0] === '&' && t.length > 1) return 1;
  return t.length;            // символ вне BMP занимает в DOM две единицы
}

/** Разница a → b: отрезки { a0, a1, b0, b1 } — a[a0:a1] заменить на b[b0:b1]. */
export function hunks(a, b, maxD = 1500) {
  let s = 0;
  const n0 = a.length, m0 = b.length;
  while (s < n0 && s < m0 && a[s] === b[s]) s++;
  let e = 0;
  while (e < n0 - s && e < m0 - s && a[n0 - 1 - e] === b[m0 - 1 - e]) e++;
  const A = a.slice(s, n0 - e), B = b.slice(s, m0 - e);
  if (!A.length && !B.length) return [];
  if (!A.length || !B.length) return [{ a0: s, a1: s + A.length, b0: s, b1: s + B.length }];
  const script = myers(A, B, maxD);
  if (!script) return [{ a0: s, a1: s + A.length, b0: s, b1: s + B.length }];
  // склеиваем подряд идущие вставки и удаления в отрезки
  const out = [];
  let x = 0, y = 0, cur = null;
  for (const op of script) {
    if (op === 0) {
      if (cur) { out.push(cur); cur = null; }
      x++; y++;
      continue;
    }
    if (!cur) cur = { a0: s + x, a1: s + x, b0: s + y, b1: s + y };
    if (op === -1) { x++; cur.a1 = s + x; } else { y++; cur.b1 = s + y; }
  }
  if (cur) out.push(cur);
  return out;
}

/** Кратчайший сценарий правки (0 — общий знак, -1 — удалить из a, 1 — вставить из b) или null. */
function myers(a, b, maxD) {
  const n = a.length, m = b.length, max = n + m, off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  const limit = Math.min(max, maxD);
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) x = v[off + k + 1];
      else x = v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m);
    }
  }
  return null;
}

function backtrack(trace, n, m) {
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d];
    const at = (k) => vd[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(prevK), py = px - prevK;
    while (x > px && y > py) { ops.push(0); x--; y--; }
    if (d > 0) ops.push(x === px ? 1 : -1);
    x = px; y = py;
  }
  return ops.reverse();
}

/** Применить к a отрезки разницы с b. */
function patch(base, hs, src) {
  const out = [];
  let pos = 0;
  for (const h of hs) {
    for (let i = pos; i < h.a0; i++) out.push(base[i]);
    for (let i = h.b0; i < h.b1; i++) out.push(src[i]);
    pos = h.a1;
  }
  for (let i = pos; i < base.length; i++) out.push(base[i]);
  return out;
}

/** Трёхстороннее слияние: base — общая основа, theirs — чужая версия, mine — своя. */
export function merge3(base, theirs, mine) {
  if (theirs === mine || mine === base) return theirs;
  if (theirs === base) return mine;
  const B = tokens(base), T = tokens(theirs), M = tokens(mine);
  const all = [
    ...hunks(B, T).map((h) => ({ ...h, side: 0, src: T })),
    ...hunks(B, M).map((h) => ({ ...h, side: 1, src: M })),
  ].sort((p, q) => p.a0 - q.a0 || p.side - q.side);
  const out = [];
  let pos = 0;
  for (let i = 0; i < all.length;) {
    const first = all[i++];
    const group = [first];
    let c0 = first.a0, c1 = first.a1;
    // правки другой стороны, начинающиеся внутри отрезка, — одно место конфликта;
    // вставки в одну точку тоже идут вместе (сначала чужая, затем своя)
    while (i < all.length && (all[i].a0 < c1 || (all[i].a0 === c0 && c0 === c1 && all[i].a1 === all[i].a0))) {
      group.push(all[i]);
      c1 = Math.max(c1, all[i].a1);
      i++;
    }
    for (let k = pos; k < c0; k++) out.push(B[k]);
    const region = B.slice(c0, c1);
    const shift = (h) => ({ a0: h.a0 - c0, a1: h.a1 - c0, b0: h.b0, b1: h.b1 });
    const ts = group.filter((h) => h.side === 0), ms = group.filter((h) => h.side === 1);
    const tv = patch(region, ts.map(shift), T);
    if (!ms.length) out.push(...tv);
    else if (!ts.length) out.push(...patch(region, ms.map(shift), M));
    else {
      const mv = patch(region, ms.map(shift), M);
      if (mv.join('') === tv.join('')) out.push(...tv);
      else {
        out.push(...tv);
        for (const h of ms) for (let k = h.b0; k < h.b1; k++) out.push(M[k]);
      }
    }
    pos = c1;
  }
  for (let k = pos; k < B.length; k++) out.push(B[k]);
  return out.join('');
}

// ───────── позиция курсора ─────────

/** Номер знака, перед которым стоит курсор на позиции текста offset. */
function tokenAt(toks, offset) {
  let t = 0;
  for (let i = 0; i < toks.length; i++) {
    if (t >= offset) return i;
    t += tokenText(toks[i]);
  }
  return toks.length;
}

function textAt(toks, index) {
  let t = 0;
  for (let i = 0; i < index && i < toks.length; i++) t += tokenText(toks[i]);
  return t;
}

/** Позиция текста после правки oldHtml → newHtml (курсор сдвигается вместе с текстом). */
export function mapOffset(oldHtml, newHtml, offset) {
  if (oldHtml === newHtml) return offset;
  const a = tokens(oldHtml), b = tokens(newHtml);
  let i = tokenAt(a, offset);
  let delta = 0;
  for (const h of hunks(a, b)) {
    if (h.a1 <= i && !(h.a0 === h.a1 && h.a0 === i)) { delta += (h.b1 - h.b0) - (h.a1 - h.a0); continue; }
    if (h.a0 >= i) break;
    // курсор внутри заменённого куска — ставим его в конец новой вставки
    i = h.a0;
    delta += h.b1 - h.b0;
    return textAt(b, i + delta);
  }
  return textAt(b, i + delta);
}
