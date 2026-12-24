import assert from 'node:assert/strict';
import test from 'node:test';

import { commuteMessage, formatTemp, tripMessage } from '../src/message.js';
import { evaluateDay } from '../src/ride.js';
import { weatherOf } from './hours.js';

const date = '2026-06-25';
const today = '2026-06-24';
const settings = {
  home: { district: 'Химки', city: 'Химки' },
  office: { district: 'район не определён', city: 'Сити' },
  outTime: '08:00', backTime: '18:00', days: [1, 2, 3, 4, 5], time: '20:00',
};

function commute(options, extra = {}) {
  const scenario = { id: 2, mode: 'regular', settings: { ...settings, ...extra } };
  const day = evaluateDay(weatherOf(date, options), { date, outbound: true }, scenario.settings);
  return commuteMessage(scenario, { date, today, ...day });
}

test('puts the verdict first and explains it by the numbers of the same rides', () => {
  assert.equal(commute({ overrides: { '08': { temp: 14.4 }, '09': { prob: 5 }, 18: { temp: 17 }, 19: { temp: 17, prob: 70, mm: 0.8 } }, all: { temp: 18 } }), [
    '🌧️ Лучше не ехать: обратно вероятен дождь.',
    'Химки → Сити, завтра, чт 25 июня',
    'туда 08:00: +14 °C, дождь 5%',
    'обратно 18:00: +17 °C, дождь 70%, лёгкий',
  ].join('\n'));
});

test('has a first line for every level', () => {
  const first = (options, extra) => commute(options, extra).split('\n')[0];

  assert.equal(first({}), '🏍️ Можно ехать: дождь маловероятен.');
  assert.equal(first({ all: { prob: 20 } }), '🧥 Можно ехать, но возьмите дождевик: туда и обратно возможен дождь.');
  assert.equal(first({ overrides: { '09': { temp: -2 } } }), '🧊 Лучше не ехать: туда возможен гололёд.');
  assert.equal(first({ all: { temp: 8 } }, { minTemp: 10 }), '🥶 Лучше не ехать: туда и обратно холоднее вашего порога +10 °C.');
  assert.equal(first({ overrides: { 19: { prob: null } } }), '❔ Оценить поездку нельзя: обратно не хватает данных о погоде.');
});

test('shows the reason of ice and the missing values in the ride line', () => {
  const text = commute({ overrides: { '08': { temp: null }, '09': { temp: null, mm: null, prob: null }, 19: { prob: 80, mm: 0, icy: true } } });

  assert.match(text, /туда 08:00: температура неизвестна, данных о дожде нет/);
  assert.match(text, /обратно 18:00: \+15 °C, снег или ледяной дождь 80%/);
});

test('MET Norway rain is shown in millimetres, not as a probability', () => {
  const text = commute({ source: 'MET Norway', overrides: { 19: { mm: 3 } } });

  assert.match(text, /туда 08:00: \+15 °C, без дождя/);
  assert.match(text, /обратно 18:00: \+15 °C, дождь 3,0 мм\/ч, умеренный/);
});

test('asks for a roof only from those it does not advise to stay', () => {
  const roof = /Днём держите мото под крышей/;

  assert.match(commute({ overrides: { 13: { prob: 90 } } }), roof);
  assert.doesNotMatch(commute({ overrides: { 13: { prob: 90 }, 19: { prob: 90 } } }), roof);
});

test('says that the hours are assumed until the person confirms them', () => {
  assert.match(commute({}, { ridesAssumed: true }), /предположение: вы ездите по будням, туда 08:00, обратно 18:00\. .*\/edit 2$/);
  assert.doesNotMatch(commute({}), /предположение/);
});

test('formats temperature without a negative zero', () => {
  assert.deepEqual([3.4, -0.4, -12.6].map(formatTemp), ['+3 °C', '0 °C', '−13 °C']);
});

test('a trip gets numbers for every point, no verdict and a warning about ice', () => {
  const trip = { settings: { base: { city: 'Тверь' }, destination: { city: 'Казань' }, tripDate: date } };
  const calm = tripMessage(trip, weatherOf(date, { pointOverrides: [{ 12: { temp: 20, prob: 40, mm: 0.5 } }] }), today);

  assert.match(calm, /^🗺️ Тверь → Казань, завтра, чт 25 июня\n/);
  assert.match(calm, /Тверь: \+15 °C … \+20 °C, дождь 40%, лёгкий\nсередина пути: \+15 °C, дождь 0%\nКазань: /);
  assert.doesNotMatch(calm, /ехать:|гололёд/);
  assert.match(tripMessage(trip, weatherOf(date, { pointOverrides: [{}, { 12: { temp: 1 } }] }), today), /⚠️ Возможен гололёд/);
  assert.match(tripMessage(trip, { source: 'MET Norway', points: [new Map(), new Map(), new Map()] }, today), /Казань: данных о погоде нет/);
});
