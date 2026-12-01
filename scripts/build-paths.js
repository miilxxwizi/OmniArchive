// Общие пути сборки OmniArchive. Всё тяжёлое (сборка Rust, файлы распознавания речи) лежит вне
// папки проекта: на Windows — %LOCALAPPDATA%\OmniArchive-build (проект хранится в OneDrive и не
// должен синхронизировать гигабайты), на Linux — ~/.cache/omniarchive-build.
'use strict';

const os = require('os');
const path = require('path');

function buildRoot() {
  if (process.env.OMNI_BUILD_DIR) return process.env.OMNI_BUILD_DIR;
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || os.homedir(), 'OmniArchive-build');
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'omniarchive-build');
}

/** Платформа сборки: 'windows-x64' или 'linux-x64'. */
function platformId() {
  if (process.arch !== 'x64') throw new Error(`OmniArchive собирается только для x64 (сейчас ${process.arch})`);
  if (process.platform === 'win32') return 'windows-x64';
  if (process.platform === 'linux') return 'linux-x64';
  throw new Error(`сборка для ${process.platform} не поддерживается`);
}

module.exports = {
  buildRoot,
  platformId,
  cargoTarget: () => path.join(buildRoot(), 'target'),
  sttDir: () => process.env.OMNI_STT_DIR || path.join(buildRoot(), 'stt', platformId()),
};
