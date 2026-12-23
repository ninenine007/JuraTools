import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const at = (p) => new URL('../' + p, import.meta.url);
const html = fs.readFileSync(at('document-automation/stamp-receipt-splitter.html'), 'utf8');
const page = fs.readFileSync(at('document-automation/_build/stamp-receipt-splitter/page.js'), 'utf8');

test('the page is what its sources build', () => {
  execFileSync('python3', [at('document-automation/_build/stamp-receipt-splitter/assemble.py').pathname, '--check']);
});

test('nothing is fetched and nothing from a receipt is stored', () => {
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)[^>]+(?:src|href)="https?:/i);
  assert.doesNotMatch(page, /\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon/);
  assert.deepEqual(page.match(/localStorage\.setItem\([^;]+;/g), ['localStorage.setItem(KEY, JSON.stringify({ fmt: S.fmt }));']);
  assert.match(page, /isEvalSupported: false/);
});

test('the script parses and every id it uses is on the page', () => {
  assert.doesNotThrow(() => new vm.Script(page));
  for (const [, id] of page.matchAll(/\$\('(\w+)'\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});

test('registered on both hubs', () => {
  assert.match(fs.readFileSync(at('document-automation/index.html'), 'utf8'), /href="stamp-receipt-splitter\.html"/);
  assert.match(fs.readFileSync(at('index.html'), 'utf8'), /Stamp Receipt Splitter/);
});
