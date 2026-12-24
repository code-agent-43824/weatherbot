import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const point = { lat: 55, lon: 37, district: 'Тест', city: 'Тест' };
const ticks = 8;
// О поездке пишем за неделю и ближе, поэтому она завтра.
const tripDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

// Поднимает настоящий bot.js с частым планировщиком и подменённой сетью. Время отправки
// 00:00 у поездки уже наступило в любой момент суток, поэтому тест не зависит от часов.
async function runScheduler(t, sendStatus) {
  const directory = await mkdtemp(join(tmpdir(), 'weatherbot-delivery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dataFile = join(directory, 'store.json');
  await writeFile(dataFile, JSON.stringify({
    users: {
      1: {
        tgId: '1',
        setup: null,
        introShownAt: '2026-01-01',
        nextScenarioId: 2,
        scenarios: [{
          id: 1,
          mode: 'planned',
          stopped: false,
          lastSentDate: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          settings: { base: point, destination: point, tripDate, time: '00:00', timezone: 'Europe/Moscow' },
        }],
      },
    },
    forecastLogs: [],
    addressLogs: [],
  }), { mode: 0o644 });
  await writeFile(`${dataFile}.tmp`, 'остаток аварийной записи', { mode: 0o644 });
  const preload = join(directory, 'mock.mjs');
  await writeFile(preload, `
    const realInterval = globalThis.setInterval;
    let ticks = 0;
    globalThis.setInterval = (run) => realInterval(async () => {
      if (ticks >= ${ticks}) return;
      ticks += 1;
      await run();
      if (ticks === ${ticks}) process.send('done');
    }, 40);
    globalThis.fetch = async (url, options) => {
      const ok = (data) => ({ ok: true, status: 200, json: async () => data });
      if (!url.includes('api.telegram.org')) return ok({ timezone: 'Europe/Moscow' });
      if (url.endsWith('/getUpdates')) {
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      }
      if (url.endsWith('/sendMessage')) {
        process.send('attempt');
        if (${sendStatus} !== 200) return { ok: false, status: ${sendStatus} };
      }
      return ok({ ok: true, result: true });
    };
    await import(${JSON.stringify(new URL('../src/bot.js', import.meta.url).href)});
  `);
  const child = fork(preload, [], {
    execArgv: [],
    silent: true,
    env: {
      ...process.env, BOT_TOKEN: 'test-only', DATA_FILE: dataFile, OPENROUTER_API_KEY: '',
      OPENWEATHER_API_KEY: '', WEATHERAPI_KEY: '', TOMORROW_API_KEY: '', METEOSOURCE_API_KEY: '',
    },
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  let attempts = 0;
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('message', (message) => {
    if (message === 'attempt') attempts += 1;
    if (message === 'done') child.kill('SIGTERM');
  });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  assert.equal(code, 0, stderr);
  const store = JSON.parse(await readFile(dataFile, 'utf8'));
  const mode = (await stat(dataFile)).mode & 0o777;
  return { attempts, store, mode, scenario: store.users[1].scenarios[0] };
}

test('a chat that refuses messages is tried once a day and stays active', { timeout: 20_000 }, async (t) => {
  const { attempts, store, scenario } = await runScheduler(t, 403);

  assert.equal(attempts, 1);
  assert.match(scenario.lastSentDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(scenario.stopped, false, 'разблокировавший бота снова получит прогноз');
  assert.equal(store.forecastLogs.length, 0);
});

test('a temporary failure is retried without filling the forecast log', { timeout: 20_000 }, async (t) => {
  const { attempts, store, scenario } = await runScheduler(t, 502);

  assert.ok(attempts > 1, `попыток ${attempts}`);
  assert.equal(scenario.lastSentDate, null);
  assert.equal(store.forecastLogs.length, 0);
});

test('a delivered forecast is sent once and logged once', { timeout: 20_000 }, async (t) => {
  const { attempts, store, scenario } = await runScheduler(t, 200);

  assert.equal(attempts, 1);
  assert.match(scenario.lastSentDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(store.forecastLogs.length, 1);
  assert.match(store.forecastLogs[0].message, /Итог:/);
});

test('the store becomes readable by its owner only', { timeout: 20_000 }, async (t) => {
  const { mode } = await runScheduler(t, 200);

  assert.equal(mode, 0o600);
});
