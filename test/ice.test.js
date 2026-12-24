import assert from 'node:assert/strict';
import test from 'node:test';

import { aggregateWindows, recommendationForScenario, templateForecast } from '../src/aggregate.js';

const date = '2026-12-25';
const timezone = 'Europe/Moscow';
const point = { district: 'А', city: 'А' };
const regular = { id: 1, mode: 'regular', settings: { home: point, office: point } };
const planned = { id: 1, mode: 'planned', settings: { base: point, destination: point, tripDate: date } };
const noGo = /на мото лучше не ехать: холодно, возможен гололёд/;
const windowHours = { morning: [7, 11], day: [12, 17], evening: [17, 22] };

// Сутки Open-Meteo: base на все часы, overrides — на часы одного окна.
function openMeteo(base, overrides = {}) {
  const rows = Array.from({ length: 24 }, (_, hour) => {
    const key = Object.keys(overrides).find((k) => hour >= windowHours[k][0] && hour < windowHours[k][1]);
    return { temp: 10, prob: 0, mm: 0, code: 0, ...base, ...(key ? overrides[key] : {}) };
  });
  return {
    source: 'Open-Meteo',
    data: { hourly: {
      time: rows.map((_, hour) => `${date}T${String(hour).padStart(2, '0')}:00`),
      temperature_2m: rows.map((r) => r.temp),
      precipitation_probability: rows.map((r) => r.prob),
      rain: rows.map((r) => r.mm),
      showers: rows.map(() => 0),
      weather_code: rows.map((r) => r.code),
    } },
  };
}

function metNorway(temp, symbol) {
  return {
    source: 'MET Norway',
    data: { properties: { timeseries: Array.from({ length: 24 }, (_, hour) => ({
      time: `${date}T${String(hour).padStart(2, '0')}:00:00+03:00`,
      data: {
        instant: { details: { air_temperature: temp } },
        next_1_hours: { summary: { symbol_code: symbol }, details: { precipitation_amount: 0 } },
      },
    })) } },
  };
}

const windowsOf = (...weather) => aggregateWindows(weather, date, timezone);
const verdict = (scenario, ...weather) => recommendationForScenario(scenario, windowsOf(...weather));

for (const scenario of [regular, planned]) {
  test(`${scenario.mode}: dry frost and the +3 °C threshold call the ride off`, () => {
    assert.match(verdict(scenario, openMeteo({ temp: -15 })), noGo);
    assert.match(verdict(scenario, openMeteo({ temp: 3 })), noGo);
  });

  test(`${scenario.mode}: above the threshold without icy codes nothing changes`, () => {
    assert.match(verdict(scenario, openMeteo({ temp: 4 })), /можно ехать|благоприятная/);
    // Порог сравнивается с исходной температурой, а не с округлённой до +3.
    assert.match(verdict(scenario, openMeteo({ temp: 3.4 })), /можно ехать|благоприятная/);
  });

  test(`${scenario.mode}: snow or freezing rain in the forecast calls the ride off at +5 °C`, () => {
    assert.match(verdict(scenario, openMeteo({ temp: 5, code: 56 })), noGo);
    for (const symbol of ['lightsnow', 'heavysleetshowers_day']) {
      assert.match(verdict(scenario, openMeteo({ temp: 5 }), metNorway(5, symbol)), noGo);
    }
    assert.doesNotMatch(verdict(scenario, openMeteo({ temp: 5, code: 61 }), metNorway(5, 'rain')), noGo);
  });

  test(`${scenario.mode}: frost is a verdict even without rain data`, () => {
    const weather = openMeteo({ temp: -10, prob: null });

    assert.match(verdict(scenario, weather), noGo);
    assert.match(templateForecast(scenario, date, windowsOf(weather)), /утро: -10°C, возможен гололёд, данных о дожде нет/);
  });
}

test('ice only while the bike is parked does not call off a commute but does a trip', () => {
  const weather = openMeteo({ temp: 8 }, { day: { temp: 1 } });

  assert.doesNotMatch(verdict(regular, weather), noGo);
  assert.match(verdict(planned, weather), noGo);
});

test('ice on the way back alone calls the commute off', () => {
  assert.match(verdict(regular, openMeteo({ temp: 8 }, { evening: { temp: 2 } })), noGo);
});

test('frost survives when its source is thrown out as a rain outlier', () => {
  const weather = [
    ...['WeatherAPI', 'Meteosource'].map((source) => ({
      source,
      data: source === 'WeatherAPI'
        ? { forecast: { forecastday: [{ date, hour: Array.from({ length: 24 }, (_, h) => ({ time: `${date} ${String(h).padStart(2, '0')}:00`, temp_c: 6, chance_of_rain: 0, precip_mm: 0 })) }] } }
        : { hourly: { data: Array.from({ length: 24 }, (_, h) => ({ date: `${date}T${String(h).padStart(2, '0')}:00:00`, temperature: 6, precipitation: { total: 0 }, probability: { precipitation: 0 } })) } },
    })),
    metNorway(6, 'cloudy'),
    openMeteo({ temp: 1, prob: 100, mm: 9 }),
  ];
  const windows = windowsOf(...weather);

  assert.equal(windows.morning.aggregate.excludedOutliers, 1);
  assert.equal(windows.morning.aggregate.tempMin, 6);
  assert.match(recommendationForScenario(regular, windows), noGo);
  assert.match(templateForecast(regular, date, windows), /утро: \+1…\+6°C, возможен гололёд/);
});
