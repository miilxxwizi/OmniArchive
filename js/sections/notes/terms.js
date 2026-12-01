/* OmniArchive · Заметки — словарь терминов.
 *
 * Термин: { id, term, meaning, aliases: [], created, updated }. Хранится документом 'terms'.
 * В тексте заметок термины помечаются пунктиром снизу через CSS Custom Highlight API — разметка
 * текста при этом не меняется, поэтому пометки не мешают набору, отмене и командной работе.
 * Поиск слов прощает русские окончания: «переменная» найдётся и в «переменной», «переменные».
 */
import { createBus } from '../../core/util.js';
import { uid } from './model.js';

export const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[\s ]+/g, ' ').trim();

const ENDINGS = ['иями', 'ями', 'ами', 'ого', 'его', 'ому', 'ему', 'ыми', 'ими', 'ией', 'иям', 'иях', 'ий', 'ый', 'ой', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ую', 'юю', 'ов', 'ев', 'ей', 'ам', 'ям', 'ах', 'ях', 'ом', 'ем', 'ию', 'ии', 'ия', 'а', 'я', 'ы', 'и', 'у', 'ю', 'е', 'о', 'ь', 'й'];
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Основа русского слова: «переменная» → «переменн», «модели» → «модел». */
export function stem(word) {
  const w = norm(word);
  if (!/[а-я]/.test(w) || w.length <= 3) return w;
  for (const e of ENDINGS) if (w.endsWith(e) && w.length - e.length >= 3) return w.slice(0, -e.length);
  return w;
}

/** Регулярное выражение для слова термина с допустимыми окончаниями. */
function wordPattern(word) {
  const w = norm(word);
  if (/[а-я]/.test(w) && w.length >= 3) {
    const s = stem(w);
    return escRe(s).replace(/е/g, '[её]') + `\\p{L}{0,${s.length >= 5 ? 4 : 3}}`;
  }
  if (/^[a-z][a-z-]*$/.test(w) && w.length > 3) return escRe(w) + "(?:s|es|'s)?";
  return escRe(w).replace(/е/g, '[её]');
}

export function termPattern(text) {
  const words = norm(text).split(/[\s-]+/).filter(Boolean);
  if (!words.length) return '';
  return words.map(wordPattern).join('[ \\t\\u00a0-]+');
}

export function createTerms(store) {
  const bus = createBus();
  let list = [];
  let matcher = null;          // { re, ids } — пересобирается при изменении словаря
  const changed = (why, id) => { matcher = null; bus.emit('change', { why, id }); };

  function readDoc() {
    const d = store.doc('terms', null);
    list = Array.isArray(d && d.list) ? d.list.filter((t) => t && t.id && t.term) : [];
  }
  const save = () => store.setDoc('terms', { list });

  function names(t) { return [t.term, ...(t.aliases || [])].map(norm).filter(Boolean); }

  const api = {
    on: (fn) => bus.on('change', fn),
    /** Перечитать словарь из хранилища (после загрузки). */
    reload() { readDoc(); changed('load'); },
    all: () => list,
    get: (id) => list.find((t) => t.id === id) || null,

    /** Термин по названию или синониму (без учёта регистра и окончаний). */
    find(text) {
      const n = norm(text).replace(/[«»"“”„.,:;!?()]/g, '').trim();
      if (!n) return null;
      const exact = list.find((t) => names(t).includes(n));
      if (exact) return exact;
      const s = n.split(' ').map(stem).join(' ');
      return list.find((t) => names(t).some((x) => x.split(' ').map(stem).join(' ') === s)) || null;
    },

    add({ term, meaning = '', aliases = [] }) {
      const now = Date.now();
      const t = { id: uid('t'), term: String(term).trim().slice(0, 120), meaning: String(meaning).trim().slice(0, 4000), aliases: cleanAliases(aliases, term), created: now, updated: now };
      list.push(t);
      save();
      changed('add', t.id);
      return t;
    },

    update(id, patch) {
      const t = api.get(id);
      if (!t) return null;
      if (patch.term != null) t.term = String(patch.term).trim().slice(0, 120) || t.term;
      if (patch.meaning != null) t.meaning = String(patch.meaning).trim().slice(0, 4000);
      if (patch.aliases != null) t.aliases = cleanAliases(patch.aliases, t.term);
      t.updated = Date.now();
      save();
      changed('update', id);
      return t;
    },

    /** Создать или обновить термин с таким названием. → { term, created } */
    upsert({ term, meaning, aliases }) {
      const old = api.find(term);
      if (old) return { term: api.update(old.id, { meaning, aliases: aliases != null ? [...(old.aliases || []), ...aliases] : undefined }), created: false };
      return { term: api.add({ term, meaning, aliases: aliases || [] }), created: true };
    },

    remove(id) {
      const i = list.findIndex((t) => t.id === id);
      if (i < 0) return null;
      const [t] = list.splice(i, 1);
      save();
      changed('remove', id);
      return t;
    },

    restore(t) {
      if (!t || api.get(t.id)) return;
      list.push(t);
      save();
      changed('add', t.id);
    },

    /** Поиск по названию, синонимам и значению. → термины, сначала совпавшие по названию. */
    search(query) {
      const q = norm(query);
      if (!q) return [...list];
      const words = q.split(' ').filter(Boolean);
      const stems = words.map(stem);
      const score = (t) => {
        const nm = names(t).join(' '), mn = norm(t.meaning);
        let s = 0;
        for (let i = 0; i < words.length; i++) {
          if (nm.includes(words[i])) s += 3;
          else if (nm.includes(stems[i])) s += 2;
          else if (mn.includes(words[i]) || mn.includes(stems[i])) s += 1;
          else return 0;
        }
        return s;
      };
      return list.map((t) => [t, score(t)]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    },

    /** Общее выражение для разметки текста: группа на каждый термин (длинные — первыми). */
    matcher() {
      if (matcher) return matcher;
      const items = [];
      for (const t of list) for (const n of names(t)) { const p = termPattern(n); if (p) items.push({ p, id: t.id, len: n.length }); }
      items.sort((a, b) => b.len - a.len);
      matcher = items.length
        ? { re: new RegExp(`(?<![\\p{L}\\d])(?:${items.map((x) => `(${x.p})`).join('|')})(?![\\p{L}\\d])`, 'giu'), ids: items.map((x) => x.id) }
        : { re: null, ids: [] };
      return matcher;
    },

    /** Вхождения терминов в простой текст: [{ start, end, id }]. */
    scan(text) {
      const { re, ids } = api.matcher();
      if (!re || !text) return [];
      const out = [];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (!m[0]) { re.lastIndex++; continue; }
        let g = 1;
        while (g < m.length && m[g] === undefined) g++;
        out.push({ start: m.index, end: m.index + m[0].length, id: ids[g - 1] });
      }
      return out;
    },
  };
  readDoc();
  return api;
}

function cleanAliases(a, term) {
  const arr = Array.isArray(a) ? a : String(a || '').split(/[,;\n]/);
  const t = norm(term);
  return [...new Set(arr.map((x) => String(x).trim()).filter((x) => x && norm(x) !== t))].slice(0, 12);
}

// ───────── пометки терминов в тексте ─────────
/** Слой пометок для редактируемых элементов: CSS.highlights('omni-term'). */
export function createTermLayer(terms) {
  const supported = !!(window.CSS && CSS.highlights && typeof window.Highlight === 'function');
  const hl = supported ? new Highlight() : null;
  if (hl) CSS.highlights.set('omni-term', hl);
  const byEl = new Map();               // элемент → [{ range, id }]

  function clear(el) {
    const old = byEl.get(el);
    if (old && hl) for (const e of old) hl.delete(e.range);
    byEl.delete(el);
  }

  /** Пересчитать пометки внутри элемента. */
  function scan(el) {
    clear(el);
    if (!el.isConnected) return;
    const nodes = [];
    let text = '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType === 3) { nodes.push({ node: n, at: text.length }); text += n.data; }
      else if (n.nodeName === 'BR') text += '\n';
    }
    if (!text.trim()) return;
    const found = terms.scan(text);
    if (!found.length) return;
    // начало вхождения — в узле, который с него начинается; конец — в узле, где оно заканчивается
    const locate = (pos, isEnd) => {
      for (const x of nodes) {
        const len = x.node.data.length;
        if (isEnd ? pos > x.at && pos <= x.at + len : pos >= x.at && pos < x.at + len) return { node: x.node, off: pos - x.at };
      }
      return null;
    };
    const list = [];
    for (const f of found) {
      const a = locate(f.start, false), b = locate(f.end, true);
      if (!a || !b) continue;
      const r = document.createRange();
      try { r.setStart(a.node, a.off); r.setEnd(b.node, b.off); } catch (e) { continue; }
      list.push({ range: r, id: f.id });
      if (hl) hl.add(r);
    }
    byEl.set(el, list);
  }

  return {
    supported,
    scan,
    clear,
    /** Пересчитать все элементы (словарь изменился). */
    rescan() {
      for (const el of [...byEl.keys()]) if (!el.isConnected) clear(el);
      return [...byEl.keys()];
    },
    /** Убрать пометки элементов, которых больше нет на странице. */
    prune() { for (const el of [...byEl.keys()]) if (!el.isConnected) clear(el); },
    /** Термин под указателем: { id, range, el } или null. */
    hit(x, y) {
      let node = null, offset = 0;
      if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(x, y);
        if (p) { node = p.offsetNode; offset = p.offset; }
      } else if (document.caretRangeFromPoint) {
        const r = document.caretRangeFromPoint(x, y);
        if (r) { node = r.startContainer; offset = r.startOffset; }
      }
      if (!node) return null;
      for (const [el, list] of byEl) {
        if (!el.contains(node)) continue;
        for (const e of list) {
          let inside = false;
          try { inside = e.range.isPointInRange(node, offset); } catch (err) { inside = false; }
          if (!inside) continue;
          for (const r of e.range.getClientRects()) {
            if (x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1) return { id: e.id, range: e.range, el };
          }
        }
      }
      return null;
    },
    /** Термин, который пересекается с выделением. */
    inRange(range) {
      for (const [el, list] of byEl) {
        if (!el.contains(range.commonAncestorContainer) && range.commonAncestorContainer !== el) continue;
        for (const e of list) {
          try {
            // начало выделения раньше конца термина, а конец — позже его начала
            if (range.compareBoundaryPoints(Range.END_TO_START, e.range) < 0 && range.compareBoundaryPoints(Range.START_TO_END, e.range) > 0) return { id: e.id, range: e.range, el };
          } catch (err) { /* разные документы */ }
        }
      }
      return null;
    },
  };
}
