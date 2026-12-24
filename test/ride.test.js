import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateDay, evaluateRide, raincoatProb, worstLevel } from '../src/ride.js';
import { weatherOf } from './hours.js';

const date = '2026-06-24';
const level = (options, start = '08:00', settings = {}) => evaluateRide(weatherOf(date, options), date, start, settings).level;
const commute = { outTime: '08:00', backTime: '18:00' };
const day = (options, settings = {}, extra = {}) => (
  evaluateDay(weatherOf(date, options), { date, outbound: true, ...extra }, { ...commute, ...settings })
);

test('rain belongs to the hour that ends at the timestamp', () => {
  const wet = { prob: 90, mm: 1 };

  assert.equal(level({ overrides: { '08': wet, 10: wet } }), 'go');
  assert.equal(level({ overrides: { '09': wet } }), 'rain');
  assert.equal(level({ overrides: { '08': wet, 11: wet } }, '08:30'), 'go');
  assert.equal(level({ overrides: { '09': wet } }, '08:30'), 'rain');
  assert.equal(level({ overrides: { 10: wet } }, '08:30'), 'rain');
});

test('temperature takes every timestamp from the start to the end of the ride', () => {
  for (const hour of ['08', '09']) assert.equal(level({ overrides: { [hour]: { temp: 3 } } }), 'ice');
  for (const hour of ['07', '10']) assert.equal(level({ overrides: { [hour]: { temp: 3 } } }), 'go');
  assert.equal(level({ overrides: { '09': { temp: 3 } } }, '08:30'), 'ice');
});

test('the worst point of the route decides', () => {
  assert.equal(level({ pointOverrides: [{}, { '09': { prob: 60 } }, {}] }), 'rain');
  assert.equal(level({ pointOverrides: [{}, {}, { '09': { temp: 2 } }] }), 'ice');
});

test('a ride past midnight reads the next day', () => {
  const weather = weatherOf(date);
  weather.points[0].set('2026-06-25T01', { temp: 15, prob: 90, mm: 1, icy: false });

  assert.equal(evaluateRide(weather, date, '23:30', {}).level, 'rain');
});

test('thresholds are inclusive and levels go in order', () => {
  const at = (values) => level({ all: values });

  assert.equal(raincoatProb, 20);
  assert.deepEqual([19, 20, 59, 60].map((prob) => at({ prob })), ['go', 'raincoat', 'raincoat', 'rain']);
  assert.deepEqual([3, 3.1].map((temp) => at({ temp })), ['ice', 'go']);
  assert.equal(at({ temp: 8, icy: true }), 'ice', 'снег и ледяные коды — при любой температуре');
  assert.equal(at({ temp: 2, prob: 90 }), 'ice');
  assert.equal(level({ all: { temp: 9, prob: 90 } }, '08:00', { minTemp: 10 }), 'cold');
  assert.equal(level({ all: { temp: 10 } }, '08:00', { minTemp: 10 }), 'go');
  assert.equal(level({ all: { temp: 3 } }, '08:00', { minTemp: -5 }), 'ice', 'порог гололёда опустить нельзя');
});

test('in a raincoat only likely rain above 2.5 mm per hour calls the ride off', () => {
  const at = (values) => level({ all: values }, '08:00', { raincoat: true });

  assert.equal(at({ prob: 90, mm: 2.5 }), 'raincoat');
  assert.equal(at({ prob: 90, mm: 2.6 }), 'rain');
  assert.equal(at({ prob: 59, mm: 9 }), 'raincoat');
  assert.equal(at({ prob: 90, mm: null }), 'unknown');
});

test('missing data never becomes a permission but does not hide a danger', () => {
  for (const values of [{ temp: null }, { prob: null }, { mm: null }]) {
    assert.equal(level({ pointOverrides: [{}, { '09': values }, {}] }), 'unknown', JSON.stringify(values));
  }
  assert.equal(level({ overrides: { '09': { prob: null, mm: null } }, all: { temp: -10 } }), 'ice');
  assert.equal(level({ pointOverrides: [{ '09': { prob: 80 } }, { '09': { prob: null } }] }), 'rain');
  assert.equal(level({ pointOverrides: [{ '09': { prob: 30 } }, { '09': { prob: null } }] }), 'unknown');
  const empty = { source: 'MET Norway', points: [new Map(), new Map(), new Map()] };
  assert.equal(evaluateRide(empty, date, '08:00', {}).level, 'unknown');
});

test('MET Norway has no probability and is judged by millimetres', () => {
  const at = (mm, settings) => level({ source: 'MET Norway', all: { mm } }, '08:00', settings);

  assert.deepEqual([0, 0.1, 0.2, 0.3].map((mm) => at(mm)), ['go', 'raincoat', 'raincoat', 'rain']);
  assert.equal(at(2.5, { raincoat: true }), 'raincoat');
  assert.equal(at(2.6, { raincoat: true }), 'rain');
  assert.equal(at(null), 'unknown');
});

test('the day takes the worst of its two rides', () => {
  assert.equal(worstLevel(['go', 'unknown', 'raincoat']), 'unknown');
  assert.equal(day({}).level, 'go');
  assert.equal(day({ overrides: { 19: { prob: 30 } } }).level, 'raincoat');
  assert.equal(day({ overrides: { '09': { prob: 90 }, 19: { temp: 0 } } }).level, 'ice');
  assert.deepEqual(day({ overrides: { '09': { prob: 90 } } }).rides.map((ride) => [ride.direction, ride.level]), [['туда', 'rain'], ['обратно', 'go']]);
});

test('once the morning ride has started only the way back counts', () => {
  const { rides, level: result } = day({ overrides: { '09': { prob: 90 } } }, {}, { outbound: false, nowMinutes: 8 * 60 });

  assert.deepEqual(rides.map((ride) => ride.direction), ['обратно']);
  assert.equal(result, 'go');
});

test('rain on the parked bike asks for a roof and never changes the level', () => {
  const parked = day({ overrides: { 13: { prob: 60, mm: 5 } } });
  assert.deepEqual([parked.level, parked.roof], ['go', true]);
  assert.equal(day({ overrides: { 13: { prob: 59 } } }).roof, false);
  // Приезд в 09:00, выезд в 18:00: часы до 10:00 и до 18:00 — стоянка, до 09:00 и 19:00 — дорога.
  assert.deepEqual(['09', '10', '18', '19'].map((hour) => day({ overrides: { [hour]: { prob: 60 } } }).roof), [false, true, true, false]);
  assert.equal(day({ pointOverrides: [{ 13: { prob: 90 } }] }).roof, false, 'мотоцикл стоит у офиса, а не дома');
  assert.equal(day({ overrides: { 11: { prob: 90 } } }, {}, { outbound: false, nowMinutes: 12 * 60 }).roof, false, 'этот дождь уже прошёл');
});
