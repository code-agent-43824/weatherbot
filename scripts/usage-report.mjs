// Обезличенная сводка об использовании бота по его JSON-хранилищу и снимкам.
//
//   node usage-report.mjs /var/lib/weatherbot
//   node usage-report.mjs weatherbot.json [снимок.json ...]
//
// Только чтение. В вывод не попадают Telegram ID, адреса, районы, города и тексты.
// Файл намеренно не импортирует ничего из src/: его копируют на сервер и запускают
// отдельно от установленной версии бота.
import { realpathSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const storeName = 'weatherbot.json';
export const logCap = 500; // maxForecastLogs в src/bot.js; журнал адресов старых релизов обрезался так же
const minute = 60_000;
// До релиза после 65583a6 неудачная отправка писала запись на каждом тике планировщика.
const retryGapMs = 3 * minute;
const failedSeriesLength = 3;
// Окно догона в src/schedule.js плюс время на сбор погоды.
export const scheduledWindowMinutes = 65;
const firstForecastMs = 5 * minute;
const staleDays = 2;
const fallbackTimezone = 'Europe/Moscow';

export const setupSteps = {
  home: 'адрес дома',
  office: 'адрес офиса',
  outTime: 'время выезда',
  backTime: 'время обратного выезда',
  days: 'дни поездок',
  base: 'адрес отправления',
  tripDate: 'дата поездки',
  destination: 'адрес назначения',
  time: 'время отправки',
};

// Через сколько дней после отправки должна быть следующая: бот пишет только о днях поездок.
// Старым сценариям без дней — каждый день.
function longestPause(days) {
  if (!days?.length) return 1;
  return Math.max(...days.map((day, i) => (days[i + 1] ?? days[0] + 7) - day));
}

const forecastKinds = {
  first: 'первый, сразу после настройки',
  scheduled: 'по расписанию',
  manual: 'по запросу',
  unknown: 'не определить (сценарий уже удалён)',
};

function localDay(ms, timezone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(ms);
}

function localMinutes(ms, timezone) {
  const [hours, minutes] = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(ms).split(':').map(Number);
  return hours * 60 + minutes;
}

function clockMinutes(time) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(time));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function countBy(items, keyOf) {
  const counts = {};
  for (const item of items) {
    const key = keyOf(item);
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

function usersOf(store) {
  return Object.values(store.users || {});
}

function mergeLogs(stores, field, keyOf) {
  const merged = new Map();
  for (const store of stores) {
    for (const entry of store[field] || []) {
      if (Number.isNaN(Date.parse(entry.createdAt))) continue;
      merged.set(keyOf(entry), { ...entry, at: Date.parse(entry.createdAt) });
    }
  }
  return [...merged.values()].sort((a, b) => a.at - b.at);
}

function coverage(sources, field) {
  const files = sources
    .map(({ name, store }) => {
      const times = (store[field] || []).map((entry) => Date.parse(entry.createdAt)).filter(Number.isFinite);
      return {
        name,
        count: times.length,
        from: times.length ? times.reduce((a, b) => Math.min(a, b)) : null,
        to: times.length ? times.reduce((a, b) => Math.max(a, b)) : null,
        // Ровно потолок — старые записи уже вытеснены; больше потолка — файл старше него.
        truncated: times.length === logCap,
      };
    });
  const gaps = [];
  let knownTo = null;
  for (const file of files.filter((item) => item.count).sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (file.truncated && knownTo !== null && file.from > knownTo) gaps.push({ from: knownTo, to: file.from });
    knownTo = Math.max(knownTo ?? file.to, file.to);
  }
  return { files, gaps };
}

// Номера сценариев после /reset начинаются заново, поэтому сценарий записи — это самый
// поздний из созданных до неё с тем же номером и видом.
function collectScenarios(stores) {
  const scenarios = new Map();
  for (const store of stores) {
    for (const user of usersOf(store)) {
      for (const scenario of user.scenarios || []) {
        const created = Date.parse(scenario.createdAt);
        if (Number.isNaN(created)) continue;
        const key = `${user.tgId}|${scenario.id}|${scenario.createdAt}`;
        if (!scenarios.has(key)) scenarios.set(key, { ...scenario, tgId: String(user.tgId), created, key });
      }
    }
  }
  return [...scenarios.values()].sort((a, b) => b.created - a.created);
}

function collapseRetries(logs) {
  const lastSeries = new Map();
  const series = [];
  for (const entry of logs) {
    const key = `${entry.tgId}|${entry.scenarioId}|${entry.mode}|${entry.date}`;
    const previous = lastSeries.get(key);
    if (previous && entry.at - previous.lastAt <= retryGapMs) {
      previous.lastAt = entry.at;
      previous.length += 1;
      continue;
    }
    const next = { ...entry, lastAt: entry.at, length: 1 };
    lastSeries.set(key, next);
    series.push(next);
  }
  return series;
}

function classifyForecasts(forecasts, scenarios) {
  const seenFirst = new Set();
  const seenScheduled = new Set();
  return forecasts.map((forecast) => {
    const scenario = scenarios.find((item) => item.tgId === String(forecast.tgId)
      && item.id === forecast.scenarioId
      && item.mode === forecast.mode
      && item.created <= forecast.at);
    const timezone = scenario?.settings?.timezone || fallbackTimezone;
    const day = localDay(forecast.at, timezone);
    const kindOf = () => {
      if (!scenario) return 'unknown';
      if (forecast.at - scenario.created <= firstForecastMs && !seenFirst.has(scenario.key)) {
        seenFirst.add(scenario.key);
        return 'first';
      }
      const scheduled = clockMinutes(scenario.settings?.time);
      const late = localMinutes(forecast.at, timezone) - scheduled;
      const slot = `${scenario.key}|${day}`;
      if (scheduled !== null && late >= 0 && late <= scheduledWindowMinutes
        && day !== localDay(scenario.created, timezone) && !seenScheduled.has(slot)) {
        seenScheduled.add(slot);
        return 'scheduled';
      }
      return 'manual';
    };
    return { ...forecast, day, kind: kindOf() };
  });
}

/**
 * sources — [{ name, store }]: первым текущее хранилище, дальше снимки в любом порядке.
 * Текущее состояние берётся только из первого, история — из всех.
 */
export function buildUsageReport(sources, now = Date.now()) {
  const stores = sources.map((source) => source.store);
  const current = stores[0];
  const forecastLogs = mergeLogs(stores, 'forecastLogs', (entry) => `${entry.tgId}|${entry.scenarioId}|${entry.createdAt}`);
  const addressLogs = mergeLogs(stores, 'addressLogs', (entry) => `${entry.tgId}|${entry.createdAt}|${entry.input}`);
  const scenarios = collectScenarios(stores);
  const series = collapseRetries(forecastLogs);
  // Серия повторов — признак недоставки, например бот заблокирован: пользованием не считается.
  const failed = series.filter((item) => item.length >= failedSeriesLength);
  const forecasts = classifyForecasts(series.filter((item) => item.length < failedSeriesLength), scenarios);

  const users = new Map();
  for (const store of [...stores].reverse()) {
    for (const user of usersOf(store)) users.set(String(user.tgId), user);
  }

  const created = new Set([...scenarios.map((item) => item.tgId), ...forecastLogs.map((item) => String(item.tgId))]);
  const addressed = new Set([...created, ...addressLogs.map((item) => String(item.tgId))]);
  const started = new Set(addressed);
  for (const store of stores) {
    for (const user of usersOf(store)) {
      // nextScenarioId растёт только при создании сценария и переживает удаление поездки.
      if (user.nextScenarioId > 1) for (const set of [created, addressed, started]) set.add(String(user.tgId));
      if (user.setup) started.add(String(user.tgId));
      if (Object.keys(user.setup?.settings || {}).length) addressed.add(String(user.tgId));
    }
  }

  const currentUsers = usersOf(current);
  const currentScenarios = currentUsers.flatMap((user) => user.scenarios || []);
  const active = currentScenarios.filter((scenario) => !scenario.stopped);
  const isStale = (scenario) => {
    const lastMark = Date.parse(scenario.lastSentDate || scenario.createdAt);
    return Number.isFinite(lastMark) && now - lastMark > (staleDays + longestPause(scenario.settings?.days)) * 24 * 60 * minute;
  };

  const daysPerUser = new Map();
  for (const forecast of forecasts) {
    const tgId = String(forecast.tgId);
    if (!daysPerUser.has(tgId)) daysPerUser.set(tgId, new Set());
    daysPerUser.get(tgId).add(forecast.day);
  }
  const dayCounts = [...daysPerUser.values()].map((days) => days.size);
  const manualUsers = new Set(forecasts.filter((item) => item.kind === 'manual').map((item) => item.tgId));

  return {
    now,
    forecastCoverage: coverage(sources, 'forecastLogs'),
    addressCoverage: coverage(sources, 'addressLogs'),
    funnel: {
      wrote: users.size,
      started: started.size,
      addressed: addressed.size,
      created: created.size,
      hasScenario: currentUsers.filter((user) => user.scenarios?.length).length,
      hasActive: currentUsers.filter((user) => user.scenarios?.some((scenario) => !scenario.stopped)).length,
    },
    arrivals: countBy(
      [...users.values()].filter((user) => Number.isFinite(Date.parse(user.createdAt))),
      (user) => localDay(Date.parse(user.createdAt), fallbackTimezone).slice(0, 7),
    ),
    unfinishedSetup: countBy(
      currentUsers.filter((user) => user.setup),
      (user) => (Object.hasOwn(setupSteps, user.setup.step) ? setupSteps[user.setup.step] : 'другой шаг'),
    ),
    scenarios: {
      total: currentScenarios.length,
      regular: currentScenarios.filter((scenario) => scenario.mode === 'regular').length,
      planned: currentScenarios.filter((scenario) => scenario.mode === 'planned').length,
      stopped: currentScenarios.length - active.length,
      stale: active.filter(isStale).length,
      hours: countBy(
        active.filter((scenario) => clockMinutes(scenario.settings?.time) !== null),
        (scenario) => `${String(Math.floor(clockMinutes(scenario.settings.time) / 60)).padStart(2, '0')}:00`,
      ),
    },
    forecasts: {
      records: forecastLogs.length,
      total: forecasts.length,
      kinds: countBy(forecasts, (item) => item.kind),
      modes: countBy(forecasts, (item) => (item.mode === 'regular' ? 'regular' : 'planned')),
      months: Object.entries(countBy(forecasts, (item) => item.day.slice(0, 7))).map(([month, count]) => ({
        month,
        count,
        users: new Set(forecasts.filter((item) => item.day.startsWith(month)).map((item) => item.tgId)).size,
      })),
      users: daysPerUser.size,
      manualUsers: manualUsers.size,
      failedSeries: failed.length,
      failedRecords: failed.reduce((sum, item) => sum + item.length, 0),
      failedUsers: new Set(failed.map((item) => item.tgId)).size,
    },
    retention: {
      '1 день': dayCounts.filter((days) => days === 1).length,
      '2–7 дней': dayCounts.filter((days) => days >= 2 && days <= 7).length,
      '8–30 дней': dayCounts.filter((days) => days >= 8 && days <= 30).length,
      'больше 30 дней': dayCounts.filter((days) => days > 30).length,
    },
    addresses: {
      total: addressLogs.length,
      exact: addressLogs.filter((entry) => entry.exactHouse).length,
    },
  };
}

function formatCoverage(title, { files, gaps }) {
  const day = (ms) => localDay(ms, fallbackTimezone);
  return [
    title,
    ...files.map((file) => {
      if (!file.count) return `  ${file.name}: записей нет`;
      const note = file.truncated ? ' — потолок, более ранние записи вытеснены' : '';
      return `  ${file.name}: ${day(file.from)} … ${day(file.to)}, записей ${file.count}${note}`;
    }),
    ...gaps.map((gap) => `  ! пробел в истории: ${day(gap.from)} … ${day(gap.to)}`),
  ];
}

function formatCounts(counts) {
  const entries = Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length ? entries.map(([key, count]) => `  ${key}: ${count}`) : ['  нет'];
}

export function formatUsageReport(report) {
  const { funnel, scenarios, forecasts, addresses } = report;
  return [
    `Сводка об использовании WeatherBot на ${localDay(report.now, fallbackTimezone)}`,
    '',
    ...formatCoverage('ИСТОРИЯ ПРОГНОЗОВ', report.forecastCoverage),
    ...formatCoverage('ИСТОРИЯ АДРЕСОВ', report.addressCoverage),
    '',
    'ПУТЬ ПОЛЬЗОВАТЕЛЯ (человек; шаги настройки — не меньше указанного)',
    `  написали боту: ${funnel.wrote}`,
    `  начали настройку: ${funnel.started}`,
    `  ввели распознанный адрес: ${funnel.addressed}`,
    `  создали сценарий: ${funnel.created}`,
    `  имеют сценарий сейчас: ${funnel.hasScenario}`,
    `  из них с активной отправкой: ${funnel.hasActive}`,
    '',
    'КОГДА ПРИШЛИ (месяц первого сообщения)',
    ...formatCounts(report.arrivals),
    '',
    'НЕ ЗАКОНЧИЛИ НАСТРОЙКУ (на чём стоят сейчас)',
    ...formatCounts(report.unfinishedSetup),
    '',
    'СЦЕНАРИИ СЕЙЧАС',
    `  всего: ${scenarios.total} (регулярных ${scenarios.regular}, поездок ${scenarios.planned})`,
    `  остановлены: ${scenarios.stopped}`,
    `  активны, но без отметки об отправке больше ${staleDays} дней: ${scenarios.stale}`,
    '  час отправки активных:',
    ...formatCounts(scenarios.hours).map((line) => `  ${line}`),
    '',
    'ПРОГНОЗЫ (старые записи доставку не подтверждают)',
    `  всего: ${forecasts.total} (записей ${forecasts.records}, повторы склеены, неудачные отправки ниже отдельно)`,
    `  регулярных: ${forecasts.modes.regular || 0}, для поездок: ${forecasts.modes.planned || 0}`,
    '  откуда взялись (оценка по времени):',
    ...Object.entries(forecastKinds).map(([kind, label]) => `    ${label}: ${forecasts.kinds[kind] || 0}`),
    `  запрашивали прогноз сами: ${forecasts.manualUsers} чел.`,
    '  по месяцам:',
    ...(forecasts.months.length
      ? forecasts.months.map((item) => `    ${item.month}: ${item.count}, человек ${item.users}`)
      : ['    нет']),
    `  похоже на неудачную отправку: серий ${forecasts.failedSeries}, записей ${forecasts.failedRecords}, человек ${forecasts.failedUsers}`,
    '',
    `СКОЛЬКО ДНЕЙ ПОЛЬЗОВАЛИСЬ (дни с прогнозом, человек: ${forecasts.users})`,
    ...Object.entries(report.retention).map(([label, count]) => `  ${label}: ${count}`),
    '',
    'АДРЕСА (журнал вели только старые релизы)',
    `  распознано: ${addresses.total}, из них с точностью до дома: ${addresses.exact}`,
  ].join('\n');
}

async function expandPaths(paths) {
  if (paths.length !== 1 || !(await stat(paths[0])).isDirectory()) return paths;
  const names = await readdir(paths[0]);
  if (!names.includes(storeName)) throw new Error(`в каталоге нет ${storeName}`);
  const snapshots = names.filter((name) => name.startsWith(`${storeName}.predeploy-`)).sort();
  return [storeName, ...snapshots].map((name) => join(paths[0], name));
}

async function readSource(path) {
  const text = await readFile(path, 'utf8');
  try {
    return { name: basename(path), store: JSON.parse(text) };
  } catch {
    // Текст ошибки JSON.parse содержит фрагмент файла, то есть чужие данные.
    throw new Error(`${basename(path)}: не читается как JSON`);
  }
}

async function main(args) {
  if (!args.length) throw new Error('укажите каталог хранилища или файлы: текущий, затем снимки');
  const sources = await Promise.all((await expandPaths(args)).map(readSource));
  console.log(formatUsageReport(buildUsageReport(sources)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`usage report failed: ${error.message}`);
    process.exitCode = 1;
  });
}
