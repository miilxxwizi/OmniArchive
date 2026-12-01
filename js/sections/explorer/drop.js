/* OmniArchive · Проводник — файлы из перетаскивания, включая содержимое папок. */

const MAX_FILES = 1000;
// Служебные папки и файлы, которые не стоит раскладывать по разделам
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.venv', 'venv', '.idea', '.vs', '.cache']);
const SKIP_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

/** Забирает файлы из DataTransfer. Вызывать прямо в обработчике drop — после него список пуст.
 *  → Promise<{ files, folders, skipped, truncated }>. */
export function takeDropped(dt) {
  const picked = [];
  for (const it of dt && dt.items ? [...dt.items] : []) {
    if (it.kind !== 'file') continue;
    picked.push({ entry: it.webkitGetAsEntry ? it.webkitGetAsEntry() : null, file: it.getAsFile() });
  }
  if (!picked.length && dt && dt.files) for (const f of dt.files) picked.push({ entry: null, file: f });

  return (async () => {
    const res = { files: [], folders: 0, skipped: 0, truncated: false };
    for (const p of picked) {
      if (res.files.length >= MAX_FILES) { res.truncated = true; break; }
      if (p.entry && p.entry.isDirectory) { res.folders++; await walk(p.entry, res, 0); }
      else if (p.file) res.files.push(p.file);
    }
    return res;
  })();
}

async function walk(dir, res, depth) {
  if (depth > 12) return;
  const reader = dir.createReader();
  for (;;) {
    let batch;
    try { batch = await new Promise((ok, fail) => reader.readEntries(ok, fail)); } catch (e) { return; }
    if (!batch.length) return;
    for (const en of batch) {
      if (res.files.length >= MAX_FILES) { res.truncated = true; return; }
      const name = en.name.toLowerCase();
      if (en.isDirectory) {
        if (SKIP_DIRS.has(name)) res.skipped++;
        else await walk(en, res, depth + 1);
      } else if (SKIP_FILES.has(name) || name.startsWith('~$')) {
        res.skipped++;
      } else {
        try { res.files.push(await new Promise((ok, fail) => en.file(ok, fail))); } catch (e) { res.skipped++; }
      }
    }
  }
}
