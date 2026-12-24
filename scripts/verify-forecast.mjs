// Сверка правил вердикта с фактом: архивные прогнозы Open-Meteo против наблюдений аэропортов.
//
//   node scripts/verify-forecast.mjs --from 2025-04-15 --to 2025-10-15 [--cache DIR]
//
// Уровень поездки считает evaluateRide из src/ride.js — тот же код, что у пользователей.
// Остальные правила в таблице нужны для сравнения; ECMWF и GFS в них — отдельные модели.
//
// Ничего не пишет, кроме кэша ответов. Ключи не нужны, данные пользователей не участвуют.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { evaluateRide, worstLevel } from '../src/ride.js';
import { openMeteoHours } from '../src/weather.js';

const { values: args } = parseArgs({
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    cache: { type: 'string', default: join(tmpdir(), 'weatherbot-verify') },
  },
});
if (!/^\d{4}-\d{2}-\d{2}$/.test(args.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(args.to || '')) {
  console.error('Нужны --from и --to в формате YYYY-MM-DD');
  process.exit(1);
}

// Аэропорт — начало маршрута, вторая точка примерно в 20 км ближе к центру города.
// У всех московское время: сдвиг постоянный, +03:00.
const timezone = 'Europe/Moscow';
const routes = {
  UUWW: { from: [55.592, 37.261], to: [55.75, 37.45] },
  UUEE: { from: [55.973, 37.415], to: [55.8, 37.5] },
  UUDD: { from: [55.409, 37.906], to: [55.57, 37.75] },
  ULLI: { from: [59.8, 30.263], to: [59.94, 30.33] },
  URSS: { from: [43.45, 39.957], to: [43.59, 39.73] },
};
// Поездки по часу: туда 08:00–09:00, обратно 18:00–19:00.
const rideStarts = [8, 18];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function cached(name, url) {
  await mkdir(args.cache, { recursive: true });
  const file = join(args.cache, `${name}_${args.from}_${args.to}`);
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    if (response.ok) {
      const text = await response.text();
      await writeFile(file, text);
      await sleep(5000); // бесплатный лимит Open-Meteo считается по минутам
      return text;
    }
    if (attempt === 5) throw new Error(`${name}: HTTP ${response.status}`);
    await sleep(65_000);
  }
}

function openMeteoUrl(host, route, hourly, models) {
  const mid = route.from.map((value, i) => ((value + route.to[i]) / 2).toFixed(3));
  const points = [route.from, mid, route.to];
  const params = new URLSearchParams({
    latitude: points.map((p) => p[0]).join(','),
    longitude: points.map((p) => p[1]).join(','),
    start_date: args.from,
    end_date: args.to,
    hourly,
    timezone,
    ...(models ? { models } : {}),
  });
  return `https://${host}/v1/forecast?${params}`;
}

async function loadForecasts(station, route) {
  const variables = 'temperature_2m,precipitation_probability,rain,showers,snowfall,weather_code';
  const load = async (name, url) => JSON.parse(await cached(`${name}_${station}`, url)).map((p) => p.hourly);
  return {
    best: await load('best', openMeteoUrl('historical-forecast-api.open-meteo.com', route, variables)),
    ecmwf: await load('ecmwf', openMeteoUrl('historical-forecast-api.open-meteo.com', route, 'temperature_2m,precipitation,snowfall', 'ecmwf_ifs025')),
    gfs: await load('gfs', openMeteoUrl('historical-forecast-api.open-meteo.com', route, 'temperature_2m,precipitation,snowfall,cloud_cover', 'gfs_global')),
  };
}

