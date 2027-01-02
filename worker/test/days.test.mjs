import test from 'node:test';
import assert from 'node:assert/strict';
import { lastDays } from '../src/days.mjs';

const HOUR = 3600000;
const at = Date.parse;
const chart = (zone, now) => {
  const days = lastDays(30, zone, at(now));
  return {
    days,
    hours: name => { const { start, end } = days.find(d => d.day === name); return (end - start) / HOUR; },
    dayOf: time => days.find(d => d.start <= at(time) && at(time) < d.end)?.day,
  };
};

test('30 days end today and leave no gap', () => {
  const now = at('2026-04-10T12:34:56.789Z');
  for (const zone of ['UTC', 'Asia/Tokyo', 'Asia/Kolkata', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Kiritimati']) {
    const days = lastDays(30, zone, now);
    assert.equal(days.length, 30);
    assert.ok(days.at(-1).start <= now && now < days.at(-1).end, zone);
    days.slice(1).forEach((day, i) => assert.equal(day.start, days[i].end, zone));
  }
});

test('New York: 23 hours in spring, 25 in autumn', () => {
  const spring = chart('America/New_York', '2026-03-20T12:00:00Z');
  assert.equal(spring.days[0].day, '2026-02-19');
  assert.equal(spring.days[0].start, at('2026-02-19T00:00:00-05:00'), 'the range starts by the offset of its first day');
  assert.equal(spring.days.at(-1).end, at('2026-03-21T00:00:00-04:00'));
  assert.equal(spring.hours('2026-03-07'), 24);
  assert.equal(spring.hours('2026-03-08'), 23);
  assert.equal(spring.hours('2026-03-09'), 24);
  assert.equal(spring.dayOf('2026-03-07T23:30:00-05:00'), '2026-03-07');
  assert.equal(spring.dayOf('2026-03-08T00:00:00-05:00'), '2026-03-08');
  assert.equal(spring.dayOf('2026-03-08T23:30:00-04:00'), '2026-03-08');
  assert.equal(spring.dayOf('2026-03-09T00:00:00-04:00'), '2026-03-09');

  const autumn = chart('America/New_York', '2026-11-10T12:00:00Z');
  assert.equal(autumn.hours('2026-11-01'), 25);
  assert.equal(autumn.dayOf('2026-10-31T23:30:00-04:00'), '2026-10-31');
  assert.equal(autumn.dayOf('2026-11-01T23:30:00-05:00'), '2026-11-01');
});

test('Sydney: 25 hours in autumn, 23 in spring', () => {
  const autumn = chart('Australia/Sydney', '2026-04-20T00:00:00Z');
  assert.equal(autumn.hours('2026-04-05'), 25);
  assert.equal(autumn.dayOf('2026-04-04T23:30:00+11:00'), '2026-04-04');
  assert.equal(autumn.dayOf('2026-04-05T00:00:00+11:00'), '2026-04-05');
  assert.equal(autumn.dayOf('2026-04-05T23:30:00+10:00'), '2026-04-05');
  assert.equal(autumn.dayOf('2026-04-06T00:00:00+10:00'), '2026-04-06');
  assert.equal(chart('Australia/Sydney', '2026-10-20T00:00:00Z').hours('2026-10-04'), 23);
});

test('a change at midnight: skipped in Santiago, repeated in Havana', () => {
  const skipped = chart('America/Santiago', '2025-09-20T12:00:00Z');
  assert.equal(skipped.hours('2025-09-07'), 23);
  assert.equal(skipped.dayOf('2025-09-06T23:59:59-04:00'), '2025-09-06');
  assert.equal(skipped.dayOf('2025-09-07T01:00:00-03:00'), '2025-09-07');
  const repeated = chart('America/Havana', '2025-11-20T12:00:00Z');
  assert.equal(repeated.hours('2025-11-02'), 25);
  assert.equal(repeated.dayOf('2025-11-02T00:30:00-04:00'), '2025-11-02');
  assert.equal(repeated.dayOf('2025-11-02T00:30:00-05:00'), '2025-11-02');
});

test('an unknown or missing zone means UTC', () => {
  const now = at('2026-03-20T12:00:00Z');
  const utc = lastDays(30, 'UTC', now);
  assert.equal(utc[0].start, at('2026-02-19T00:00:00Z'));
  for (const zone of [null, undefined, '', 'x', '840', 'Mars/Base']) assert.deepEqual(lastDays(30, zone, now), utc);
});
