import { isCalendarDate, minutesOfDay, parseTime, weekdayName } from './datetime.js';
import { iceTempC, raincoatLimitMm, rideMinutes } from './ride.js';

// Порядок вопросов настройки; имя шага — это и поле в settings.
export const setupSteps = {
  regular: ['home', 'office', 'outTime', 'backTime', 'days', 'time'],
  planned: ['base', 'tripDate', 'destination', 'time'],
};

export const workdays = [1, 2, 3, 4, 5];
const everyDay = [1, 2, 3, 4, 5, 6, 7];
const maxMinTempC = 25;

const isTime = (value) => parseTime(String(value ?? '')) !== null;
const isDays = (value) => Array.isArray(value) && value.length > 0 && value.every((day) => everyDay.includes(day));

const isFilled = {
  time: isTime,
  outTime: isTime,
  backTime: isTime,
  days: isDays,
  tripDate: isCalendarDate,
};

export function firstMissingStep({ mode, settings }) {
  return (setupSteps[mode] || []).find((step) => !(isFilled[step] || Boolean)(settings?.[step])) || null;
}

function parseDays(text) {
  const words = text.toLowerCase().split(/[\s,;]+/).filter(Boolean);
  if (words.join(' ') === 'будни') return workdays;
  if (words.join(' ') === 'каждый день') return everyDay;
  const days = words.map((word) => everyDay.find((day) => weekdayName(day) === word));
  if (!days.length || days.includes(undefined)) return null;
  return [...new Set(days)].sort((a, b) => a - b);
}

export function describeDays(days) {
  if (days.length === everyDay.length) return 'каждый день';
  if (days.join() === workdays.join()) return 'по будням';
  return days.map(weekdayName).join(', ');
}

const timeError = 'Не понял время. Формат: 08:30.';
const parseTimeAnswer = (text) => {
  const value = parseTime(text);
  return value ? { value } : { error: timeError };
};

/**
 * Вопросы с ответом текстом: ask — что спросить, options — кнопки с готовыми ответами,
 * parse(text, settings) возвращает { value } или { error }.
 */
export const questions = {
  outTime: {
    ask: 'Во сколько вы выезжаете из дома? Выберите или напишите время, например 08:30.',
    options: [['07:00', '08:00', '09:00', '10:00']],
    parse: parseTimeAnswer,
  },
  backTime: {
    ask: 'Во сколько выезжаете обратно? Выберите или напишите время, например 18:30.',
    options: [['17:00', '18:00', '19:00', '20:00']],
    parse: (text, settings) => {
      const answer = parseTimeAnswer(text);
      if (answer.error) return answer;
      return minutesOfDay(answer.value) < minutesOfDay(settings.outTime) + rideMinutes
        ? { error: `Обратный выезд должен быть хотя бы на час позже утреннего, в ${settings.outTime}. Напишите другое время.` }
        : answer;
    },
  },
  days: {
    ask: 'В какие дни вы ездите? Выберите или перечислите через пробел, например: пн ср пт.',
    options: [['Будни', 'Каждый день']],
    parse: (text) => {
      const value = parseDays(text);
      return value ? { value } : { error: 'Не понял дни. Выберите «Будни», «Каждый день» или напишите, например: пн ср пт.' };
    },
  },
  time: {
    ask: 'Во сколько присылать прогноз? Формат 07:30. Утром — на сегодня, вечером — на завтра.',
    options: [['07:00', '07:30', '20:00', '21:00']],
    parse: parseTimeAnswer,
  },
  raincoat: {
    ask: `Как относитесь к дождю? Кто едет в дождевике, тому бот отсоветует поездку только при вероятном дожде сильнее ${String(raincoatLimitMm).replace('.', ',')} мм в час.`,
    options: [['Не хочу мокнуть', 'Еду в дождевике']],
    parse: (text) => {
      const value = { 'не хочу мокнуть': false, 'еду в дождевике': true }[text.toLowerCase()];
      return value === undefined ? { error: 'Выберите «Не хочу мокнуть» или «Еду в дождевике».' } : { value };
    },
  },
  minTemp: {
    ask: `Ниже какой температуры не ехать? Целое число от ${iceTempC} до ${maxMinTempC}. При +${iceTempC} °C и ниже бот не советует ехать всегда: возможен гололёд.`,
    options: [['3', '5', '10', '15']],
    parse: (text) => {
      const value = /^\+?\d{1,2}$/.test(text) ? Number(text) : null;
      return value !== null && value >= iceTempC && value <= maxMinTempC
        ? { value }
        : { error: `Нужно целое число от ${iceTempC} до ${maxMinTempC}.` };
    },
  },
};

// Что бот думает о поездках старых сценариев, пока человек не ответил. Выезд не раньше утренней
// отправки прогноза: иначе он приходил бы, когда человек по нашему предположению уже в дороге.
export function assumedRides(time) {
  const sent = minutesOfDay(time);
  const hour = sent >= 8 * 60 && sent < 12 * 60 ? Math.floor(sent / 60) + 1 : 8;
  return { outTime: `${String(hour).padStart(2, '0')}:00`, backTime: '18:00', days: [...workdays], ridesAssumed: true };
}
