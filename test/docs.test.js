import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFile(join(root, path), 'utf8');

// AGENTS.md — чужая копия и исключён по §0. WORKLOG и JOURNAL не правятся задним числом,
// поэтому имена в них вправе устареть.
async function currentDocs() {
  const docs = (await readdir(join(root, 'docs'))).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`);
  return ['README.md', 'CLAUDE.md', 'HANDOFF.md', ...docs]
    .filter((path) => !['docs/WORKLOG.md', 'docs/JOURNAL.md'].includes(path));
}

async function exampleVariables() {
  return [...(await read('.env.example')).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]);
}

test('.env.example lists exactly the variables the code reads', async () => {
  const used = new Set();
  for (const name of await readdir(join(root, 'src'))) {
    for (const match of (await read(`src/${name}`)).matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(match[1]);
  }

  assert.deepEqual((await exampleVariables()).sort(), [...used].sort());
});

test('.env.example names the same default model as the code', async () => {
  const [, model] = (await read('.env.example')).match(/^OPENROUTER_MODEL=(.+)$/m);

  assert.ok((await read('src/llm.js')).includes(`process.env.OPENROUTER_MODEL || '${model}'`), model);
});

test('credentials.md offers only variables the code reads', async () => {
  const known = await exampleVariables();
  const named = [...(await read('docs/credentials.md')).matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)].map((match) => match[0]);

  assert.ok(named.includes('BOT_TOKEN'));
  assert.deepEqual(named.filter((name) => !known.includes(name)), []);
});

test('relative links and named project files exist', async () => {
  const missing = [];
  for (const path of await currentDocs()) {
    const text = await read(path);
    for (const [, target] of text.matchAll(/\]\(([^)#\s]+)[^)]*\)/g)) {
      if (!/^https?:/.test(target) && !existsSync(join(root, dirname(path), target))) missing.push(`${path} -> ${target}`);
    }
    for (const [, target] of text.matchAll(/`((?:src|test|scripts|docs|assets)\/[\w./-]+\.\w+)`/g)) {
      if (!existsSync(join(root, target))) missing.push(`${path} -> ${target}`);
    }
  }

  assert.deepEqual(missing, []);
});
