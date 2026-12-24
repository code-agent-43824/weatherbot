import assert from 'node:assert/strict';
import test from 'node:test';

import { point, talkToBot } from './bot-process.js';
import { openMeteoResponse } from './hours.js';

const limit = { timeout: 20_000 };
const rides = { outTime: '08:00', backTime: '18:00', days: [1, 2, 3, 4, 5] };
const commute = (extra = {}) => ({
  id: 1, mode: 'regular', stopped: false, lastSentDate: null, createdAt: '2026-01-01T00:00:00.000Z',
  settings: { home: point, office: point, time: '20:00', timezone: 'Europe/Moscow', ...rides, ...extra },
});
const warm = openMeteoResponse('2026-12-24', { overrides: {} });

test('an evening forecast is about tomorrow however it is asked for', limit, async (t) => {
  const now = '2026-12-24T20:00:00+03:00';
  const [scheduled, asked] = await Promise.all([
    talkToBot(t, { now, weather: warm, user: { scenarios: [commute()] }, schedulerTicks: 2 }),
    talkToBot(t, { now, weather: warm, user: { scenarios: [commute()] }, messages: ['Прогноз'] }),
  ]);

  for (const { texts } of [scheduled, asked]) {
    assert.match(texts.at(-1), /^🏍️ Можно ехать.*\nТест → Тест, завтра, пт 25 декабря\nтуда 08:00: \+15 °C, дождь 0%\nобратно 18:00:/);
  }
  assert.equal(scheduled.sent.length, 1);
  assert.equal(scheduled.user.scenarios[0].lastSentDate, '2026-12-24', 'дата отправки, а не прогноза');
  const [entry] = scheduled.store.forecastLogs;
  assert.deepEqual([entry.date, entry.level, entry.rides.length, entry.source], ['2026-12-25', 'go', 2, 'Open-Meteo']);
});

test('during the day only the way back is left, on Friday evening the schedule is silent', limit, async (t) => {
  const [daytime, friday] = await Promise.all([
    talkToBot(t, { now: '2026-12-24T12:00:00+03:00', weather: warm, user: { scenarios: [commute()] }, messages: ['/forecast'] }),
    talkToBot(t, { now: '2026-12-25T20:00:00+03:00', weather: warm, user: { scenarios: [commute()] }, schedulerTicks: 2 }),
  ]);

  assert.match(daytime.texts.at(-1), /сегодня, чт 24 декабря\nобратно 18:00/);
  assert.doesNotMatch(daytime.texts.at(-1), /туда/);
  assert.equal(friday.sent.length, 0);
});

test('setup asks for the rides after the addresses and sends the first forecast', limit, async (t) => {
  const { texts, sent, user } = await talkToBot(t, {
    now: '2026-12-24T12:00:00+03:00',
    weather: warm,
    user: { setup: { mode: 'regular', step: 'outTime', settings: { home: point, office: point } } },
    messages: ['завтра', '09:00', '09:30', '19:00', 'пн чт', '20:00'],
  });

  assert.match(texts[0], /Не понял время/);
  assert.match(texts[1], /выезжаете обратно/);
  assert.match(texts[2], /хотя бы на час позже утреннего, в 09:00/);
  assert.match(texts[3], /В какие дни/);
  assert.deepEqual(sent[3].reply_markup.keyboard[0].map((button) => button.text), ['Будни', 'Каждый день']);
  assert.match(texts[4], /Во сколько присылать/);
  assert.match(texts[5], /Тест → Тест: пн, чт, туда 09:00, обратно 19:00 — прогноз в 20:00/);
  assert.match(texts[6], /сегодня, чт 24 декабря\nобратно 19:00/);
  assert.equal(user.setup, null);
  const { settings, lastSentDate } = user.scenarios[0];
  assert.deepEqual([settings.outTime, settings.backTime, settings.days, settings.time], ['09:00', '19:00', [1, 4], '20:00']);
  assert.equal(lastSentDate, null, 'вечером ещё придёт прогноз на завтра');
});

test('the first forecast replaces the scheduled one only about the same day', limit, async (t) => {
  const setup = { mode: 'regular', step: 'time', settings: { home: point, office: point, ...rides } };
  const start = (now, time) => talkToBot(t, { now, weather: warm, user: { setup }, messages: [time], schedulerTicks: 2 });
  const [morning, evening, late] = await Promise.all([
    start('2026-12-24T12:00:00+03:00', '11:30'),
    start('2026-12-24T17:30:00+03:00', '18:00'),
    start('2026-12-24T20:10:00+03:00', '20:00'),
  ]);

  // «Готово» и один прогноз: повторов от планировщика нет.
  for (const { sent } of [morning, evening, late]) assert.equal(sent.length, 2);
  assert.deepEqual([morning, evening, late].map(({ user }) => user.scenarios[0].lastSentDate), ['2026-12-24', null, '2026-12-24']);
});

