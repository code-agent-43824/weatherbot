import { parseDate, parseTime } from './datetime.js';

const setupSteps = {
  regular: ['home', 'office', 'time'],
  planned: ['base', 'tripDate', 'destination', 'time'],
};

// Дату и время проверяем теми же правилами, что и ввод: раньше бот принимал и 31.02.2027.
const parsers = { time: parseTime, tripDate: parseDate };

function firstMissingStep({ mode, settings }) {
  return (setupSteps[mode] || []).find((step) => (
    parsers[step] ? !parsers[step](String(settings?.[step] ?? '')) : !settings?.[step]
  )) || null;
}

// Незаконченный сценарий числится активным, но не отправится никогда. Возвращаем его
// в настройку вместе с тем, что пользователь уже ввёл.
function returnUnfinishedToSetup(user) {
  user.scenarios = user.scenarios.filter((scenario) => {
    const step = firstMissingStep(scenario);
    if (!step) return true;
    const settings = scenario.settings || {};
    if (!user.setup) {
      user.setup = { mode: scenario.mode, step, settings };
      return false;
    }
    // Идёт другая настройка: сценарий убираем, только если в ней есть всё, что было в нём.
    const covered = user.setup.mode === scenario.mode
      && Object.keys(settings).every((key) => Object.hasOwn(user.setup.settings, key));
    return !covered;
  });
}

export function migrateUserState(user) {
  if (!Array.isArray(user.scenarios)) user.scenarios = [];
  if (!Object.hasOwn(user, 'introShownAt')) {
    user.introShownAt = user.createdAt || new Date().toISOString();
  }
  if (!Number.isInteger(user.nextScenarioId) || user.nextScenarioId < 1) {
    user.nextScenarioId = user.scenarios.reduce((max, scenario) => Math.max(max, Number(scenario.id) || 0), 0) + 1;
  }
  if (user.setup && !user.setup.settings) {
    user.setup = {
      mode: user.mode || 'regular',
      step: user.setup.step,
      settings: user.settings || {},
    };
  }
  if (user.mode && user.settings && !user.scenarios.length) {
    user.scenarios.push({
      id: user.nextScenarioId,
      mode: user.mode,
      settings: user.settings,
      stopped: Boolean(user.stopped),
      lastSentDate: user.lastSentDate || null,
      createdAt: user.createdAt || new Date().toISOString(),
    });
    user.nextScenarioId += 1;
  }
  delete user.mode;
  delete user.settings;
  delete user.stopped;
  delete user.lastSentDate;
  returnUnfinishedToSetup(user);
}
