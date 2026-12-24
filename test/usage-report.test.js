import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  buildUsageReport,
  formatUsageReport,
  logCap,
  scheduledWindowMinutes,
  setupSteps,
} from '../scripts/usage-report.mjs';
import { commuteCatchUpMinutes } from '../src/schedule.js';
import { setupSteps as botSteps } from '../src/setup-steps.js';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/usage-report.mjs', import.meta.url));
const now = Date.parse('2026-12-20T12:00:00Z');

const point = { label: 'Тверь, улица Секретная, 7', district: 'Секретный район', city: 'Тверь' };
const user = (tgId, extra = {}) => ({
  tgId, setup: null, scenarios: [], nextScenarioId: 1, createdAt: '2026-06-15T10:00:00.000Z', ...extra,
});
const commute = (extra = {}) => ({
  id: 1,
  mode: 'regular',
  settings: { home: point, office: point, time: '08:30', timezone: 'Europe/Moscow' },
  stopped: false,
  lastSentDate: '2026-12-20',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});
const forecast = (tgId, createdAt, extra = {}) => ({
  tgId, scenarioId: 1, mode: 'regular', date: createdAt.slice(0, 10), createdAt, message: 'Секретный текст', ...extra,
});
const store = (users, forecastLogs = [], addressLogs = []) => ({
  users: Object.fromEntries(users.map((item) => [item.tgId, item])), forecastLogs, addressLogs,
});
const report = (...stores) => buildUsageReport(stores.map((item, i) => ({ name: `s${i}`, store: item })), now);

test('tells first, scheduled and requested forecasts apart', () => {
  const { forecasts, retention } = report(store([user('1', { scenarios: [commute()], nextScenarioId: 2 })], [
    forecast('1', '2026-12-01T10:00:20.000Z'),
    forecast('1', '2026-12-02T05:30:20.000Z'), // 08:30 в Москве
    forecast('1', '2026-12-02T06:10:00.000Z'), // второй в окне — уже запрос
    forecast('1', '2026-12-02T17:00:00.000Z'),
  ]));
  assert.deepEqual(forecasts.kinds, { first: 1, scheduled: 1, manual: 2 });
  assert.equal(forecasts.manualUsers, 1);
  assert.equal(retention['2–7 дней'], 1);
});

test('does not attribute a forecast to a scenario created after /reset with the same number', () => {
  const { forecasts } = report(store([user('1', { scenarios: [commute()], nextScenarioId: 2 })], [
    forecast('1', '2026-11-02T05:30:20.000Z'),
  ]));
  assert.deepEqual(forecasts.kinds, { unknown: 1 });
});

test('recovers a removed scenario from a snapshot', () => {
  const log = [forecast('1', '2026-12-02T05:30:20.000Z')];
  const { forecasts, funnel } = report(
    store([user('1')], log),
    store([user('1', { scenarios: [commute()], nextScenarioId: 2 })], log),
  );
  assert.deepEqual(forecasts.kinds, { scheduled: 1 });
  assert.equal(forecasts.records, 1, 'одна запись в двух файлах считается один раз');
  assert.equal(funnel.created, 1);
  assert.equal(funnel.hasScenario, 0);
});

test('keeps a series of retried sends out of the usage numbers', () => {
  const start = Date.parse('2026-12-02T05:30:00.000Z');
  const retries = Array.from({ length: 120 }, (_, i) => forecast('1', new Date(start + i * 30_000).toISOString()));
  const { forecasts, retention } = report(store([user('1', { scenarios: [commute()], nextScenarioId: 2 })], retries));
  assert.equal(forecasts.total, 0);
  assert.equal(forecasts.records, 120);
  assert.deepEqual([forecasts.failedSeries, forecasts.failedRecords, forecasts.failedUsers], [1, 120, 1]);
  assert.equal(retention['1 день'], 0);
});

