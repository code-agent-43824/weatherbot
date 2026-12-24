import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createTaskTracker } from './task-tracker.js';
import { createNonOverlappingRunner } from './non-overlapping-runner.js';
import {
  callTelegram,
  choiceKeyboard,
  isChatRefusal,
  locationButton,
  registerBotCommands,
  resetCancelText,
  resetConfirmText,
  resetKeyboard,
  sendMessage,
  setupKeyboard,
} from './telegram.js';
import { requireBotToken } from './config.js';
import { nextRideDay, scenarioSendDecision, sendsAboutTomorrow } from './schedule.js';
import { migrateUserState } from './user-state.js';
import { describeDays, firstMissingStep, questions, setupSteps } from './setup-steps.js';
import { geocodeRussia, locateRussia } from './geocode.js';
import { collectWeather } from './weather.js';
import { evaluateDay, iceTempC } from './ride.js';
import { commuteMessage, commuteRoute, describeRides, formatTemp, tripMessage } from './message.js';
import { defaultTimezone, hhmmInTimezone, isoDateInTimezone } from './datetime.js';

const pollTimeoutSeconds = Number(process.env.POLL_TIMEOUT_SECONDS || 30);
const dataFile = process.env.DATA_FILE || './data/weatherbot.json';

let offset = 0;
let store = {
  users: {},
  forecastLogs: [],
  addressLogs: [],
};
let saveChain = Promise.resolve();
const maxForecastLogs = 500;

async function loadStore() {
  try {
    store = JSON.parse(await readFile(dataFile, 'utf8'));
    for (const user of Object.values(store.users || {})) migrateUserState(user);
    await saveStore();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await saveStore();
  }
}

function saveStore() {
  const data = JSON.stringify(store, null, 2);
  const tmpFile = `${dataFile}.tmp`;
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      await mkdir(dirname(dataFile), { recursive: true });
      // В файле адреса пользователей, поэтому он только для владельца. mode действует лишь
      // при создании, так что .tmp, оставшийся после аварии, сначала удаляем.
      await rm(tmpFile, { force: true });
      await writeFile(tmpFile, data, { mode: 0o600 });
      await rename(tmpFile, dataFile);
    });
  return saveChain;
}

function userState(tgId) {
  const key = String(tgId);
  store.users[key] ||= {
    tgId: key,
    setup: null,
    scenarios: [],
    nextScenarioId: 1,
    introShownAt: null,
    createdAt: new Date().toISOString(),
  };
  migrateUserState(store.users[key]);
  return store.users[key];
}

function startScenarioSetup(user, mode) {
  user.setup = { mode, step: setupSteps[mode][0], settings: {} };
}

function finishScenarioSetup(user) {
  const scenario = {
    id: user.nextScenarioId,
    mode: user.setup.mode,
    settings: user.setup.settings,
    stopped: false,
    lastSentDate: null,
    createdAt: new Date().toISOString(),
  };
  user.nextScenarioId += 1;
  user.scenarios.push(scenario);
  user.setup = null;
  return scenario;
}

function activeScenarios(user) {
  return user.scenarios.filter((scenario) => !scenario.stopped);
}

function scenarioById(user, rawId) {
  const id = Number(rawId);
  if (!Number.isInteger(id)) return null;
  return user.scenarios.find((scenario) => scenario.id === id) || null;
}

function formatScenario(scenario) {
  const { settings } = scenario;
  const label = scenario.mode === 'regular'
    ? `${commuteRoute(settings)}: ${describeRides(settings)}`
    : `поездка ${settings.base.city} → ${settings.destination.city}, ${settings.tripDate}`;
  return `${scenario.id}. ${label} — ${scenario.stopped ? 'остановлен' : `прогноз в ${settings.time}`}`;
}

function formatScenarioList(user) {
  if (!user.scenarios.length) return 'Сценариев пока нет. Нажмите Регулярный.';
  return ['Сценарии:', ...user.scenarios.map(formatScenario)].join('\n');
}

