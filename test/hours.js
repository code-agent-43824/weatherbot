// Погода для тестов: одинаковые часы на все точки и дни, поверх — правки отдельных отметок.
import { addDays } from '../src/datetime.js';

const base = { temp: 15, prob: 0, mm: 0, icy: false };

function eachHour(date, days, visit) {
  for (let hour = 0; hour < days * 24; hour += 1) {
    visit(`${addDays(date, Math.floor(hour / 24))}T${String(hour % 24).padStart(2, '0')}`);
  }
}

// overrides: { '09': { prob: 70 } } — на первый день; pointOverrides — то же для одной точки.
export function weatherOf(date, { source = 'Open-Meteo', all = {}, overrides = {}, pointOverrides = [] } = {}) {
  const points = [0, 1, 2].map((i) => {
    const hours = new Map();
    eachHour(date, 9, (key) => hours.set(key, { ...base, ...(source === 'Open-Meteo' ? {} : { prob: null }), ...all }));
    for (const [hour, values] of Object.entries({ ...overrides, ...pointOverrides[i] })) {
      const key = `${date}T${hour}`;
      hours.set(key, { ...hours.get(key), ...values });
    }
    return hours;
  });
  return { source, timezone: 'Europe/Moscow', points };
}

// То же в виде ответа Open-Meteo на запрос по трём точкам.
export function openMeteoResponse(date, options) {
  return weatherOf(date, options).points.map((hours) => {
    const rows = [...hours.entries()];
    const field = (name) => rows.map(([, row]) => row[name]);
    return {
      timezone: 'Europe/Moscow',
      hourly: {
        time: rows.map(([key]) => `${key}:00`),
        temperature_2m: field('temp'),
        precipitation_probability: field('prob'),
        rain: field('mm'),
        showers: rows.map(() => 0),
        snowfall: rows.map(([, row]) => (row.icy ? 0.1 : 0)),
        weather_code: rows.map(() => 0),
      },
    };
  });
}