test('builds the funnel from every trace a user leaves', () => {
  const { funnel, unfinishedSetup } = report(store([
    user('1'),
    user('2', { setup: { mode: 'regular', step: 'home', settings: {} } }),
    user('3', { setup: { mode: 'regular', step: 'office', settings: { home: point } } }),
    user('4'), // только след в addressLogs: настройку сбросил
    user('5', { nextScenarioId: 2 }), // поездка прошла и удалена
    user('6', { scenarios: [commute({ stopped: true })], nextScenarioId: 2 }),
    user('7', { scenarios: [commute()], nextScenarioId: 2 }),
  ], [], [{ tgId: '4', input: 'Секретная 7', exactHouse: true, createdAt: '2026-10-01T10:00:00.000Z' }]));
  assert.deepEqual(funnel, { wrote: 7, started: 6, addressed: 5, created: 3, hasScenario: 2, hasActive: 1 });
  assert.deepEqual(unfinishedSetup, { 'адрес дома': 1, 'адрес офиса': 1 });
});

test('reports a hole between a snapshot and a truncated current log', () => {
  const start = Date.parse('2026-12-01T00:00:00.000Z');
  const full = Array.from({ length: logCap }, (_, i) => forecast('1', new Date(start + i * 600_000).toISOString()));
  const old = [forecast('1', '2026-06-20T05:30:00.000Z'), forecast('1', '2026-09-09T05:30:00.000Z')];
  const withHole = report(store([user('1')], full), store([user('1')], old));
  assert.equal(withHole.forecastCoverage.gaps.length, 1);
  assert.match(formatUsageReport(withHole), /пробел в истории: 2026-09-09 … 2026-12-01/);
  const overlapping = report(store([user('1')], full), store([user('1')], [...old, full[3]]));
  assert.equal(overlapping.forecastCoverage.gaps.length, 0);
});

test('counts active scenarios that stopped being marked as sent', () => {
  const { scenarios } = report(store([
    user('1', { scenarios: [commute(), commute({ id: 2, lastSentDate: '2026-12-01' })], nextScenarioId: 3 }),
  ]));
  assert.equal(scenarios.stale, 1);
});

test('days without rides do not make a scenario stale', () => {
  const sent = (lastSentDate, days) => commute({ lastSentDate, settings: { ...commute().settings, days } });
  const stale = (...scenarios) => report(store([user('1', { scenarios, nextScenarioId: 9 })])).scenarios.stale;

  assert.equal(stale(sent('2026-12-16', [1, 2, 3, 4, 5]), sent('2026-12-12', [3])), 0);
  assert.equal(stale(sent('2026-12-14', [1, 2, 3, 4, 5]), sent('2026-12-10', [3])), 2);
});

test('constants match the bot they describe', async () => {
  const bot = await readFile(new URL('../src/bot.js', import.meta.url), 'utf8');
  assert.match(bot, new RegExp(`maxForecastLogs = ${logCap};`));
  for (const step of Object.values(botSteps).flat()) assert.ok(Object.hasOwn(setupSteps, step), step);
  assert.ok(scheduledWindowMinutes >= commuteCatchUpMinutes);
});

test('reads a store directory, prints no personal data and changes nothing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = store(
    [user('987654321', { scenarios: [commute()], nextScenarioId: 2 })],
    [forecast('987654321', '2026-12-02T05:30:20.000Z')],
    [{ tgId: '987654321', input: 'Секретная 7', ...point, exactHouse: false, createdAt: '2026-12-01T09:59:00.000Z' }],
  );
  const text = JSON.stringify(data);
  await writeFile(join(dir, 'weatherbot.json'), text);
  await writeFile(join(dir, 'weatherbot.json.predeploy-abc1234-20261031T140024Z'), text);
  await writeFile(join(dir, 'weatherbot.json.tmp'), 'не JSON');
  const before = await readdir(dir);

  const { stdout } = await run(process.execPath, [script, dir]);
  assert.match(stdout, /написали боту: 1\n/);
  assert.match(stdout, /predeploy-abc1234/);
  assert.doesNotMatch(stdout, /987654321|Секретн|Тверь/);
  assert.deepEqual(await readdir(dir), before);
  assert.equal(await readFile(join(dir, 'weatherbot.json'), 'utf8'), text);
});

test('a broken file fails without quoting its contents', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'weatherbot.json');
  await writeFile(file, '{"users": Секретная 7');
  await assert.rejects(run(process.execPath, [script, file]), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /weatherbot\.json: не читается как JSON/);
    assert.doesNotMatch(error.stderr, /Секретн/);
    return true;
  });
});
