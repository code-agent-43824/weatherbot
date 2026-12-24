import assert from 'node:assert/strict';
import test from 'node:test';

import { collectWeather, metNorwayHours, openMeteoHours } from '../src/weather.js';
import { openMeteoResponse } from './hours.js';

const date = '2026-12-25';
const points = [[55.1, 37.1], [55.2, 37.2], [55.3, 37.3]].map(([lat, lon]) => ({ lat, lon }));

function metRow(time, temp, nextHour, extra = {}) {
  return { time, data: {
    instant: { details: { air_temperature: temp } },
    ...(nextHour && { next_1_hours: { summary: { symbol_code: nextHour[0] }, details: { precipitation_amount: nextHour[1] } } }),
    ...extra,
  } };
}
const metData = (...rows) => ({ properties: { timeseries: rows } });

test('Open-Meteo: rain and showers add up, snow and icy codes are flagged', () => {
  const hours = openMeteoHours({
    time: ['08', '09', '10', '11'].map((hour) => `${date}T${hour}:00`),
    temperature_2m: [5, 6, 7, null],
    precipitation_probability: [10, 20, null, 40],
    rain: [0.2, 0, null, 0],
    showers: [0.3, 0, null, 0],
    snowfall: [0, 0.1, 0, 0],
    weather_code: [61, 3, 56, 0],
  });

  assert.deepEqual(hours.get(`${date}T08`), { temp: 5, prob: 10, mm: 0.5, icy: false });
  assert.equal(hours.get(`${date}T09`).icy, true);
  assert.deepEqual(hours.get(`${date}T10`), { temp: 7, prob: null, mm: null, icy: true });
  assert.equal(hours.get(`${date}T11`).temp, null);
  assert.equal(openMeteoHours(undefined).size, 0);
});

test('MET Norway: hourly rain moves to the hour it ends in, in local time', () => {
  const hours = metNorwayHours(metData(
    metRow('2026-12-24T20:00:00Z', 4, ['rain', 1.2]),
    metRow('2026-12-24T21:00:00Z', 5, ['lightsleet', 0]),
  ), 'Europe/Moscow');

  assert.deepEqual(hours.get('2026-12-24T23'), { temp: 4, prob: null, mm: null, icy: false });
  assert.deepEqual(hours.get('2026-12-25T00'), { temp: 5, prob: null, mm: 1.2, icy: false });
  assert.equal(hours.get('2026-12-25T01').icy, true);
});

test('MET Norway: a six-hour total is never taken for an hour', () => {
  const sixHours = { next_6_hours: { summary: { symbol_code: 'heavysnow' }, details: { precipitation_amount: 12 } } };
  const hours = metNorwayHours(metData(metRow('2026-12-25T05:00:00Z', 10, null, sixHours)), 'Europe/Moscow');

  assert.deepEqual([...hours], [[`${date}T08`, { temp: 10, prob: null, mm: null, icy: false }]]);
});

function mockFetch(t, respond) {
  const urls = [];
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(new URL(url));
    return respond(urls.at(-1));
  });
  return urls;
}
const ok = (data) => ({ ok: true, status: 200, json: async () => data });

test('asks Open-Meteo once for all three points and leaves MET Norway alone', async (t) => {
  const urls = mockFetch(t, () => ok(openMeteoResponse(date)));
  const weather = await collectWeather(points, 'Europe/Moscow');

  assert.equal(urls.length, 1);
  assert.equal(urls[0].searchParams.get('latitude'), '55.1,55.2,55.3');
  assert.equal(urls[0].searchParams.has('daily'), false);
  assert.equal(weather.source, 'Open-Meteo');
  assert.deepEqual(weather.points.map((hours) => hours.size), [216, 216, 216]);
});

test('falls back to MET Norway for every point, a failed point stays empty', async (t) => {
  const urls = mockFetch(t, (url) => {
    if (url.host === 'api.open-meteo.com' || url.searchParams.get('lat') === '56.2000') return { ok: false, status: 429 };
    return ok(metData(metRow('2026-12-25T05:00:00Z', 7, ['cloudy', 0])));
  });
  const weather = await collectWeather(points.map(({ lat, lon }) => ({ lat: lat + 1, lon })), 'Europe/Moscow');

  assert.equal(urls.length, 4);
  assert.equal(weather.source, 'MET Norway');
  assert.deepEqual(weather.points.map((hours) => hours.size), [2, 0, 2]);
});
