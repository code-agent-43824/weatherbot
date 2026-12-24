import assert from 'node:assert/strict';
import test from 'node:test';

import { point, talkToBot } from './bot-process.js';

const limit = { timeout: 20_000 };
const commute = (extra = {}) => ({
  id: 1, mode: 'regular', stopped: false, lastSentDate: null, createdAt: '2026-01-01T00:00:00.000Z',
  settings: { home: point, office: point, time: '18:30', timezone: 'Europe/Moscow', ...extra },
});

test('in the evening every way to get a commute forecast is about tomorrow', limit, async (t) => {
  const now = '2026-12-24T18:30:00+03:00';
  const scheduled = await talkToBot(t, { now, user: { scenarios: [commute()] }, schedulerTicks: 2 });
  const asked = await talkToBot(t, { now, user: { scenarios: [commute()] }, messages: ['Прогноз'] });
  const configured = await talkToBot(t, {
    now, messages: ['08:30'], user: { setup: { mode: 'regular', step: 'time', settings: { home: point, office: point } } },
  });

  for (const { texts } of [scheduled, asked, configured]) assert.match(texts.at(-1), /Дата: 2026-12-25/);
  assert.equal(scheduled.sent.length, 1);
  assert.equal(scheduled.user.scenarios[0].lastSentDate, '2026-12-24', 'дата отправки, а не прогноза');
  assert.equal(configured.user.scenarios[0].lastSentDate, '2026-12-24');
});

test('before the evening the commute forecast is about today', limit, async (t) => {
  const { texts } = await talkToBot(t, {
    now: '2026-12-24T17:59:00+03:00', user: { scenarios: [commute()] }, messages: ['/forecast'],
  });

  assert.match(texts.at(-1), /Дата: 2026-12-24/);
});
