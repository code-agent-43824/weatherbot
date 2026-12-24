import { assumedRides, firstMissingStep } from './setup-steps.js';

// Старым сценариям, готовым по прежним меркам, часы и дни поездок подставляем сами. До
// returnUnfinishedToSetup: без них все живые сценарии ушли бы обратно в настройку.
function fillAssumedRides(user) {
  for (const scenario of user.scenarios) {
    if (scenario.mode !== 'regular' || !scenario.settings) continue;
    const rides = assumedRides(scenario.settings.time);
    if (firstMissingStep({ mode: 'regular', settings: { ...scenario.settings, ...rides } })) continue;
    if (firstMissingStep(scenario)) Object.assign(scenario.settings, rides);
  }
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
  fillAssumedRides(user);
  returnUnfinishedToSetup(user);
}
