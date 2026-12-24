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

const setup = { mode: 'regular', step: 'office', settings: { home: point } };

test('reset asks first and deletes only after the confirmation', limit, async (t) => {
  const { sent, user } = await talkToBot(t, {
    user: { scenarios: [commute()], setup }, messages: ['Сброс', 'Да, удалить всё'],
  });

  assert.deepEqual(sent[0].reply_markup.keyboard, [[{ text: 'Да, удалить всё' }, { text: 'Отмена' }]]);
  assert.match(sent[1].text, /Сбросил/);
  assert.deepEqual([user.scenarios, user.setup, user.nextScenarioId], [[], null, 1]);
  assert.equal(Object.hasOwn(user, 'resetAsked'), false);
});

test('an unanswered, cancelled or outdated reset deletes nothing', limit, async (t) => {
  for (const messages of [['/reset'], ['/reset', 'Отмена'], ['/reset', '/scenarios', 'Да, удалить всё'], ['Да, удалить всё']]) {
    const { user } = await talkToBot(t, { user: { scenarios: [commute()] }, messages });

    assert.deepEqual(user.scenarios, [commute()], messages.join(' → '));
  }
  const { user, texts } = await talkToBot(t, { user: { scenarios: [commute()], setup }, messages: ['/reset', 'Отмена'] });
  assert.deepEqual(user.setup, setup);
  assert.match(texts.at(-1), /Ничего не удалил/);
});

test('a far trip gets the date of its first forecast instead of an empty one', limit, async (t) => {
  const configure = (tripDate) => talkToBot(t, {
    now: '2026-12-24T12:00:00+03:00',
    messages: ['08:30'],
    schedulerTicks: 2,
    user: { setup: { mode: 'planned', step: 'time', settings: { base: point, destination: point, tripDate } } },
  });
  const far = await configure('2027-01-01');
  const near = await configure('2026-12-31');

  assert.equal(far.sent.length, 1);
  assert.match(far.texts[0], /прогнозы начнут приходить с 2026-12-25/);
  assert.equal(far.user.scenarios[0].lastSentDate, null);
  assert.equal(near.sent.length, 2);
  assert.match(near.texts[1], /Дата поездки: 2026-12-31/);
});
