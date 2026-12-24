import assert from 'node:assert/strict';
import test from 'node:test';

import { commuteCatchUpMinutes, nextRideDay, scenarioSendDecision, tripForecastStart } from '../src/schedule.js';

const today = '2026-09-06';
const rides = { outTime: '09:00', backTime: '18:00', days: [1, 2, 3, 4, 5, 6, 7] };
const commute = ({ settings, ...extra } = {}) => ({ mode: 'regular', settings: { time: '08:30', ...rides, ...settings }, lastSentDate: null, ...extra });
const trip = (extra = {}) => ({ mode: 'planned', settings: { time: '08:30', tripDate: '2026-09-13' }, lastSentDate: null, ...extra });

test('waits until the scheduled minute arrives', () => {
  assert.equal(scenarioSendDecision(commute(), today, '08:29'), 'wait');
  assert.equal(scenarioSendDecision(commute(), today, '00:00'), 'wait');
});

test('sends on the scheduled minute', () => {
  assert.equal(scenarioSendDecision(commute(), today, '08:30'), 'send');
});

test('still sends when the round overran the minute', () => {
  // Ровно та потеря, ради которой всё это: раньше 08:31 означало «в этот день нет».
  assert.equal(scenarioSendDecision(commute(), today, '08:31'), 'send');
  assert.equal(scenarioSendDecision(commute(), today, '09:29'), 'send');
});

test('closes the day instead of sending a stale commute forecast', () => {
  assert.equal(scenarioSendDecision(commute(), today, '09:30'), 'send', 'граница окна догона');
  assert.equal(scenarioSendDecision(commute(), today, '09:31'), 'skip');
  assert.equal(scenarioSendDecision(commute(), today, '23:59'), 'skip');
});

test('lets a planned trip catch up however late it is', () => {
  assert.equal(scenarioSendDecision(trip(), today, '23:59'), 'send');
  assert.equal(scenarioSendDecision(trip(), today, '08:29'), 'wait');
});

test('does not send twice on the same day', () => {
  assert.equal(scenarioSendDecision(commute({ lastSentDate: today }), today, '08:30'), 'done');
  assert.equal(scenarioSendDecision(trip({ lastSentDate: today }), today, '23:59'), 'done');
  assert.equal(scenarioSendDecision(commute({ lastSentDate: '2026-09-05' }), today, '08:30'), 'send');
});

test('waits when there is no usable time', () => {
  assert.equal(scenarioSendDecision({ mode: 'regular', settings: {} }, today, '08:30'), 'wait');
  assert.equal(scenarioSendDecision({ mode: 'regular' }, today, '08:30'), 'wait');
  assert.equal(scenarioSendDecision(commute(), today, 'не время'), 'wait');
});

test('reads midnight the same whichever way the clock prints it', () => {
  const midnight = commute({ settings: { time: '00:00' } });

  assert.equal(scenarioSendDecision(midnight, today, '00:00'), 'send');
  assert.equal(scenarioSendDecision(midnight, today, '24:00'), 'send');
});

test('the catch-up window is a single named number', () => {
  const late = (minutes) => {
    const at = 8 * 60 + 30 + minutes;
    return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
  };

  assert.equal(scenarioSendDecision(commute(), today, late(commuteCatchUpMinutes)), 'send');
  assert.equal(scenarioSendDecision(commute(), today, late(commuteCatchUpMinutes + 1)), 'skip');
});

const workdays = [1, 2, 3, 4, 5];
// 2026-12-25 — пятница.
const rideDayAt = (iso, days = workdays, timezone = 'Europe/Moscow') => nextRideDay({ ...rides, days }, new Date(iso), timezone);

test('the forecast is about the nearest day with a ride still ahead', () => {
  assert.deepEqual(rideDayAt('2026-12-25T08:59:00+03:00'), { date: '2026-12-25', outbound: true, nowMinutes: 539 });
  assert.deepEqual(rideDayAt('2026-12-25T09:00:00+03:00'), { date: '2026-12-25', outbound: false, nowMinutes: 540 });
  assert.equal(rideDayAt('2026-12-25T17:59:00+03:00').date, '2026-12-25');
  assert.deepEqual(rideDayAt('2026-12-25T18:00:00+03:00'), { date: '2026-12-28', outbound: true, nowMinutes: 0 });
  assert.equal(rideDayAt('2026-12-26T10:00:00+03:00').date, '2026-12-28', 'в субботу — о понедельнике');
  assert.equal(rideDayAt('2026-12-25T18:00:00+03:00', [5]).date, '2027-01-01', 'один день в неделю');
  assert.equal(rideDayAt('2026-12-27T23:59:00+03:00').date, '2026-12-28');
  assert.equal(rideDayAt('2026-12-27T17:00:00+03:00', workdays, 'Asia/Vladivostok').outbound, true, 'местное время, а не московское');
});

test('the schedule is silent when there is no ride to write about', () => {
  const on = (day, time) => scenarioSendDecision(commute({ settings: { time, days: workdays } }), day, time);
  const week = (time) => ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'].map((day) => on(day, time));

  assert.deepEqual(week('07:30'), ['send', 'send', 'wait', 'wait', 'send'], 'утром — о сегодняшнем дне');
  assert.deepEqual(week('20:00'), ['send', 'wait', 'wait', 'send', 'send'], 'вечером — о завтрашнем');
});

test('writes about a trip from seven days before it', () => {
  const on = (day, tripDate) => scenarioSendDecision(trip({ settings: { time: '08:30', tripDate } }), day, '08:30');

  assert.equal(tripForecastStart('2027-01-03'), '2026-12-27');
  assert.equal(on('2026-12-26', '2027-01-03'), 'wait');
  assert.equal(on('2026-12-27', '2027-01-03'), 'send');
  assert.equal(on('2027-01-03', '2027-01-03'), 'send');
  assert.equal(on('2026-12-27', '2027-02-31'), 'wait', 'невозможная дата не роняет обход');
});
