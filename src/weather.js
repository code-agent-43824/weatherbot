import { fetchJsonWithTimeout } from './http.js';
import { hhmmInTimezone, isoDateInTimezone, minutesOfDay } from './datetime.js';
import { userAgent } from './config.js';
import { createTtlLruCache } from './ttl-lru-cache.js';

const weatherCacheTtlMs = Math.min(
  Math.max(Number(process.env.WEATHER_CACHE_TTL_MS || 300_000), 0),
  300_000,
);

const maxCacheEntries = 100;
const weatherCache = createTtlLruCache({ maxEntries: maxCacheEntries, ttlMs: weatherCacheTtlMs });

const hourMs = 3_600_000;
const forecastDays = 9;
const openMeteoFields = ['temperature_2m', 'precipitation_probability', 'rain', 'showers', 'snowfall', 'weather_code'];
// Коды WMO: ледяная морось и дождь, снег, снежные зёрна и заряды.
const icyOpenMeteoCodes = new Set([56, 57, 66, 67, 71, 73, 75, 77, 85, 86]);

async function fetchJson(url) {
  const maxRetries = 2;
  const timeoutMs = 10_000;
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fetchJsonWithTimeout(url, {
        headers: { 'user-agent': userAgent, accept: 'application/json' },
      }, timeoutMs);
    } catch (error) {
      lastError = error;
      // Повтор лечит обрыв и 5xx, но не 4xx: 429 от повторов только хуже — лимит
      // источника здесь на счету.
      if (error.status >= 400 && error.status < 500) break;
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

async function fetchCachedWeatherJson(url) {
  if (weatherCacheTtlMs <= 0) return fetchJson(url);

  const cached = weatherCache.get(url);
  if (cached !== undefined) return cached;

  const data = await fetchJson(url);
  weatherCache.set(url, data);
  return data;
}

const numberOrNull = (value) => (Number.isFinite(value) ? value : null);

function sumOrNull(...values) {
  const known = values.filter(Number.isFinite);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}

/**
 * Погода одной точки по часам: Map «2026-12-25T09» → { temp, prob, mm, icy }.
 * Температура — на саму отметку, вероятность, мм и снег — за час, который в ней
 * заканчивается. Так отдаёт Open-Meteo, MET Norway приводим к тому же виду.
 */
export function openMeteoHours(hourly) {
  const hours = new Map();
  (hourly?.time || []).forEach((time, i) => {
    const at = (field) => numberOrNull(hourly[field]?.[i]);
    hours.set(time.slice(0, 13), {
      temp: at('temperature_2m'),
      prob: at('precipitation_probability'),
      mm: sumOrNull(at('rain'), at('showers')),
      icy: at('snowfall') > 0 || icyOpenMeteoCodes.has(at('weather_code')),
    });
  });
  return hours;
}

export function metNorwayHours(data, timezone) {
  const hours = new Map();
  const update = (ms, values) => {
    const date = new Date(ms);
    const hour = Math.floor(minutesOfDay(hhmmInTimezone(date, timezone)) / 60);
    const key = `${isoDateInTimezone(date, timezone)}T${String(hour).padStart(2, '0')}`;
    hours.set(key, { temp: null, prob: null, mm: null, icy: false, ...hours.get(key), ...values });
  };
  for (const row of data?.properties?.timeseries || []) {
    const start = Date.parse(row.time);
    update(start, { temp: numberOrNull(row.data?.instant?.details?.air_temperature) });
    // Дальше нескольких суток часа нет, есть только сумма за шесть. За час её не выдаём:
    // ночной дождь попал бы в вечер.
    const nextHour = row.data?.next_1_hours;
    if (!nextHour) continue;
    update(start + hourMs, {
      mm: numberOrNull(nextHour.details?.precipitation_amount),
      icy: /snow|sleet/.test(nextHour.summary?.symbol_code || ''),
    });
  }
  return hours;
}

async function openMeteo(points) {
  const params = new URLSearchParams({
    latitude: points.map((point) => point.lat).join(','),
    longitude: points.map((point) => point.lon).join(','),
    hourly: openMeteoFields.join(','),
    forecast_days: String(forecastDays),
    timezone: 'auto',
  });
  const data = await fetchCachedWeatherJson(`https://api.open-meteo.com/v1/forecast?${params}`);
  const byPoint = Array.isArray(data) ? data : [data];
  return {
    source: 'Open-Meteo',
    timezone: byPoint[0]?.timezone || null,
    points: points.map((_, i) => openMeteoHours(byPoint[i]?.hourly)),
  };
}

async function metNorway(points, timezone) {
  const settled = await Promise.allSettled(points.map((point) => {
    const params = new URLSearchParams({ lat: point.lat.toFixed(4), lon: point.lon.toFixed(4) });
    return fetchCachedWeatherJson(`https://api.met.no/weatherapi/locationforecast/2.0/compact?${params}`);
  }));
  const failure = settled.find((item) => item.status === 'rejected');
  if (failure) console.error('Weather provider MET Norway failed:', failure.reason.message);
  return {
    source: 'MET Norway',
    timezone: null,
    points: settled.map((item) => metNorwayHours(item.value, timezone)),
  };
}

// MET Norway — только замена на случай отказа Open-Meteo, источники не смешиваются.
// Точка без данных остаётся пустой: оценка скажет, что их не хватает.
export async function collectWeather(points, timezone) {
  try {
    return await openMeteo(points);
  } catch (error) {
    console.error('Weather provider Open-Meteo failed:', error.message);
    return metNorway(points, timezone);
  }
}