test('moving the send time to the evening keeps the forecast for tomorrow', limit, async (t) => {
  const edit = (from, to) => talkToBot(t, {
    now: '2026-12-24T19:30:00+03:00',
    weather: warm,
    user: { scenarios: [{ ...commute({ time: from }), lastSentDate: '2026-12-24' }] },
    messages: ['/edit', 'Время прогноза', to, 'Готово'],
    schedulerTicks: 2,
  });
  const [toEvening, sameKind] = await Promise.all([edit('07:30', '19:00'), edit('19:00', '19:15')]);

  assert.match(toEvening.texts.at(-1), /завтра, пт 25 декабря/);
  assert.equal(toEvening.sent.length, 5);
  assert.equal(sameKind.sent.length, 4, 'о завтрашнем дне уже писали');
});

test('a setup left at the send time by the previous release is completed with the rides', limit, async (t) => {
  const { texts, user } = await talkToBot(t, {
    user: { setup: { mode: 'regular', step: 'time', settings: { home: point, office: point } } }, messages: ['07:30'],
  });

  assert.match(texts[0], /выезжаете из дома/);
  assert.deepEqual([user.setup.step, user.setup.settings.time], ['outTime', '07:30']);
});

test('an old scenario says its rides are assumed until /edit confirms them', limit, async (t) => {
  const { outTime, backTime, days, ...old } = commute().settings;
  const { texts, user } = await talkToBot(t, {
    now: '2026-12-24T12:00:00+03:00',
    weather: warm,
    user: { scenarios: [{ ...commute(), settings: old }] },
    messages: ['/forecast', '/edit 1', '08:00', '18:30', 'Будни', 'Готово', '/forecast'],
  });

  assert.match(texts[0], /Это предположение: вы ездите по будням, туда 08:00, обратно 18:00.*\/edit 1/);
  assert.match(texts[1], /Сейчас: 08:00\. Во сколько вы выезжаете/);
  assert.match(texts[4], /туда 08:00, обратно 18:30.*\n.*\n.*\n\nЧто изменить\?/);
  assert.doesNotMatch(texts.at(-1), /предположение/);
  assert.deepEqual(user.scenarios[0].settings, { ...old, ...rides, backTime: '18:30' });
  assert.equal(Object.hasOwn(user, 'edit'), false);
});

test('edit changes the thresholds and keeps the addresses', limit, async (t) => {
  const { texts, user } = await talkToBot(t, {
    user: { scenarios: [commute()] },
    messages: ['Изменить', 'Дождь', 'Еду в дождевике', 'Холод', '-5', '10', 'Время прогноза', '7:15', 'Готово'],
  });

  assert.match(texts[0], /Дождь: не хочу мокнуть\.\nХолод: не ехать только при риске гололёда\./);
  assert.match(texts[4], /от 3 до 25/);
  assert.match(texts[5], /Дождь: еду в дождевике\.\nХолод: не ехать ниже \+10 °C\./);
  assert.deepEqual(user.scenarios[0].settings, { ...commute().settings, raincoat: true, minTemp: 10, time: '07:15' });
});

test('an interrupted edit changes nothing and names scenarios when there are several', limit, async (t) => {
  const two = [commute(), { ...commute(), id: 2 }];
  const [interrupted, several, wrong] = await Promise.all([
    talkToBot(t, { user: { scenarios: [commute()] }, messages: ['/edit', 'Время и дни поездок', '10:00', '/scenarios', '21:00'] }),
    talkToBot(t, { user: { scenarios: two }, messages: ['/edit'] }),
    talkToBot(t, { user: { scenarios: two }, messages: ['/edit 7'] }),
  ]);

  assert.deepEqual(interrupted.user.scenarios, [commute()]);
  assert.match(interrupted.texts.at(-1), /Не понял/);
  assert.match(several.texts[0], /Какой сценарий изменить/);
  assert.match(wrong.texts[0], /Не нашёл сценарий/);
});