function introText() {
  return [
    '🏍️ WeatherBot помогает понять, стоит ли ехать на мотоцикле и не попадёте ли вы под дождь.',
    '',
    'Как это работает:',
    '• вы называете маршрут, дни и время выезда туда и обратно;',
    '• бот смотрит погоду на маршруте именно в эти часы;',
    '• присылает вывод: ехать, взять дождевик или лучше не ехать.',
    '',
    'Как начать:',
    '1. Нажмите Регулярный.',
    '2. Введите адреса, время выезда, дни и время, когда присылать прогноз.',
    '3. Бот сразу пришлёт первый прогноз, а затем будет писать по расписанию.',
    '',
    'Полезные команды:',
    '/forecast — получить прогноз сейчас',
    '/scenarios — показать все сценарии',
    '/edit — изменить время, дни, отношение к дождю и холоду',
    '/stop 2 — остановить сценарий №2',
    '/reset — удалить все сценарии',
    '/help — краткая справка',
    '/intro — снова показать это описание',
  ].join('\n');
}

function scenarioDateIsExpired(scenario, now = new Date()) {
  if (scenario.mode !== 'planned' || !scenario.settings?.tripDate) return false;
  const timezone = scenario.settings.timezone || defaultTimezone;
  return scenario.settings.tripDate < isoDateInTimezone(now, timezone);
}

async function cleanupExpiredScenarios(user, notify = false) {
  const expired = user.scenarios.filter((scenario) => scenarioDateIsExpired(scenario));
  if (!expired.length) return [];

  const expiredIds = new Set(expired.map((scenario) => scenario.id));
  user.scenarios = user.scenarios.filter((scenario) => !expiredIds.has(scenario.id));
  await saveStore();

  if (notify) {
    for (const scenario of expired) {
      if (shuttingDown) break;
      try {
        await sendMessage(
          user.tgId,
          `Плановая поездка ${scenario.id} на ${scenario.settings.tripDate} уже прошла, я удалил этот сценарий.`,
        );
      } catch (error) {
        console.error('expired notification failed:', user.tgId, scenario.id, error);
      }
    }
  }
  return expired;
}

function routePoints(from, to) {
  return [from, { lat: (from.lat + to.lat) / 2, lon: (from.lon + to.lon) / 2 }, to];
}

// Прогноз попадает в forecastLogs только после отправки: лог с потолком хранит историю
// доставленного, а не попыток. Сохраняет вызывающий, вместе со своей отметкой.
async function deliverForecast(chatId, user, scenario) {
  const entry = await buildForecast(user, scenario);
  await sendMessage(chatId, entry.message);
  store.forecastLogs.push(entry);
  if (store.forecastLogs.length > maxForecastLogs) {
    store.forecastLogs = store.forecastLogs.slice(-maxForecastLogs);
  }
  return entry;
}

async function buildForecast(user, scenario) {
  const { mode, settings } = scenario;
  const [from, to] = mode === 'regular' ? [settings.home, settings.office] : [settings.base, settings.destination];
  const weather = await collectWeather(routePoints(from, to), settings.timezone || defaultTimezone);
  if (weather.timezone) settings.timezone = weather.timezone;
  const timezone = settings.timezone || defaultTimezone;
  const now = new Date();
  const today = isoDateInTimezone(now, timezone);
  const entry = {
    tgId: user.tgId,
    scenarioId: scenario.id,
    mode,
    routeDistricts: { from: from.district, to: to.district },
    source: weather.source,
    createdAt: now.toISOString(),
  };
  if (mode === 'planned') {
    return { ...entry, date: settings.tripDate, message: tripMessage(scenario, weather, today) };
  }
  const day = nextRideDay(settings, now, timezone);
  const { rides, level, roof } = evaluateDay(weather, day, settings);
  const message = commuteMessage(scenario, { date: day.date, today, rides, level, roof });
  return { ...entry, date: day.date, level, rides, message };
}

const buttonCommands = {
  'Прогноз': '/forecast',
  'Сценарии': '/scenarios',
  'Регулярный': '/regular',
  'Изменить': '/edit',
  // Кнопки уже нет, но у старых пользователей она остаётся на экране до следующего ответа.
  'Поездка': '/planned',
  'Сброс': '/reset',
  'Помощь': '/help',
};

