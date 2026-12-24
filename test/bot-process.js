// Поднимает настоящий bot.js с подменённой сетью и часами: отдаёт ему сообщения по одному
// и возвращает всё, что он отправил, вместе с итоговым хранилищем.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const point = { lat: 55, lon: 37, district: 'Тест', city: 'Тест' };

// messages — тексты или { location }; weather — тело ответа Open-Meteo, без него погоды нет;
// geocoder — тело ответа Nominatim.
export async function talkToBot(t, { user, store: extra, messages = [], now, weather, geocoder = [], schedulerTicks = 0 }) {
  const directory = await mkdtemp(join(tmpdir(), 'weatherbot-dialog-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dataFile = join(directory, 'store.json');
  await writeFile(dataFile, JSON.stringify({
    users: { 1: { tgId: '1', setup: null, introShownAt: '2026-01-01', nextScenarioId: 2, scenarios: [], ...user } },
    forecastLogs: [],
    addressLogs: [],
    ...extra,
  }));
  const preload = join(directory, 'mock.mjs');
  await writeFile(preload, `
    const RealDate = Date;
    const shift = ${now ? `RealDate.parse('${now}') - RealDate.now()` : 0};
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [RealDate.now() + shift])); }
      static now() { return RealDate.now() + shift; }
    };
    const messages = ${JSON.stringify(messages)};
    let runTick;
    globalThis.setInterval = (run) => { runTick = run; };
    globalThis.fetch = async (url, options) => {
      const ok = (data) => ({ ok: true, status: 200, json: async () => data });
      if (url.includes('nominatim')) return ok(${JSON.stringify(geocoder)});
      if (!url.includes('api.telegram.org')) return ok(${JSON.stringify(weather || { timezone: 'Europe/Moscow' })});
      if (url.endsWith('/getUpdates')) {
        const next = messages.shift();
        if (next !== undefined) {
          const content = typeof next === 'string' ? { text: next } : next;
          return ok({ ok: true, result: [{ update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, ...content } }] });
        }
        for (let i = 0; i < ${schedulerTicks}; i += 1) await runTick();
        process.send({ done: true });
        return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      }
      if (url.endsWith('/sendMessage')) process.send(JSON.parse(options.body));
      return ok({ ok: true, result: true });
    };
    await import(${JSON.stringify(new URL('../src/bot.js', import.meta.url).href)});
  `);
  const child = fork(preload, [], {
    execArgv: [],
    silent: true,
    env: { ...process.env, BOT_TOKEN: 'test-only', DATA_FILE: dataFile, DADATA_API_KEY: '' },
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  const sent = [];
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('message', (message) => (message.done ? child.kill('SIGTERM') : sent.push(message)));
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', resolve);
  });
  assert.equal(code, 0, stderr);
  const store = JSON.parse(await readFile(dataFile, 'utf8'));
  return { sent, texts: sent.map((message) => message.text), store, user: store.users[1] };
}
