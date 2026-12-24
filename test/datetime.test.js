import assert from 'node:assert/strict';
import test from 'node:test';

import { parseDate } from '../src/datetime.js';

test('accepts calendar dates in both formats', () => {
  assert.equal(parseDate(' 2027-02-28 '), '2027-02-28');
  assert.equal(parseDate('1.3.2027'), '2027-03-01');
  assert.equal(parseDate('2028-02-29'), '2028-02-29');
  assert.equal(parseDate('29.02.2028'), '2028-02-29');
});

test('rejects dates the calendar does not have in both formats', () => {
  for (const text of ['2026-13-45', '2027-02-31', '2027-02-29', '2027-00-10', '31.02.2027', '29.02.2027', '32.01.2027', '01.13.2027', '00.01.2027', 'завтра']) {
    assert.equal(parseDate(text), null, text);
  }
});