test('new trips are switched off, an existing one lives to its date without a verdict', limit, async (t) => {
  const trip = { ...commute(), mode: 'planned', settings: { base: point, destination: point, tripDate: '2026-12-26', time: '08:00', timezone: 'Europe/Moscow' } };
  const now = '2026-12-24T12:00:00+03:00';
  const [asked, halfway, existing] = await Promise.all([
    talkToBot(t, { messages: ['Поездка', '/planned'] }),
    talkToBot(t, { user: { setup: { mode: 'planned', step: 'destination', settings: { base: point } } }, messages: ['Казань'] }),
    talkToBot(t, { now, weather: warm, user: { scenarios: [trip] }, messages: ['/edit 1'], schedulerTicks: 2 }),
  ]);

  for (const text of [...asked.texts, ...halfway.texts]) assert.match(text, /временно отключены/);
  assert.deepEqual([asked.user.setup, halfway.user.setup], [null, null]);
  assert.match(existing.texts[0], /доживёт до своей даты/);
  assert.match(existing.texts[1], /^🗺️ Тест → Тест, сб 26 декабря\n[^]*середина пути: \+15 °C, дождь 0%/);
  assert.equal(existing.sent.length, 2);
});

const setup = { mode: 'regular', step: 'office', settings: { home: point } };

test('reset asks first and deletes only after the confirmation', limit, async (t) => {
  const { sent, user } = await talkToBot(t, {
    user: { scenarios: [commute()], setup }, messages: ['Сброс', 'Да, удалить всё'],
  });

  assert.deepEqual(sent[0].reply_markup.keyboard, [[{ text: 'Да, удалить всё' }, { text: 'Отмена' }]]);
  assert.match(sent[1].text, /Удалил сценарии и историю/);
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

test('an address is stored as a district and coarse coordinates, by text or by location', limit, async (t) => {
  const address = { city: 'Москва', suburb: 'Пресненский район', house_number: '7', road: 'Секретная улица', country_code: 'ru' };
  const place = { lat: 55.75, lon: 37.54, district: 'Пресненский район', city: 'Москва' };
  const setupHome = { setup: { mode: 'regular', step: 'home', settings: {} } };
  const [typed, sent] = await Promise.all([
    talkToBot(t, {
      user: setupHome, messages: ['Москва, Секретная 7'],
      geocoder: [{ lat: '55.7494', lon: '37.5371', display_name: '7, Секретная улица, Москва', address }],
    }),
    talkToBot(t, { user: setupHome, messages: [{ location: { latitude: 55.7494, longitude: 37.5371 } }], geocoder: { address } }),
  ]);

  assert.match(typed.texts[0], /^Дом: 7, Секретная улица, Москва\nТеперь введите адрес офиса/);
  assert.match(sent.texts[0], /^Дом: Москва, Пресненский район\n/);
  assert.deepEqual(sent.sent[0].reply_markup.keyboard[0], [{ text: 'Отправить геопозицию', request_location: true }]);
  for (const { user, store } of [typed, sent]) {
    assert.deepEqual(user.setup, { mode: 'regular', step: 'office', settings: { home: place } });
    assert.doesNotMatch(JSON.stringify(store), /Секретн|55\.749/);
    assert.deepEqual(store.addressLogs, []);
  }
});

test('a location outside an address question gets an answer and changes nothing', limit, async (t) => {
  const messages = [{ location: { latitude: 55.7494, longitude: 37.5371 } }];
  const [idle, atTime, editing] = await Promise.all([
    talkToBot(t, { messages }),
    talkToBot(t, { user: { setup: { mode: 'regular', step: 'outTime', settings: { home: point, office: point } } }, messages }),
    talkToBot(t, { user: { scenarios: [commute()] }, messages: ['/edit', ...messages, 'Готово'] }),
  ]);

  assert.match(idle.texts[0], /только вместо адреса/);
  assert.match(atTime.texts[0], /только вместо адреса/);
  assert.equal(atTime.user.setup.step, 'outTime');
  assert.match(editing.texts[1], /только вместо адреса/);
  assert.match(editing.texts[2], /Сохранил/);
});

test('reset erases the history of this person only', limit, async (t) => {
  const logs = [{ tgId: '1', message: 'мой' }, { tgId: '2', message: 'чужой' }];
  const store = { forecastLogs: logs, addressLogs: logs };
  const [confirmed, cancelled] = await Promise.all([
    talkToBot(t, { store, user: { scenarios: [commute()] }, messages: ['Сброс', 'Да, удалить всё'] }),
    talkToBot(t, { store, user: { scenarios: [commute()] }, messages: ['Сброс', 'Отмена'] }),
  ]);

  assert.deepEqual([confirmed.store.forecastLogs, confirmed.store.addressLogs], [[logs[1]], [logs[1]]]);
  assert.deepEqual([cancelled.store.forecastLogs, cancelled.store.addressLogs], [logs, logs]);
});
