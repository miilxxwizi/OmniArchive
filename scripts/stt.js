// Встроенное распознавание речи для сборки OmniArchive: `node scripts/stt.js`.
//
// Скачивает официальную сборку transcribe.cpp для текущей системы (Windows x64 или Linux x64,
// процессор + Vulkan) и модели: GigaAM-v3 e2e-CTC (русский, с пунктуацией), Whisper small (другие
// языки) и Silero VAD (паузы в речи). Сверяет контрольные суммы и раскладывает нужные файлы в
// папку сборки (вне OneDrive). Нативная часть встраивает их в исполняемый файл
// (src-tauri/build.rs → main.rs → stt.rs), поэтому и установщик, и portable-версия распознают речь
// без интернета и без дополнительных файлов. scripts/tauri.js вызывает подготовку сам перед
// каждой сборкой.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { buildRoot, platformId, sttDir } = require('./build-paths');

/** transcribe.cpp — C-API этой версии описан в src-tauri/src/stt_engine.rs. */
const TRANSCRIBE = '0.5.1';
const RELEASE = `https://github.com/handy-computer/transcribe.cpp/releases/download/v${TRANSCRIBE}`;
const hf = (repo, file) => `https://huggingface.co/${repo}/resolve/main/${file}`;

/**
 * Модели. GigaAM-v3 e2e-CTC: на FLEURS ru 5,5 % ошибок (Whisper small заметно хуже), на видеокарте
 * 11 с речи распознаёт за ~0,1 с, на процессоре — за ~0,8 с. Whisper small — для английского и
 * режима «определять по речи». Silero VAD — где речь, а где паузы (текст по фразам).
 */
const MODELS = [
  {
    name: 'gigaam-v3-e2e-ctc-Q8_0.gguf', size: 272151136,
    sha256: '9ccce4750dc813a493d96ca15ee251712bedec15ac9a02fa3d2bd732f08ae5eb',
    url: hf('handy-computer/gigaam-v3-e2e-ctc-gguf', 'gigaam-v3-e2e-ctc-Q8_0.gguf'),
  },
  {
    // GGUF, а не .bin whisper.cpp: отображается в память (загрузка ~0,2 с вместо 4 с) и на
    // процессоре распознаёт быстрее
    name: 'whisper-small-Q5_K_M.gguf', size: 193749056,
    sha256: '326cd00c3e7217c751667c7c1600eaf7e0de174e186ca2c16b4bf590251c3c3b',
    url: hf('handy-computer/whisper-small-gguf', 'whisper-small-Q5_K_M.gguf'),
  },
  {
    name: 'silero-vad-v6.2-F32.gguf', size: 1241056,
    sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
    url: hf('handy-computer/silero-vad-v6.2-gguf', 'silero-vad-v6.2-F32.gguf'),
  },
];

const PLATFORMS = {
  'windows-x64': {
    archive: {
      name: `transcribe-native-${TRANSCRIBE}-windows-x86_64-cpu-vulkan.tar.gz`, size: 17824610,
      sha256: '166c38a7f65bed1ee2d6e7b688e7e99da3092469e185ecb1edd618231164bf86',
    },
    lib: 'transcribe.dll',
    keep: (name) => /^(transcribe|ggml|ggml-base|ggml-vulkan|ggml-cpu-[\w-]+)\.dll$/i.test(name),
    runtime: true,
  },
  'linux-x64': {
    archive: {
      name: `transcribe-native-${TRANSCRIBE}-linux-x86_64-cpu-vulkan.tar.gz`, size: 22357942,
      sha256: 'c1c79293b3b2cbd216e9b1d12947cc6db6caeaabf7b119d7b5209fdca2fad6da',
    },
    lib: 'libtranscribe.so',
    keep: (name) => /^lib(transcribe|ggml|ggml-base|ggml-vulkan|ggml-cpu-[\w-]+)\.so$/.test(name),
    runtime: false,
  },
};

/** Лицензии библиотек из архива — рядом с ними (MIT требует сохранять уведомление). */
const LICENSES = {
  'licenses/LICENSE': 'LICENSE-transcribe.cpp.txt',
  'licenses/ggml/LICENSE': 'LICENSE-ggml.txt',
  'licenses/src/third_party/miniz/LICENSE': 'LICENSE-miniz.txt',
  'licenses/src/third_party/silero_vad/LICENSE': 'LICENSE-silero-vad.txt',
};

/** Библиотеки среды Visual C++, которые нужны transcribe.cpp (кладём рядом — работает и без Redistributable). */
const VC_RUNTIME = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

const log = (s) => process.stdout.write(`[stt] ${s}\n`);

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function verified(file, { size, sha256: hash }) {
  try {
    return fs.statSync(file).size === size && sha256(file) === hash;
  } catch (e) {
    return false;
  }
}

/** Скачивает файл (со следованием перенаправлениям) и сверяет размер и SHA-256. */
async function fetchVerified(url, file, expect) {
  if (verified(file, expect)) return;
  log(`скачиваем ${path.basename(file)} (${(expect.size / 1048576).toFixed(1)} МБ)…`);
  const resp = await fetch(url, { headers: { 'User-Agent': 'OmniArchive-build' }, redirect: 'follow' });
  if (!resp.ok || !resp.body) throw new Error(`${url}: сервер ответил ${resp.status}`);
  const part = `${file}.part`;
  const out = fs.createWriteStream(part);
  let got = 0, shown = 0;
  for await (const chunk of resp.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    if (got - shown > 20 * 1048576) { shown = got; log(`  ${Math.floor((got / expect.size) * 100)} %`); }
  }
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
  if (!verified(part, expect)) {
    fs.rmSync(part, { force: true });
    throw new Error(`${path.basename(file)}: не совпала контрольная сумма — файл повреждён или подменён`);
  }
  fs.renameSync(part, file);
}

