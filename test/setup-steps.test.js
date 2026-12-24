import assert from 'node:assert/strict';
import test from 'node:test';

import { assumedRides, describeDays, questions } from '../src/setup-steps.js';

const value = (step, text, settings) => questions[step].parse(text, settings).value;

test('reads the days as a button or as a list in any order', () => {
  assert.deepEqual(value('days', 'Будни'), [1, 2, 3, 4, 5]);
  assert.deepEqual(value('days', 'каждый день'), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(value('days', 'Пт, пн ср пн'), [1, 3, 5]);
  for (const text of ['', 'пн завтра', 'понедельник', '1 2 3']) {
    assert.match(questions.days.parse(text).error, /Не понял дни/, text);
  }
});

test('names the days the way the question offers them', () => {
  assert.equal(describeDays([1, 2, 3, 4, 5]), 'по будням');
  assert.equal(describeDays([1, 2, 3, 4, 5, 6, 7]), 'каждый день');
  assert.equal(describeDays([1, 6]), 'пн, сб');
});

test('the way back starts at least an hour after the way out', () => {
  assert.equal(value('backTime', '9:00', { outTime: '08:00' }), '09:00');
  assert.match(questions.backTime.parse('08:59', { outTime: '08:00' }).error, /хотя бы на час позже/);
  assert.match(questions.backTime.parse('вечером', { outTime: '08:00' }).error, /Не понял время/);
});

test('the personal temperature limit can only be raised', () => {
  assert.equal(value('minTemp', '+10'), 10);
  assert.equal(value('minTemp', '3'), 3);
  for (const text of ['2', '-5', '26', '10.5', 'тепло']) assert.match(questions.minTemp.parse(text).error, /от 3 до 25/, text);
});

test('every offered button is an accepted answer', () => {
  for (const [step, { options, parse }] of Object.entries(questions)) {
    for (const text of options.flat()) assert.equal(parse(text, { outTime: '07:00' }).error, undefined, `${step}: ${text}`);
  }
});

test('the assumed departure never precedes a morning forecast', () => {
  const outTime = (time) => assumedRides(time).outTime;

  assert.deepEqual(['06:30', '07:59', '08:00', '08:30', '11:59', '12:00', '20:00'].map(outTime),
    ['08:00', '08:00', '09:00', '09:00', '12:00', '08:00', '08:00']);
  assert.deepEqual([assumedRides('07:00').backTime, assumedRides('07:00').days], ['18:00', [1, 2, 3, 4, 5]]);
});
