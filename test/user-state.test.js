import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateUserState } from '../src/user-state.js';

const home = { lat: 55, lon: 37, district: 'Дом', city: 'Тест' };
const office = { lat: 56, lon: 38, district: 'Офис', city: 'Тест' };
const createdAt = '2026-06-12T10:00:00.000Z';
const rides = { outTime: '08:00', backTime: '18:00', days: [1, 2, 3, 4, 5] };
const scenario = (extra = {}) => ({
  id: 1,
  mode: 'regular',
  settings: { home, office, time: '08:30', timezone: 'Europe/Moscow', ...rides },
  stopped: false,
  lastSentDate: '2026-12-23',
  createdAt,
  ...extra,
});
const user = (extra = {}) => ({
  tgId: '1', setup: null, scenarios: [], nextScenarioId: 2, introShownAt: createdAt, createdAt, ...extra,
});
const migrated = (state) => {
  const copy = structuredClone(state);
  migrateUserState(copy);
  return copy;
};

test('leaves complete scenarios untouched', () => {
  const planned = scenario({ id: 2, mode: 'planned', settings: { base: home, destination: office, tripDate: '2027-01-01', time: '7:05' } });
  const state = user({ scenarios: [scenario(), scenario({ stopped: true, id: 3 }), planned], nextScenarioId: 4 });

  assert.deepEqual(migrated(state), state);
});

test('returns a scenario without a send time to setup and keeps the addresses', () => {
  const state = migrated(user({ scenarios: [scenario({ settings: { home, office } })] }));

  assert.deepEqual(state.scenarios, []);
  assert.deepEqual(state.setup, { mode: 'regular', step: 'outTime', settings: { home, office } });
  assert.equal(state.nextScenarioId, 2);
});

test('asks for the first missing step', () => {
  const stepOf = (mode, settings) => migrated(user({ scenarios: [scenario({ mode, settings })] })).setup.step;

  assert.equal(stepOf('regular', {}), 'home');
  assert.equal(stepOf('regular', { home }), 'office');
  assert.equal(stepOf('regular', { home, office, ...rides, days: [] }), 'days');
  assert.equal(stepOf('regular', { home, office, ...rides }), 'time');
  assert.equal(stepOf('planned', { base: home }), 'tripDate');
  assert.equal(stepOf('planned', { base: home, tripDate: '2027-01-01' }), 'destination');
});

test('an unfinished user of the old format stays in setup without a scenario', () => {
  const state = migrated({ tgId: '1', mode: 'regular', settings: { home }, setup: { step: 'office' }, createdAt });

  assert.deepEqual(state.scenarios, []);
  assert.deepEqual(state.setup, { mode: 'regular', step: 'office', settings: { home } });
  assert.equal(Object.hasOwn(state, 'mode'), false);
});

test('a finished user of the old format gets a scenario', () => {
  const { settings } = scenario();
  const state = migrated({ tgId: '1', mode: 'regular', settings, setup: null, lastSentDate: '2026-06-20', createdAt });

  assert.deepEqual(state.scenarios, [scenario({ lastSentDate: '2026-06-20' })]);
  assert.equal(state.setup, null);
});

test('never discards input that a setup in progress does not contain', () => {
  const setup = { mode: 'planned', step: 'tripDate', settings: { base: home } };
  const unfinished = scenario({ settings: { home, office } });
  const state = migrated(user({ setup, scenarios: [unfinished] }));

  assert.deepEqual(state.setup, setup);
  assert.deepEqual(state.scenarios, [unfinished]);
});

test('repeating the migration changes nothing', () => {
  const once = migrated(user({ scenarios: [scenario({ settings: { home } })] }));

  assert.deepEqual(migrated(once), once);
});

test('returns a trip with an impossible date to setup and keeps the rest', () => {
  const settings = { base: home, destination: office, tripDate: '2027-02-31', time: '08:30' };
  const state = migrated(user({ scenarios: [scenario({ mode: 'planned', settings })] }));

  assert.deepEqual(state.scenarios, []);
  assert.deepEqual(state.setup, { mode: 'planned', step: 'tripDate', settings });
});

test('gives a live scenario of the old format assumed rides instead of sending it to setup', () => {
  const old = { home, office, time: '07:30', timezone: 'Europe/Moscow' };
  const state = migrated(user({ scenarios: [scenario({ settings: old }), scenario({ id: 2, stopped: true, settings: { ...old, time: '08:30' } })] }));

  assert.equal(state.setup, null);
  assert.deepEqual(state.scenarios.map((item) => item.settings), [
    { ...old, ...rides, ridesAssumed: true },
    { ...old, time: '08:30', ...rides, outTime: '09:00', ridesAssumed: true },
  ]);
  assert.deepEqual(migrated(state), state, 'повторный проход ничего не меняет');
});

test('answers given by the person are never replaced with assumptions', () => {
  const own = { ...scenario().settings, outTime: '06:30', days: [6], raincoat: true, minTemp: 10 };

  assert.deepEqual(migrated(user({ scenarios: [scenario({ settings: own })] })).scenarios[0].settings, own);
});