const tripsDisabledText = 'Поездки на выбранную дату временно отключены: по трём точкам на прямой дальнюю дорогу не оценить. Для ежедневного маршрута нажмите Регулярный.';

async function handleCommand(chatId, user, text) {
  text = buttonCommands[text] || text;
  // Команда прерывает правку сценария: всё подтверждённое уже сохранено.
  if (text.startsWith('/')) delete user.edit;
  if (user.resetAsked) {
    // Вопрос живёт до следующего сообщения: любой другой ответ его снимает.
    delete user.resetAsked;
    if (text === resetConfirmText) {
      user.setup = null;
      user.scenarios = [];
      user.nextScenarioId = 1;
      for (const log of ['forecastLogs', 'addressLogs']) {
        store[log] = (store[log] || []).filter((entry) => String(entry.tgId) !== String(user.tgId));
      }
    }
    await saveStore();
    if (text === resetConfirmText) {
      await sendMessage(chatId, 'Удалил сценарии и историю прогнозов. Можно заново добавить Регулярный.');
      return true;
    }
    if (text === resetCancelText) {
      await sendMessage(chatId, 'Ничего не удалил, всё осталось как было.');
      return true;
    }
  }
  const [command, arg] = text.split(/\s+/, 2);
  if (text === '/intro') {
    user.introShownAt = new Date().toISOString();
    await saveStore();
    await sendMessage(chatId, introText());
    return true;
  }
  if (text === '/start') {
    user.introShownAt = new Date().toISOString();
    await saveStore();
    await sendMessage(chatId, introText());
    return true;
  }
  if (text === '/help') {
    await sendMessage(chatId, [
      'Команды:',
      '/intro — как работает бот и как им пользоваться',
      'Регулярный — добавить маршрут дом → офис → дом',
      'Изменить — время, дни, отношение к дождю и холоду',
      'Сценарии — список сценариев',
      'Прогноз — прислать прогноз по активным сценариям',
      'Сброс — удалить все сценарии, бот переспросит',
      '',
      'Также работают slash-команды:',
      '/regular, /edit, /scenarios, /forecast, /reset',
      '/edit 2 — изменить сценарий 2',
      '/forecast 2 — прогноз по сценарию 2',
      '/stop — остановить отправки по всем сценариям',
      '/stop 2 — остановить сценарий 2',
    ].join('\n'));
    return true;
  }
  if (text === '/regular') {
    startScenarioSetup(user, 'regular');
    await saveStore();
    await askSetupStep(chatId, user);
    return true;
  }
  if (text === '/planned') {
    await sendMessage(chatId, tripsDisabledText);
    return true;
  }
  if (command === '/edit') {
    await startEdit(chatId, user, arg);
    return true;
  }
  if (text === '/scenarios') {
    await sendMessage(chatId, formatScenarioList(user));
    return true;
  }
  if (command === '/stop') {
    if (arg) {
      const scenario = scenarioById(user, arg);
      if (!scenario) {
        await sendMessage(chatId, 'Не нашёл сценарий с таким номером. Проверьте /scenarios.');
        return true;
      }
      scenario.stopped = true;
      await saveStore();
      await sendMessage(chatId, `Остановил сценарий ${scenario.id}. Настройки сохранил.`);
      return true;
    }
    for (const scenario of user.scenarios) scenario.stopped = true;
    await saveStore();
    await sendMessage(chatId, 'Остановил отправки по всем сценариям. Настройки сохранил.');
    return true;
  }
  if (text === '/reset') {
    user.resetAsked = true;
    await saveStore();
    await sendMessage(
      chatId,
      'Удалить все сценарии, незаконченную настройку и историю ваших прогнозов? Вернуть их не получится.',
      { reply_markup: resetKeyboard() },
    );
    return true;
  }
  if (command === '/forecast') {
    const scenarios = arg ? [scenarioById(user, arg)].filter(Boolean) : activeScenarios(user);
    if (arg && !scenarios.length) {
      await sendMessage(chatId, 'Не нашёл сценарий с таким номером. Проверьте /scenarios.');
      return true;
    }
    if (!scenarios.length) {
      await sendMessage(chatId, 'Сначала настройте Регулярный.');
      return true;
    }
    if (scenarios.length > 1) await sendMessage(chatId, `Сейчас пришлю ${scenarios.length} прогноз(а) по активным сценариям.`);
    for (const scenario of scenarios) {
      if (shuttingDown) break;
      await deliverForecast(chatId, user, scenario);
      await saveStore();
    }
    return true;
  }
  return false;
}