function extract(archive, dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // tar есть в Windows 10+ и в любом Linux. На Windows — системный: GNU tar из Git Bash принял бы
  // «C:» в пути за адрес сервера
  const sys = process.platform === 'win32' && path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const tar = sys && fs.existsSync(sys) ? sys : 'tar';
  const r = spawnSync(tar, ['-xzf', archive, '-C', dir], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`не удалось распаковать ${path.basename(archive)}`);
}

/** Все файлы папки (без символических ссылок) — путь от корня (через «/») → полный путь. */
function listFiles(dir, base = dir, out = new Map()) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(p, base, out);
    else if (e.isFile()) out.set(path.relative(base, p).split(path.sep).join('/'), p);
  }
  return out;
}

/** Папка библиотек Visual C++ для распространения: из Visual Studio, иначе — из System32. */
function vcRuntimeDir(name) {
  const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (fs.existsSync(vswhere)) {
    const r = spawnSync(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'], { encoding: 'utf8' });
    const vs = (r.stdout || '').trim().split(/\r?\n/)[0];
    const redist = vs && path.join(vs, 'VC', 'Redist', 'MSVC');
    if (redist && fs.existsSync(redist)) {
      const versions = fs.readdirSync(redist).filter((v) => /^\d+\./.test(v)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const v of versions) {
        const x64 = path.join(redist, v, 'x64');
        if (!fs.existsSync(x64)) continue;
        const sub = fs.readdirSync(x64).find((d) => /^Microsoft\.VC\d+\.CRT$/.test(d) && fs.existsSync(path.join(x64, d, name)));
        if (sub) return path.join(x64, sub);
      }
    }
  }
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  return fs.existsSync(path.join(sys, name)) ? sys : null;
}

/** Готовит файлы распознавания речи. → { dir, stamp, files } */
async function prepare() {
  const platform = platformId();
  const spec = PLATFORMS[platform];
  const dir = sttDir();
  const stamp = [`transcribe.cpp-${TRANSCRIBE}`, ...MODELS.map((m) => m.name.replace(/\.(gguf|bin)$/, '')), platform].join('+');
  const read = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch (e) { return ''; } };
  const files = read('files.txt').split(/\r?\n/).filter(Boolean);
  const ready = files.length > 0 && read('stamp.txt').trim() === stamp && files.every((f) => fs.existsSync(path.join(dir, f)));
  if (ready) return { dir, stamp, files };

  const cache = path.join(buildRoot(), 'downloads');
  fs.mkdirSync(cache, { recursive: true });
  const archive = path.join(cache, spec.archive.name);
  await fetchVerified(`${RELEASE}/${spec.archive.name}`, archive, spec.archive);
  for (const m of MODELS) await fetchVerified(m.url, path.join(cache, m.name), m);
  // файлы прежнего распознавания (whisper.cpp) больше не нужны
  for (const old of fs.readdirSync(cache)) {
    if (/^b\d+-whisper-bin-|^ggml-small-q5_1\.bin$/.test(old)) fs.rmSync(path.join(cache, old), { force: true });
  }

  const unpacked = path.join(cache, `transcribe-${TRANSCRIBE}-${platform}`);
  extract(archive, unpacked);
  const all = listFiles(unpacked);

  const tmp = `${dir}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const placed = [];
  const put = (from, name) => { fs.copyFileSync(from, path.join(tmp, name)); placed.push(name); };
  for (const [rel, p] of all) {
    const inner = rel.split('/').slice(1).join('/');   // без верхней папки архива
    if (!inner.includes('/') && spec.keep(inner)) put(p, inner);
    else if (LICENSES[inner]) put(p, LICENSES[inner]);
  }
  if (!placed.includes(spec.lib)) throw new Error(`в архиве transcribe.cpp нет ${spec.lib}`);
  if (spec.runtime) {
    for (const name of VC_RUNTIME) {
      const from = vcRuntimeDir(name);
      if (from) put(path.join(from, name), name);
      else log(`внимание: не найдена ${name} — распознаванию понадобится Microsoft Visual C++ Redistributable`);
    }
  }
  for (const m of MODELS) put(path.join(cache, m.name), m.name);
  placed.sort();
  fs.writeFileSync(path.join(tmp, 'files.txt'), placed.join('\n') + '\n');
  fs.writeFileSync(path.join(tmp, 'stamp.txt'), stamp + '\n');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.renameSync(tmp, dir);
  fs.rmSync(unpacked, { recursive: true, force: true });
  log(`готово: ${placed.length} файлов в ${dir}`);
  return { dir, stamp, files: placed };
}

module.exports = { prepare, TRANSCRIBE, MODELS };

if (require.main === module) {
  prepare().then(
    (r) => log(`${r.stamp}\n${r.files.map((f) => `  ${f}`).join('\n')}`),
    (e) => { console.error(`[stt] ошибка: ${e.message}`); process.exit(1); },
  );
}
