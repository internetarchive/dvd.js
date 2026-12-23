// Modified by the Internet Archive, 2026-12. See README.md.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const { exports } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const modules = Object.entries(exports as Record<string, string | { default: string }>).filter(
  (entry): entry is [string, { default: string }] => typeof entry[1] === 'object' && entry[1].default.endsWith('.js'),
);

test('each layer has a subpath', () => {
  assert.deepEqual(
    modules.map(([path]) => path),
    ['.', './ifo', './nav', './vm', './disc', './sources', './player', './styles'],
  );
});

test.each(modules)('%s imports without a DOM', async (_path, target) => {
  assert.equal(typeof document, 'undefined');
  const source = resolve(root, target.default.replace('./dist/', './src/').replace(/js$/, 'ts'));
  assert.ok(existsSync(source), source);
  assert.ok(Object.keys(await import(/* @vite-ignore */ source)).length);
});