const addressQuestions = {
  home: 'Введите домашний адрес в России или отправьте геопозицию. Сохраню только район, город и примерные координаты.',
  office: 'Теперь введите адрес офиса или отправьте геопозицию: скрепка → «Геопозиция», там можно выбрать точку на карте.',
};

async function askSetupStep(chatId, user, intro = '') {
  const { step } = user.setup;
  const text = questions[step]?.ask || addressQuestions[step];
  await sendMessage(chatId, [intro, text].filter(Boolean).join('\n'), {
    // У личного чата id положительный.
    reply_markup: setupKeyboard(questions[step]?.options || (chatId > 0 ? [[locationButton]] : [])),
  });
}

async function handleSetup(chatId, user, text, location) {
  if (!user.setup) return false;
  if (user.setup.mode === 'planned') {
    // Настройка начата до отключения поездок: закончить её уже нельзя.
    user.setup = null;
    await saveStore();
    await sendMessage(chatId, tripsDisabledText);
    return true;
  }
  const { step, settings } = user.setup;
  let intro = '';

  if (addressQuestions[step]) {
    const address = location ? await locateRussia(location) : await geocodeRussia(text);
    if (!address) {
      await sendMessage(chatId, location
        ? 'Не нашёл это место в России. Отправьте другую точку или напишите адрес.'
        : 'Не нашёл такой адрес в России. Попробуйте уточнить: город, улица, дом.');
      return true;
    }
    settings[step] = address.place;
    intro = `${step === 'home' ? 'Дом' : 'Офис'}: ${address.label}`;
  } else {
    const { value, error } = questions[step].parse(text, settings);
    if (error) {
      await sendMessage(chatId, error, { reply_markup: setupKeyboard(questions[step].options) });
      return true;
    }
    settings[step] = value;
  }

  const next = firstMissingStep(user.setup);
  if (next) {
    user.setup.step = next;
    await saveStore();
    await askSetupStep(chatId, user, intro);
    return true;
  }
  await finishSetup(chatId, user);
  return true;
}

async function finishSetup(chatId, user) {
  const scenario = finishScenarioSetup(user);
  await saveStore();
  await sendMessage(chatId, [
    'Готово.',
    formatScenario(scenario),
    `Не любите холод или, наоборот, едете и в дождь — настройте пороги: /edit ${scenario.id}`,
    'Сейчас пришлю прогноз.',
  ].join('\n'));
  try {
    const { date } = await deliverForecast(chatId, user, scenario);
    const today = isoDateInTimezone(new Date(), scenario.settings.timezone || defaultTimezone);
    // Первый прогноз заменяет сегодняшнюю отправку, только если она была бы о том же дне.
    if (date !== today || !sendsAboutTomorrow(scenario.settings)) scenario.lastSentDate = today;
    await saveStore();
  } catch (error) {
    console.error('initial forecast failed:', user.tgId, scenario.id, error);
    await sendMessage(chatId, 'Сценарий сохранён, но предварительный прогноз сейчас не собрался. Я попробую снова по расписанию.');
  }
}

const editMenu = {
  'Время и дни поездок': 'outTime',
  'Время прогноза': 'time',
  'Дождь': 'raincoat',
  'Холод': 'minTemp',
};
const editDoneText = 'Готово';
// Время туда, обратно и дни зависят друг от друга, поэтому меняются вместе.
const rideSteps = ['outTime', 'backTime', 'days'];