async function loadObservations(station) {
  const [y1, m1, d1] = args.from.split('-');
  const next = new Date(`${args.to}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const [y2, m2, d2] = next.toISOString().slice(0, 10).split('-');
  const url = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py'
    + `?station=${station}&data=wxcodes&year1=${y1}&month1=${m1}&day1=${d1}&year2=${y2}&month2=${m2}&day2=${d2}`
    + `&tz=${timezone}&format=onlycomma&latlon=no&missing=M&trace=T&direct=no&report_type=3&report_type=4`;
  const byDate = new Map();
  for (const line of (await cached(`metar_${station}`, url)).split('\n').slice(1)) {
    const [, stamp, codes] = line.split(',');
    if (!stamp) continue;
    const [date, time] = stamp.split(' ');
    const [hours, minutes] = time.split(':').map(Number);
    if (!byDate.has(date)) byDate.set(date, []);
    // VC — рядом с аэропортом, RE — уже закончилось, BLSN — позёмок: это не осадки на месте.
    const here = codes.trim().split(' ').filter((code) => !/^(VC|RE|BLSN|M$)/.test(code));
    byDate.get(date).push({ minute: hours * 60 + minutes, codes: here });
  }
  return byDate;
}

const observed = (rows, start, pattern) => rows.some(({ minute, codes }) => (
  minute >= start * 60 && minute <= start * 60 + 60 && codes.some((code) => pattern.test(code))
));

// Осадки моделей, как и у Open-Meteo, — за час, который заканчивается в отметке времени.
function ride(forecasts, weather, index, date, start) {
  const model = (name) => Math.max(...forecasts[name].map((p) => p.precipitation[index + start + 1] ?? 0));
  const evaluated = evaluateRide(weather, date, `${String(start).padStart(2, '0')}:00`, {});
  return { ...evaluated, ecmwf: model('ecmwf'), gfs: model('gfs') };
}

const days = [];
for (const [station, route] of Object.entries(routes)) {
  const forecasts = await loadForecasts(station, route);
  const observations = await loadObservations(station);
  const weather = { source: 'Open-Meteo', points: forecasts.best.map(openMeteoHours) };
  const { time } = forecasts.best[0];
  for (let i = 0; i + 24 <= time.length; i += 24) {
    const date = time[i].slice(0, 10);
    const rows = observations.get(date) || [];
    // Без наблюдений в часы обеих поездок день не судим.
    if (!rideStarts.every((s) => rows.some((r) => r.minute >= s * 60 && r.minute <= s * 60 + 60))) continue;
    const rides = rideStarts.map((start) => ({
      ...ride(forecasts, weather, i, date, start),
      wet: observed(rows, start, /RA|DZ|SN|SG|GS|GR|PL|UP/),
      ice: observed(rows, start, /SN|SG|PL|FZ/),
    }));
    days.push({ station, date, rides, wet: rides.some((r) => r.wet), ice: rides.some((r) => r.ice) });
  }
}

const percent = (part, whole) => (whole ? `${Math.round((100 * part) / whole)}%` : '—');

function score(name, forbids, rows = days) {
  const banned = rows.filter(forbids);
  const wet = rows.filter((d) => d.wet);
  const hits = banned.filter((d) => d.wet).length;
  console.log(`${name.padEnd(46)} запрет ${percent(banned.length, rows.length).padStart(4)}   дождь был ${percent(hits, banned.length).padStart(4)}   поймано ${percent(hits, wet.length).padStart(4)}`);
}

const anyRide = (test) => (day) => day.rides.some(test);
const modelsAgree = (r, mm) => [r.mm, r.ecmwf, r.gfs].filter((value) => value >= mm).length >= 2;

console.log(`${args.from}…${args.to}: маршруто-дней ${days.length}, мокрых ${percent(days.filter((d) => d.wet).length, days.length)}`);
console.log('\nПравила «не ехать» по дням (обе поездки вместе)');
for (const p of [20, 30, 40, 50, 60, 70]) score(`вероятность ≥ ${p}%`, anyRide((r) => r.prob >= p));
for (const mm of [0.1, 0.2, 0.3]) score(`2 из 3 моделей ≥ ${mm} мм`, anyRide((r) => modelsAgree(r, mm)));
score('вероятность ≥ 30% или 2 из 3 моделей ≥ 0.1', anyRide((r) => r.prob >= 30 || modelsAgree(r, 0.1)));
score('вероятность ≥ 50% или 2 из 3 моделей ≥ 0.3', anyRide((r) => r.prob >= 50 || modelsAgree(r, 0.3)));

console.log('\nКак часто поездка была мокрой при такой вероятности (по отдельным поездкам)');
const allRides = days.flatMap((d) => d.rides);
for (const [low, high] of [[0, 10], [10, 20], [20, 30], [30, 40], [40, 50], [50, 60], [60, 70], [70, 80], [80, 101]]) {
  const bin = allRides.filter((r) => r.prob >= low && r.prob < high);
  console.log(`${`${low}–${Math.min(high, 100)}%`.padEnd(10)} поездок ${String(bin.length).padStart(5)}   мокрых ${percent(bin.filter((r) => r.wet).length, bin.length)}`);
}

const levels = { go: 'ехать', raincoat: 'дождевик', rain: 'не ехать', ice: 'гололёд', unknown: 'нет данных' };
const dayLevel = (d) => worstLevel(d.rides.map((r) => r.level));
const allWet = days.filter((d) => d.wet).length;

console.log('\nВердикт бота: доля дней и как часто в такой день были осадки в дороге');
for (const [level, name] of Object.entries(levels)) {
  const rows = days.filter((d) => dayLevel(d) === level);
  const wet = rows.filter((d) => d.wet).length;
  console.log(`${name.padEnd(10)} дней ${percent(rows.length, days.length).padStart(4)}   с осадками ${percent(wet, rows.length).padStart(4)}   из всех мокрых ${percent(wet, allWet).padStart(4)}   со снегом или льдом ${rows.filter((d) => d.ice).length}`);
}

console.log('\nПо маршрутам: вероятность ≥ 50%');
for (const station of Object.keys(routes)) score(station, anyRide((r) => r.prob >= 50), days.filter((d) => d.station === station));

const icyDays = days.filter((d) => d.ice);
console.log(`\nСнег или ледяные явления в часы поездок: ${icyDays.length} маршруто-дней`);
for (const limit of [0, 1, 2, 3, 4, 5]) {
  const stop = anyRide((r) => r.tempMin <= limit || r.icy);
  console.log(`  запрет при T ≤ ${limit} °C или ледяном коде: пропущено ${icyDays.filter((d) => !stop(d)).length}, всего дней под запретом ${days.filter(stop).length} из ${days.length}`);
}
