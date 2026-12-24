import assert from 'node:assert/strict';
import test from 'node:test';

// Ключ читается при загрузке модуля, поэтому импорт — после него.
process.env.OPENROUTER_API_KEY = 'FAKE_KEY';
const { polishForecastWithLlm } = await import('../src/llm.js');

const draft = ['📍 Дом -> Офис', '🌦️ По нескольким источникам.', '✅ Итог: можно ехать.'].join('\n');

async function polishWith(t, respond) {
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  t.mock.method(globalThis, 'fetch', respond);
  return { text: await polishForecastWithLlm(draft), logged };
}

const reply = (content) => async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });

test('sends an allowed heading edit without logging anything', async (t) => {
  const edited = draft.replace('🌦️ По', '🌦️ Сводка: По');

  assert.deepEqual(await polishWith(t, reply(edited)), { text: edited, logged: [] });
});

test('a rejected edit falls back to the draft and is visible in the log without its text', async (t) => {
  const changed = draft.replace('можно ехать', 'ехать нельзя');

  assert.deepEqual(await polishWith(t, reply(changed)), { text: draft, logged: ['OpenRouter edit rejected'] });
});

test('a withdrawn model falls back to the draft', async (t) => {
  const { text, logged } = await polishWith(t, async () => ({ ok: false, status: 404 }));

  assert.equal(text, draft);
  assert.deepEqual(logged, ['OpenRouter failed: HTTP request failed']);
});
