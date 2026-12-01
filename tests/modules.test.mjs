// Все модули веб-части разбираются и связываются: нет синтаксических ошибок и импортов
// несуществующих имён. Модули, которым нужен браузер (document, window), падают при выполнении
// с ReferenceError — это нормально; SyntaxError означает ошибку в коде или в импортах.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.js')) files.push(p);
  }
})(join(root, 'js'));

test('модули разбираются и связываются', async () => {
  assert.ok(files.length > 50, `найдено модулей: ${files.length}`);
  const bad = [];
  for (const f of files) {
    try {
      await import(pathToFileURL(f).href);
    } catch (e) {
      if (e instanceof SyntaxError) bad.push(`${relative(root, f)}: ${e.message}`);
    }
  }
  assert.deepEqual(bad, []);
});
