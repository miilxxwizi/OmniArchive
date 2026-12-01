// «Что нового» (js/shell/changelog.js), CHANGELOG.md и package.json говорят об одних и тех же версиях.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RELEASES, VERSION } from '../js/shell/changelog.js';

const root = new URL('..', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8');

test('версия программы — первая в списке обновлений', () => {
  assert.equal(VERSION, JSON.parse(read('package.json')).version);
  assert.match(read('src-tauri/tauri.conf.json'), new RegExp(`"version": "${VERSION.replace(/\./g, '\.')}"`));
});

test('версии и даты совпадают с CHANGELOG.md', () => {
  const md = [...read('CHANGELOG.md').matchAll(/^## \[(\d+\.\d+\.\d+)\] — (\d{4}-\d{2}-\d{2})/gm)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(RELEASES.map((r) => `${r.version} ${r.date}`), md);
});

test('у каждого обновления есть пункты', () => {
  for (const r of RELEASES) {
    assert.ok(r.groups.length && r.groups.every((g) => g.name && g.items.length), r.version);
  }
});
