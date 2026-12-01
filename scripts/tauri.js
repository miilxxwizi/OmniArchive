// Запуск Tauri CLI для OmniArchive: `node scripts/tauri.js dev|build` (npm start / npm run dist).
// 1) копирует веб-часть (index.html, css, js, data.json) в .web — её Tauri встраивает в приложение;
// 2) готовит встроенное распознавание речи (scripts/stt.js): transcribe.cpp и модели (GigaAM-v3,
//    Whisper small, Silero VAD) встраиваются в исполняемый файл, поэтому голосовой ввод работает и
//    в установленной, и в portable-версии;
// 3) держит сборку Rust вне папки проекта (scripts/build-paths.js) — там гигабайты временных файлов;
// 4) после `build` кладёт в dist/: на Windows — установщик и portable-версию .exe,
//    на Linux — пакеты .deb и .rpm и AppImage.
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { cargoTarget } = require('./build-paths');
const stt = require('./stt');

const root = path.join(__dirname, '..');
const web = path.join(root, '.web');
const target = cargoTarget();
const args = process.argv.slice(2);
const building = args[0] === 'build';

async function main() {
  fs.rmSync(web, { recursive: true, force: true });
  for (const item of ['index.html', 'css', 'js', 'data.json']) {
    fs.cpSync(path.join(root, item), path.join(web, item), { recursive: true });
  }

  const env = Object.assign({}, process.env, { CARGO_TARGET_DIR: target });
  try {
    const s = await stt.prepare();
    env.OMNI_STT_DIR = s.dir;
    env.OMNI_STT_STAMP = s.stamp;
  } catch (e) {
    // без распознавания речи можно запустить приложение для разработки, но не выпускать сборку
    if (building && !process.env.OMNI_STT_SKIP) {
      console.error(`[stt] не удалось подготовить распознавание речи: ${e.message}\n` +
        'Проверьте интернет и повторите. Собрать без него: OMNI_STT_SKIP=1 npm run dist');
      process.exit(1);
    }
    console.warn(`[stt] распознавание речи не подготовлено (${e.message}) — приложение соберётся без него`);
    env.OMNI_STT_STAMP = 'none';
  }

  const cli = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tauri.cmd' : 'tauri');
  // tauri.cmd запускается только через оболочку — передаём одной строкой (аргументы — из package.json)
  const line = [cli, ...args].map((a) => `"${String(a).replace(/"/g, '')}"`).join(' ');
  const run = spawnSync(line, { cwd: root, stdio: 'inherit', shell: true, env });
  if (run.status !== 0) process.exit(run.status || 1);
  if (building) collect();
}

/** Готовые файлы — в dist/. */
function collect() {
  const version = require(path.join(root, 'package.json')).version;
  const release = path.join(target, 'release');
  const bundle = path.join(release, 'bundle');
  const out = path.join(root, 'dist');
  fs.mkdirSync(out, { recursive: true });
  const done = [];
  // в папках bundle лежат и прошлые версии — берём файлы именно этой версии
  const v = version.replace(/\./g, '\\.');
  const find = (dir, re) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => re.test(f)).map((f) => path.join(dir, f)) : []);
  const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const copy = (from, name = path.basename(from), dir = out) => {
    const to = path.join(dir, name);
    // dist/ может быть в OneDrive: прошлую копию файла он (или антивирус) иногда держит занятой
    for (let i = 0; ; i++) {
      try {
        fs.copyFileSync(from, to);
        break;
      } catch (e) {
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code) || i >= 30) throw e;
        if (i === 0) console.log(`  ${name} занят другой программой — ждём…`);
        wait(2000);
      }
    }
    done.push(name);
    return to;
  };

  if (process.platform === 'win32') {
    const setup = find(path.join(bundle, 'nsis'), new RegExp(`_${v}_.*-setup\\.exe$`, 'i'))[0];
    if (!setup) throw new Error(`нет установщика версии ${version} в ${path.join(bundle, 'nsis')}`);
    copy(setup, `OmniArchive-Setup-${version}.exe`);
    copy(path.join(release, 'omniarchive.exe'), `OmniArchive-${version}-portable.exe`);
    // для себя — программа в корне проекта, без номера версии: её можно сразу открыть
    // (номер версии — в окне «Что нового»; в CI не нужна — там выкладываются файлы из dist/)
    if (!process.env.CI) copy(path.join(release, 'omniarchive.exe'), 'OmniArchive.exe', root);
  } else {
    for (const f of find(path.join(bundle, 'deb'), new RegExp(`_${v}_.*\\.deb$`))) copy(f);
    for (const f of find(path.join(bundle, 'rpm'), new RegExp(`-${v}-.*\\.rpm$`))) copy(f);
    for (const f of find(path.join(bundle, 'appimage'), new RegExp(`_${v}_.*\\.AppImage$`))) fs.chmodSync(copy(f), 0o755);
  }
  if (!done.length) {
    console.error('Сборка прошла, но готовых файлов не нашлось в ' + bundle);
    process.exit(1);
  }
  console.log(`\nГотово:\n${done.map((n) => (n === 'OmniArchive.exe' ? `  ${n} — в корне проекта, можно запускать` : `  dist/${n}`)).join('\n')}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
