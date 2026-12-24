import assert from 'node:assert/strict';
import test from 'node:test';

import { addDays, formatDay, isCalendarDate, weekdayOf } from '../src/datetime.js';

test('knows which dates the calendar has', () => {
  for (const date of ['2027-02-28', '2028-02-29']) assert.equal(isCalendarDate(date), true, date);
  for (const date of ['2026-13-45', '2027-02-31', '2027-02-29', '2027-00-10', '01.03.2027', '', undefined, null]) {
    assert.equal(isCalendarDate(date), false, String(date));
  }
});

test('counts days and weekdays across a year boundary', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-01-03', -7), '2026-12-27');
  assert.deepEqual([weekdayOf('2026-12-21'), weekdayOf('2026-12-27')], [1, 7]);
});

test('names the day for a person', () => {
  assert.equal(formatDay('2026-12-24', '2026-12-24'), 'сегодня, чт 24 декабря');
  assert.equal(formatDay('2027-01-01', '2026-12-31'), 'завтра, пт 1 января');
  assert.equal(formatDay('2026-12-28', '2026-12-25'), 'пн 28 декабря');
});