async function startEdit(chatId, user, arg) {
  const regular = user.scenarios.filter((scenario) => scenario.mode === 'regular');
  const scenario = arg ? scenarioById(user, arg) : regular[0];
  if (!scenario) {
    await sendMessage(chatId, arg
      ? 'Не нашёл сценарий с таким номером. Проверьте /scenarios.'
      : 'Сначала настройте Регулярный.');
    return;
  }
  if (scenario.mode !== 'regular') {
    await sendMessage(chatId, 'Поездку на дату изменить нельзя: такие поездки временно отключены. Эта доживёт до своей даты.');
    return;
  }
  if (!arg && regular.length > 1) {
    await sendMessage(chatId, `Какой сценарий изменить? Напишите, например, /edit ${scenario.id}\n${formatScenarioList(user)}`);
    return;
  }
  user.edit = { scenarioId: scenario.id, step: scenario.settings.ridesAssumed ? 'outTime' : 'menu', draft: {} };
  await saveStore();
  await askEditStep(chatId, user, scenario);
}

function editValues({ outTime, backTime, time, raincoat, minTemp }) {
  return {
    outTime,
    backTime,
    time,
    raincoat: raincoat ? 'еду в дождевике' : 'не хочу мокнуть',
    minTemp: minTemp > iceTempC ? `не ехать ниже ${formatTemp(minTemp)}` : 'не ехать только при риске гололёда',
  };
}

function editSummary(scenario) {
  const { raincoat, minTemp } = editValues(scenario.settings);
  return [formatScenario(scenario), `Дождь: ${raincoat}.`, `Холод: ${minTemp}.`].join('\n');
}

async function askEditStep(chatId, user, scenario) {
  const { step } = user.edit;
  if (step === 'menu') {
    const [rides, ...rest] = Object.keys(editMenu);
    await sendMessage(chatId, `${editSummary(scenario)}\n\nЧто изменить?`, {
      reply_markup: choiceKeyboard([[rides], rest, [editDoneText]]),
    });
    return;
  }
  const current = { days: describeDays(scenario.settings.days), ...editValues(scenario.settings) }[step];
  await sendMessage(chatId, `Сейчас: ${current}. ${questions[step].ask}`, {
    reply_markup: choiceKeyboard(questions[step].options),
  });
}

async function handleEdit(chatId, user, text) {
  if (!user.edit) return false;
  const scenario = scenarioById(user, user.edit.scenarioId);
  if (!scenario) {
    delete user.edit;
    return false;
  }
  const { step, draft } = user.edit;
  if (step === 'menu') {
    if (text === editDoneText) {
      delete user.edit;
      await saveStore();
      await sendMessage(chatId, 'Сохранил, следующий прогноз будет с этими настройками.');
      return true;
    }
    user.edit.step = editMenu[text] || 'menu';
  } else {
    const { value, error } = questions[step].parse(text, { ...scenario.settings, ...draft });
    if (error) {
      await sendMessage(chatId, error, { reply_markup: choiceKeyboard(questions[step].options) });
      return true;
    }
    draft[step] = value;
    const next = rideSteps[rideSteps.indexOf(step) + 1];
    if (rideSteps.includes(step) && next) {
      user.edit.step = next;
    } else {
      const wroteAboutToday = !sendsAboutTomorrow(scenario.settings);
      Object.assign(scenario.settings, draft);
      // Утром написали о сегодняшнем дне, вечерняя отправка — уже о завтрашнем.
      if (wroteAboutToday && sendsAboutTomorrow(scenario.settings)) scenario.lastSentDate = null;
      if (step === 'days') delete scenario.settings.ridesAssumed;
      user.edit = { scenarioId: scenario.id, step: 'menu', draft: {} };
    }
  }
  await saveStore();
  await askEditStep(chatId, user, scenario);
  return true;
}

