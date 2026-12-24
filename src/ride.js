import { addDays, minutesOfDay } from './datetime.js';

// Все пороги вердикта. Менять их можно только вместе с прогоном scripts/verify-forecast.mjs.
export const rideMinutes = 60;
export const iceTempC = 3;
export const noGoProb = 60;
export const raincoatProb = 20;
// У MET Norway вероятности нет, поэтому для него — мм за час.
const noGoMm = 0.3;
const raincoatMm = 0.1;
// Сильнее этого мокро и в дождевике. Граница «лёгкого» дождя: https://glossary.ametsoc.org/w/index.php?curid=4721
export const raincoatLimitMm = 2.5;
const heavyMm = 7.6;

// От худшего к лучшему: вердикт дня — самый ранний в списке из уровней его поездок.
export const rideLevels = ['ice', 'cold', 'rain', 'unknown', 'raincoat', 'go'];
export const noRideLevels = ['ice', 'cold', 'rain'];

export function worstLevel(levels) {
  return rideLevels.find((level) => levels.includes(level));
}

const hourKey = (date, hour) => (
  `${addDays(date, Math.floor(hour / 24))}T${String(hour % 24).padStart(2, '0')}`
);

function range(from, to) {
  return Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i);
}

const known = (rows, field) => rows.map((row) => row?.[field] ?? null).filter((value) => value !== null);
const maxOrNull = (values) => (values.length ? Math.max(...values) : null);

/**
 * Худшее по точкам за отрезок [from, to] в минутах от начала дня date.
 * complete — у каждой точки есть и температура, и осадки на весь отрезок.
 */
export function summarizeHours(weather, date, from, to, points = weather.points) {
  // Температура мгновенная: все отметки внутри отрезка. Осадки — за час, который
  // заканчивается в отметке: поездке 08:30–09:30 отвечают отметки 09:00 и 10:00.
  const instants = range(Math.ceil(from / 60), Math.floor(to / 60)).map((hour) => hourKey(date, hour));
  const periods = range(Math.floor(from / 60) + 1, Math.ceil(to / 60)).map((hour) => hourKey(date, hour));
  const tempRows = points.flatMap((hours) => instants.map((key) => hours.get(key)));
  const rainRows = points.flatMap((hours) => periods.map((key) => hours.get(key)));
  const temps = known(tempRows, 'temp');
  const hasProb = weather.source === 'Open-Meteo';
  const rainKnown = (row) => Boolean(row) && row.mm !== null && (!hasProb || row.prob !== null);
  return {
    tempMin: temps.length ? Math.min(...temps) : null,
    tempMax: maxOrNull(temps),
    prob: maxOrNull(known(rainRows, 'prob')),
    mm: maxOrNull(known(rainRows, 'mm')),
    icy: rainRows.some((row) => row?.icy),
    hasProb,
    complete: temps.length === tempRows.length && rainRows.every(rainKnown),
  };
}

export const isIcy = ({ tempMin, icy }) => icy || (tempMin !== null && tempMin <= iceTempC);

const reaches = ({ hasProb, prob, mm }, probLimit, mmLimit) => (
  hasProb ? prob !== null && prob >= probLimit : mm !== null && mm >= mmLimit
);

const rainLikely = (summary) => reaches(summary, noGoProb, noGoMm);

function levelOf(summary, { raincoat = false, minTemp = iceTempC } = {}) {
  if (isIcy(summary)) return 'ice';
  if (summary.tempMin !== null && summary.tempMin < minTemp) return 'cold';
  if (rainLikely(summary) && (!raincoat || summary.mm > raincoatLimitMm)) return 'rain';
  if (!summary.complete) return 'unknown';
  return reaches(summary, raincoatProb, raincoatMm) ? 'raincoat' : 'go';
}

// Одна поездка: start — «08:30», settings — личные пороги регулярного маршрута.
export function evaluateRide(weather, date, start, settings) {
  const from = minutesOfDay(start);
  const summary = summarizeHours(weather, date, from, from + rideMinutes);
  return { start, level: levelOf(summary, settings), ...summary };
}

/**
 * День регулярного маршрута. outbound: false — утренняя поездка уже началась, говорим только
 * об обратной. nowMinutes — сколько прошло от начала дня date, 0 для будущих дней.
 */
export function evaluateDay(weather, { date, outbound, nowMinutes = 0 }, settings) {
  const back = { direction: 'обратно', ...evaluateRide(weather, date, settings.backTime, settings) };
  const rides = outbound
    ? [{ direction: 'туда', ...evaluateRide(weather, date, settings.outTime, settings) }, back]
    : [back];
  // Днём мотоцикл стоит: дождь требует крыши над стоянкой, но ехать не запрещает.
  const parkedFrom = Math.max(minutesOfDay(settings.outTime) + rideMinutes, nowMinutes);
  const parked = summarizeHours(weather, date, parkedFrom, minutesOfDay(settings.backTime), [weather.points.at(-1)]);
  return { rides, level: worstLevel(rides.map((ride) => ride.level)), roof: rainLikely(parked) };
}

export function rainStrength(mm) {
  if (mm <= raincoatLimitMm) return 'лёгкий';
  return mm <= heavyMm ? 'умеренный' : 'сильный';
}
