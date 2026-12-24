import { formatDay } from './datetime.js';
import { isIcy, noRideLevels, rainStrength, summarizeHours } from './ride.js';
import { describeDays } from './setup-steps.js';

// Светлая часть дня: в сценарии поездки времени выезда нет.
const tripHours = { from: 7 * 60, to: 22 * 60, label: 'с 07:00 до 22:00' };

export function formatTemp(value) {
  const rounded = Math.round(value);
  if (!rounded) return '0 °C';
  return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded)} °C`;
}

// Район понятнее города, но геокодер его находит не всегда.
export function placeName(point) {
  return !point.district || point.district === 'район не определён' ? point.city : point.district;
}

export function commuteRoute(settings) {
  return `${placeName(settings.home)} → ${placeName(settings.office)}`;
}

export function describeRides({ days, outTime, backTime }) {
  return `${describeDays(days)}, туда ${outTime}, обратно ${backTime}`;
}

function formatRain({ hasProb, prob, mm, icy }) {
  const what = icy ? 'снег или ледяной дождь' : 'дождь';
  if (hasProb ? prob === null : mm === null) return icy ? what : 'данных о дожде нет';
  if (hasProb) return `${what} ${Math.round(prob)}%${mm >= 0.1 ? `, ${rainStrength(mm)}` : ''}`;
  if (mm < 0.1) return icy ? what : 'без дождя';
  return `${what} ${mm.toFixed(1).replace('.', ',')} мм/ч, ${rainStrength(mm)}`;
}

function formatRide(ride) {
  const temp = ride.tempMin === null ? 'температура неизвестна' : formatTemp(ride.tempMin);
  return `${ride.direction} ${ride.start}: ${temp}, ${formatRain(ride)}`;
}

const verdicts = {
  ice: (when) => `🧊 Лучше не ехать: ${when} возможен гололёд.`,
  cold: (when, { minTemp }) => `🥶 Лучше не ехать: ${when} холоднее вашего порога ${formatTemp(minTemp)}.`,
  rain: (when) => `🌧️ Лучше не ехать: ${when} вероятен дождь.`,
  unknown: (when) => `❔ Оценить поездку нельзя: ${when} не хватает данных о погоде.`,
  raincoat: (when) => `🧥 Можно ехать, но возьмите дождевик: ${when} возможен дождь.`,
  go: () => '🏍️ Можно ехать: дождь маловероятен.',
};

export function commuteMessage(scenario, { date, today, rides, level, roof }) {
  const { settings } = scenario;
  const when = rides.filter((ride) => ride.level === level).map((ride) => ride.direction).join(' и ');
  const lines = [
    verdicts[level](when, settings),
    `${commuteRoute(settings)}, ${formatDay(date, today)}`,
    ...rides.map(formatRide),
  ];
  // Кому советуем не ехать, тому крыша над стоянкой ни к чему.
  if (roof && !noRideLevels.includes(level)) lines.push('Днём держите мото под крышей: вероятен дождь.');
  if (settings.ridesAssumed) {
    lines.push('', `Это предположение: вы ездите ${describeRides(settings)}. Подтвердить или исправить: /edit ${scenario.id}`);
  }
  return lines.join('\n');
}

function formatTripPoint(name, summary) {
  const { tempMin, tempMax } = summary;
  if (tempMin === null) return `${name}: данных о погоде нет`;
  const [low, high] = [formatTemp(tempMin), formatTemp(tempMax)];
  return `${name}: ${low === high ? low : `${low} … ${high}`}, ${formatRain(summary)}`;
}

// Общего вердикта нет: три точки по прямой не описывают дальнюю дорогу.
export function tripMessage({ settings }, weather, today) {
  const names = [settings.base.city, 'середина пути', settings.destination.city];
  const points = weather.points.map((hours) => (
    summarizeHours(weather, settings.tripDate, tripHours.from, tripHours.to, [hours])
  ));
  return [
    `🗺️ ${settings.base.city} → ${settings.destination.city}, ${formatDay(settings.tripDate, today)}`,
    `Погода по трём точкам ${tripHours.label}. Дальнюю дорогу бот целиком не оценивает.`,
    ...points.map((summary, i) => formatTripPoint(names[i], summary)),
    ...(points.some(isIcy) ? ['⚠️ Возможен гололёд: ехать на мото опасно.'] : []),
  ].join('\n');
}