async function handleMessage(update) {
  const message = update.message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.type;
  const tgId = message?.from?.id;
  const text = message?.text?.trim();
  const location = message?.location;
  if (!chatId || !tgId || !(text || location)) return;

  const user = userState(tgId);
  await cleanupExpiredScenarios(user, true);
  if (chatType === 'private' && !user.introShownAt && text !== '/intro' && text !== '/start') {
    user.introShownAt = new Date().toISOString();
    await saveStore();
    await sendMessage(chatId, introText());
  }
  if (location) {
    const awaited = !user.edit && addressQuestions[user.setup?.step];
    if (awaited && await handleSetup(chatId, user, '', location)) return;
    await sendMessage(chatId, 'Геопозиция нужна только вместо адреса, когда вы добавляете маршрут: нажмите Регулярный.');
    return;
  }
  if (await handleCommand(chatId, user, text)) return;
  if (await handleEdit(chatId, user, text)) return;
  if (await handleSetup(chatId, user, text)) return;
  await sendMessage(chatId, 'Не понял. Добавить маршрут — Регулярный, справка — Помощь.');
}

let pollController = null;
const tasks = createTaskTracker();

async function pollOnce() {
  pollController = new AbortController();
  let updates;
  try {
    updates = await callTelegram('getUpdates', {
      offset,
      timeout: pollTimeoutSeconds,
      allowed_updates: ['message'],
    }, { signal: pollController.signal });
  } finally {
    pollController = null;
  }

  for (const update of updates) {
    if (shuttingDown) break;
    offset = update.update_id + 1;
    try {
      await handleMessage(update);
    } catch (error) {
      console.error('message failed:', error);
      const chatId = update.message?.chat?.id;
      if (chatId) await sendMessage(chatId, 'Не смог обработать запрос. Попробуйте ещё раз чуть позже.');
    }
  }
}

async function sendScheduledForecasts() {
  for (const user of Object.values(store.users)) {
    if (shuttingDown) return;
    migrateUserState(user);
    try {
      await cleanupExpiredScenarios(user, true);
    } catch (error) {
      console.error('expired cleanup failed:', user.tgId, error);
    }
    for (const scenario of activeScenarios(user)) {
      if (shuttingDown) return;
      const timezone = scenario.settings?.timezone || defaultTimezone;
      const now = new Date();
      const today = isoDateInTimezone(now, timezone);
      const decision = scenarioSendDecision(scenario, today, hhmmInTimezone(now, timezone));
      if (decision === 'wait' || decision === 'done') continue;
      if (decision === 'skip') {
        console.error('scheduled window missed:', user.tgId, scenario.id, scenario.settings.time);
        scenario.lastSentDate = today;
        await saveStore();
        continue;
      }
      try {
        await deliverForecast(user.tgId, user, scenario);
        scenario.lastSentDate = today;
        await saveStore();
      } catch (error) {
        console.error('scheduled forecast failed:', user.tgId, scenario.id, error);
        if (isChatRefusal(error)) {
          scenario.lastSentDate = today;
          await saveStore();
        }
      }
    }
  }
}

const runScheduledForecasts = createNonOverlappingRunner(sendScheduledForecasts);

async function cleanupAllExpiredScenarios() {
  for (const user of Object.values(store.users)) {
    if (shuttingDown) return;
    migrateUserState(user);
    try {
      await cleanupExpiredScenarios(user, true);
    } catch (error) {
      console.error('startup expired cleanup failed:', user.tgId, error);
    }
  }
}

let shuttingDown = false;

async function main() {
  requireBotToken();
  await loadStore();
  console.log('WeatherBot started');

  let schedulerInterval;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, draining work…`);
    clearInterval(schedulerInterval);
    pollController?.abort();
    try {
      await tasks.close();
      await saveStore();
    } catch (error) {
      console.error('saveStore on shutdown failed:', error);
    }
    console.log('WeatherBot stopped');
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  try {
    await tasks.run(registerBotCommands);
  } catch (error) {
    console.error('command registration failed:', error);
  }
  await tasks.run(cleanupAllExpiredScenarios);
  if (shuttingDown) return;
  schedulerInterval = setInterval(() => tasks.run(runScheduledForecasts).catch((error) => console.error(error)), 30_000);
  while (true) {
    if (shuttingDown) break;
    try {
      await tasks.run(pollOnce);
    } catch (error) {
      if (shuttingDown) break;
      console.error(error);
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

main();
