import { addDays, hhmmInTimezone, isCalendarDate, isoDateInTimezone, minutesOfDay, weekdayOf } from './datetime.js';

// Дальше недели погода слишком неточна.
const tripForecastDays = 7;

// Окно догона для регулярного маршрута: прогноз на утреннюю дорогу, присланный
// в обед, уже бесполезен — день закрываем без отправки. У плановой поездки прогноз
// про будущую дату, опоздание на несколько часов его не портит, поэтому догон
// не ограничен. Обе величины меняются здесь одной строкой.
export const commuteCatchUpMinutes = 60;

/**
 * Ближайший день, в который человек едет и ещё не проехал обе дороги.
 * outbound: false — утренняя поездка уже началась, осталась обратная.
 */
export function nextRideDay({ days, outTime, backTime }, now, timezone) {
  const today = isoDateInTimezone(now, timezone);
  const nowMinutes = minutesOfDay(hhmmInTimezone(now, timezone));
  if (days.includes(weekdayOf(today)) && nowMinutes < minutesOfDay(backTime)) {
    return { date: today, outbound: nowMinutes < minutesOfDay(outTime), nowMinutes };
  }
  let date = addDays(today, 1);
  while (!days.includes(weekdayOf(date))) date = addDays(date, 1);
  return { date, outbound: true, nowMinutes: 0 };
}

// С какой даты писать о поездке; null, если даты поездки нет в календаре.
export function tripForecastStart(tripDate) {
  return isCalendarDate(tripDate) ? addDays(tripDate, -tripForecastDays) : null;
}

// О каком дне регулярный маршрут пишет по расписанию: о сегодняшнем, если отправка раньше
// обратного выезда, иначе о завтрашнем. Так на день поездок приходится одно сообщение.
export function sendsAboutTomorrow({ time, backTime }) {
  return minutesOfDay(time) >= minutesOfDay(backTime);
}

// Есть ли сегодня о чём писать по расписанию.
function hasNewsToday({ mode, settings }, today) {
  if (mode === 'planned') {
    const start = tripForecastStart(settings.tripDate);
    return start !== null && today >= start;
  }
  const day = sendsAboutTomorrow(settings) ? addDays(today, 1) : today;
  return settings.days.includes(weekdayOf(day));
}

/**
 * Что делать со сценарием прямо сейчас:
 *
 * 'send' — пора отправлять;
 * 'done' — сегодня уже отправляли;
 * 'wait' — время ещё не пришло либо не задано, писать сегодня не о чем;
 * 'skip' — окно упущено, день закрываем без отправки.
 *
 * Сравнивать текущее время со временем сценария на точное совпадение нельзя:
 * пользователи и сценарии обходятся последовательно, каждый прогноз — это сеть,
 * и стоит обходу пересечь границу минуты, как следующий сценарий терял свой день.
 */
export function scenarioSendDecision(scenario, today, nowHhmm) {
  const scheduled = minutesOfDay(scenario?.settings?.time);
  const current = minutesOfDay(nowHhmm);
  if (scheduled === null || current === null) return 'wait';
  if (scenario.lastSentDate === today) return 'done';
  if (!hasNewsToday(scenario, today)) return 'wait';

  const minutesLate = current - scheduled;
  if (minutesLate < 0) return 'wait';
  if (scenario.mode === 'planned') return 'send';
  return minutesLate <= commuteCatchUpMinutes ? 'send' : 'skip';
}
