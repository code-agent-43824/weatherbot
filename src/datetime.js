const dayMs = 86_400_000;
const weekdayNames = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const monthNames = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

// Пока Open-Meteo не назвал часовой пояс точки.
export const defaultTimezone = 'Europe/Moscow';

export function isoDateInTimezone(date, timezone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function hhmmInTimezone(date, timezone) {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function minutesOfDay(hhmm) {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(String(hhmm).trim());
  if (!match) return null;
  const hours = Number(match[1]);
  // Полночь в разных сборках ICU печатается как 00:00 или 24:00.
  if (hours > 24) return null;
  return (hours === 24 ? 0 : hours) * 60 + Number(match[2]);
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
}

// 1 — понедельник, 7 — воскресенье.
export function weekdayOf(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
}

export function weekdayName(weekday) {
  return weekdayNames[weekday - 1];
}

export function formatDay(date, today) {
  const relative = { [today]: 'сегодня, ', [addDays(today, 1)]: 'завтра, ' }[date] || '';
  const [, month, day] = date.split('-').map(Number);
  return `${relative}${weekdayName(weekdayOf(date))} ${day} ${monthNames[month - 1]}`;
}

export function parseTime(text) {
  const match = text.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function isCalendarDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text))) return false;
  // Date молча переносит 31 февраля на март, поэтому сверяем с исходной строкой.
  const date = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(text);
}
